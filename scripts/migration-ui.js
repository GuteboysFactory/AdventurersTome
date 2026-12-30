globalThis.ATTestAI.assertEnabled();
import './transfer-content.js';
import './gm-private-transfer.js';
import './migration-accounts.js';
import './migration-relationships.js';
import './migration-portraits.js';
/* Explicit dependency: an older cached manifest must not leave the transfer engine unloaded. */
/* Migration runs only on explicit GM actions, never during Foundry startup. */
(() => {
  const ID='adventurers-tome';
  const gm=()=>{if(!game.user?.isGM)throw Error('Only a GM can use the Migration Toolkit.');};
  const api=()=>globalThis.ATTestAI.modules.get(ID)?.api;
  function pendingGmNotes() {
    let total=0,own=0;
    for(const journal of game.journal?.contents||[]) {
      const packet=journal.getFlag(ID,'vaultInboxV1');
      if(!packet||journal.getFlag(ID,'vaultInboxDecisionV1')?.[packet.recipientId])continue;
      total++;
      if(packet.recipientId===game.user.id)own++;
    }
    return total?{total,own}:null;
  }
  async function restoreMedia({assets,files,packageId,signal,progress}) {
    gm();
    const Picker=foundry.applications.apps.FilePicker.implementation||foundry.applications.apps.FilePicker;
    if(!/^[a-z0-9_-]+$/i.test(game.world.id)||!/^[a-f0-9]{64}$/i.test(packageId))throw Error('Invalid media destination.');
    // Check every payload before making any uploads or creating documents.
    for(const asset of assets){const bytes=files?.get(asset.packagePath);if(!bytes||await AdventurersTomeMigrationCore.digest(bytes)!==asset.sha256)throw Error(`Missing or changed media payload: ${asset.source}`);}
    const directory=`worlds/${game.world.id}/tome-migration/${packageId}`;
    for(const path of [`worlds/${game.world.id}/tome-migration`,directory]){
      if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
      try{const found=await Picker.browse('data',path);if(found?.error)throw Error(found.error);}catch{const created=await Picker.createDirectory('data',path,{});if(created?.error)throw Error(created.error);}
    }
    const listing=await Picker.browse('data',directory),existing=new Set(listing.files||[]),paths={};
    if(listing.error)throw Error(listing.error);
    for(const [index,asset] of assets.entries()){
      gm();if(signal?.aborted)throw new DOMException('Cancelled','AbortError');
      const ext=asset.packagePath.match(/\.([a-z0-9]+)$/i)?.[1];
      if(!/^(avif|bmp|gif|jpe?g|png|svg|webp|mp3|ogg|wav|flac|m4a|aac|mp4|webm|m4v)$/i.test(ext||''))throw Error(`Unsupported media file: ${asset.packagePath}`);
      const name=`${asset.sha256}.${ext}`,destination=`${directory}/${name}`;
      progress?.({phase:'media',message:`Restoring images and audio ${index+1} / ${assets.length}`,documents:index,total:assets.length});
      if(existing.has(destination)){
        const bytes=await readAsset(destination,{signal,maxBytes:64*1024*1024});
        if(await AdventurersTomeMigrationCore.digest(bytes)!==asset.sha256)throw Error(`Existing media differs; no file was overwritten: ${destination}`);
        paths[asset.source]=destination;
      }else{
        const uploaded=await Picker.upload('data',directory,new File([files.get(asset.packagePath)],name),{},{notify:false});
        if(uploaded?.error||!uploaded?.path)throw Error(`Media upload failed: ${asset.source}${uploaded?.error?' — '+uploaded.error:''}`);
        paths[asset.source]=uploaded.path;existing.add(uploaded.path);
      }
      progress?.({phase:'media',message:`Restored images and audio ${index+1} / ${assets.length}`,documents:index+1,total:assets.length});
    }
    return paths;
  }
  Hooks.once('init',()=>globalThis.ATTestAI.settings.register(ID,'migrationPrivateStateV1',{scope:'user',config:false,type:String,default:'{"version":1,"imports":{}}'}));
  const privateEnv=()=>({user:()=>game.user,world:()=>game.world,users:()=>game.users.contents,hasSetting:key=>globalThis.ATTestAI.settings.settings.has(`${ID}.${key}`),getSetting:key=>globalThis.ATTestAI.settings.get(ID,key),setSetting:(key,value)=>globalThis.ATTestAI.settings.set(ID,key,value),
    state:()=>JSON.parse(globalThis.ATTestAI.settings.get(ID,'migrationPrivateStateV1')),saveState:state=>globalThis.ATTestAI.settings.set(ID,'migrationPrivateStateV1',JSON.stringify(state)),
    setOwnership:async(uuid,ownership)=>{const doc=await fromUuid(uuid);if(!doc)throw Error(`Imported document unavailable: ${uuid}`);await doc.update({ownership},{recursive:false});},
    canView:async(uuid,userId)=>{const doc=await fromUuid(uuid),user=game.users.get(userId);return Boolean(doc&&user&&api().canView(doc,user));},
    receipt:async(userId,row)=>{if(!game.users.get(userId))throw Error('Mapped user no longer exists.');const old=(game.messages?.contents||[]).find(message=>message.author?.id===game.user.id&&message.whisper?.includes(userId)&&globalThis.ATTestAI.flags(message).getFlag(ID,'migrationReceiptV1')?.packageId===row.packageId&&globalThis.ATTestAI.flags(message).getFlag(ID,'migrationReceiptV1')?.sourceOwnerId===row.sourceOwnerId);if(old){await old.update({flags:{[ID]:{migrationReceiptV1:row}}});return;}await ChatMessage.create({content:"Adventurer's Tome — your Chronicle account is ready for migration.",whisper:[userId],flags:{[ID]:{migrationReceiptV1:row}}});}});
  const {ApplicationV2,HandlebarsApplicationMixin}=foundry.applications.api;
  async function readAsset(path,{signal,maxBytes}) {
    const routed=/^(?:[a-z]+:|\/)/i.test(path)?path:(foundry.utils.getRoute?.(path)||path);
    const url=new URL(routed,document.baseURI);
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Unsupported media URL.');
    // Browser-readable resources only. No upload, server filesystem or credentials to external hosts.
    const response=await fetch(url.href,{signal,credentials:url.origin===location.origin?'same-origin':'omit'});
    if(!response.ok)throw Error(`Media could not be read (HTTP ${response.status}).`);
    if(/text\/html/i.test(response.headers.get('content-type')||''))throw Error('The media URL returned an HTML page instead of a media file.');
    if(Number(response.headers.get('content-length'))>maxBytes)throw Error('Media exceeds the 64 MiB per-file limit.');
    const reader=response.body?.getReader();if(!reader)throw Error('Media streaming is unavailable.');
    const chunks=[];let bytes=0;
    try {while(true){const result=await reader.read();if(result.done)break;bytes+=result.value.length;if(bytes>maxBytes)throw Error('Media exceeds the 64 MiB per-file limit.');chunks.push(result.value);}}
    finally {await reader.cancel().catch(()=>{});reader.releaseLock();}
    const data=new Uint8Array(bytes);let position=0;for(const chunk of chunks){data.set(chunk,position);position+=chunk.length;}return data;
  }
  class TomeMigrationApp extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS={id:'tome-migration-toolkit',classes:['at-migration'],window:{title:'Tome Import & Export',resizable:true},position:{width:950,height:760},actions:{
      previewGap:function(){return this.previewGap();},
      importGapAdventure:function(){return this.importGapAdventure();},
      importGapReference:function(){return this.importGapReference();},
      importRc14Archive:function(){return this.importRc14Archive();},
      openRc14Archive:function(){return this.openRc14Archive();},
      downloadRc14Attacks:function(){return this.downloadRc14Attacks();},
      downloadRc14Coverage:function(){return this.downloadRc14Coverage();},
      importGapBrief:function(_event,button){return this.importGapBrief(button.dataset.encounterId);},
      openGapBrief:function(){return this.openGapBrief();},
      importGapEncounter:function(_event,button){return this.importGapEncounter(button);},
      openGapActor:function(_event,button){return this.openGapActor(button.dataset.actorId);},
      prepareTaf:function(){return this.prepareTaf();},analyzeImported:function(){return this.analyzeImported();},restoreGmPrivate:function(){return this.restoreGmPrivate();},repairSceneBackgrounds:function(){return this.repairSceneBackgrounds();},
      openPendingGmNotes:function(){return this.openPendingGmNotes();},ignorePendingGmNotes:function(){return this.analyze({skipPending:true});},
      applyContent:function(){return this.applyContent();},undoContent:function(){return this.undoContent();},clearHistory:function(){return this.clearHistory();},downloadContent:function(){return this.downloadContent();},copyContent:function(){return this.downloadContent(true);},personalImport:function(){return this.personalImport();},personalExport:function(){return this.personalExport();},
      showImport:function(){return this.switchTab('import');},showExport:function(){return this.switchTab('export');},analyze:function(){return this.analyze();},download:function(){return this.download();},downloadFullWorld:function(){return this.downloadFullWorld();},cancel:function(){this.controller?.abort();},loadPackage:function(){return this.loadPackage();},reviewImport:function(){return this.reviewImport();},executeImport:function(){return this.executeImport();},reuseMappings:function(){return this.reuseMappings();},importReady:function(){return this.importReady();},unknownNpc:function(){return this.classifyUnknown('npc');},unknownCharacter:function(){return this.classifyUnknown('character');},toggleMappings:function(){return this.toggleMappings();},editContacts:function(_event,button){this.contactEditSource=button.dataset.contactSource;this.contactEditPinned=true;return this.render({force:true});}
    }};
    static PARTS={main:{template:'modules/adventurers-tome/templates/migration.hbs',scrollable:['.at-migration-content']}};
    constructor(...args){super(...args);this.selection={types:['JournalEntry','Scene','Playlist','RollTable','Folder'],packs:[],mediaMode:'include',targetSystem:''};this.busy=false;this.snapshot=null;this.error='';this.exportResult=null;this.exportKind='campaign';this.contentText='';this.contentMode='auto';}
    async _prepareContext() {
      if(!game.user?.isGM){if(!game.user)throw Error('Sign in to transfer your Chronicle.');return {isGM:false,buildVersion:AdventurersTomeMigrationCore.revision,isImport:this.activeTab!=='export',isExport:this.activeTab==='export',busy:this.busy,personalError:this.personalError,personalResult:this.personalResult,receipts:await AdventurersTomeChronicleStorage.receipts()};}
      gm();const inventory=api().migration.inventory();
      const sceneBackgroundRepairs=api().migration.countSceneBackgroundRepairs?.(this.importPackage)??0;
      const m=this.snapshot?.manifest;
      const completed=new Set([...(this.importResult?.created||[]).map(row=>row.sourceUuid),...(this.importResult?.alreadyImported||[])]);
      if(completed.has(this.contactEditSource)){this.contactEditSource=null;this.contactEditPinned=false;}
      const tafBatchMode=this.importPackage?.manifest.source.systemId==='taf'&&game.system.id==='realm-guard';
      const roleOrder=['Friend','Senior Artisan','Mentor','Enemy','Mother','Father','Contact'];
      const byRole=(a,b)=>(roleOrder.indexOf(a.role)<0?99:roleOrder.indexOf(a.role))-(roleOrder.indexOf(b.role)<0?99:roleOrder.indexOf(b.role));
      const contactRepairSummary=(this.importPlan?.rows||[]).flatMap(row=>(row.contactRepairs||[]).filter(repair=>repair.selectedUuid).map(repair=>{const person=this.importPackage.documents.find(entry=>entry.sourceUuid===repair.selectedUuid)?.name||repair.selectedUuid;const warning=repair.role==='Mentor'&&/\b(enemy|fiende)\b/i.test(person)||repair.role==='Enemy'&&/\bmentor\b/i.test(person);return {sourceUuid:row.sourceUuid,imported:completed.has(row.sourceUuid),actor:row.name,role:repair.role,person,warning:warning?'The selected name suggests another role. Check this choice before importing.':''};}).sort(byRole));
      const unsupported=new Map();
      for(const row of this.importPlan?.rows||[])if(row.status==='unsupported'&&!row.intentionalExclusion) {
        const key=`${row.type}:${row.sourceData.type||''}:${row.notes.join(' ')}`,group=unsupported.get(key)||{type:row.type,sourceType:row.sourceData.type||'',reason:row.notes.join(' '),count:0};group.count++;unsupported.set(key,group);
      }
      const userRows=(this.importPackage?.privateData?.users||[]).map(source=>({id:source.id,name:source.name,isExportingGM:source.id===this.importPackage.privateData.gmOwnerId,keepPrivate:this.userMapping?.[source.id]===null,createPlayer:this.userMapping?.[source.id]==='new-player',options:(game.users?.contents||[]).map(user=>({id:user.id,name:user.name,selected:this.userMapping?.[source.id]===user.id}))}));
      const canUseGap = game.system.id === "genesys-vtt";
      return {isGM:true,canUseGap,focusGap:this.focusGap,gapAdventure:canUseGap ? this.gapAdventure : null,gapPreview:canUseGap ? this.gapPreview : null,gapFull:canUseGap ? this.gapFull : null,gapBrief:canUseGap ? this.gapBrief : null,gapEncounter:canUseGap ? this.gapEncounter : null,sceneBackgroundRepairs,sceneBackgroundRepairResult:this.sceneBackgroundRepairResult,contactRepairSummary,...this.tafContext(),gmPrivateBundle:this.gmPrivateBundle,gmPrivateMappings:this.gmPrivateBundle?AdventurersTomeGmPrivateTransfer.mappings(privateEnv(),this.gmPrivateBundle):[],gmPrivateSameWorld:this.gmPrivateBundle?.source.worldId===game.world.id,gmPrivateResult:this.gmPrivateResult,isGmPrivateExport:this.exportKind==='gm-private',isPlayerSafeExport:this.exportKind==='player-safe',isCampaignExport:this.exportKind==='campaign',exportKinds:['campaign','gm-private','portable','player-safe','backup'].map(id=>({id,label:({campaign:'Move campaign (ZIP)','gm-private':'GM Notes & Vault (private JSON)',portable:'Tome content package (JSON)','player-safe':'Player-safe content (JSON)',backup:'Private GM archive (JSON)'})[id],selected:this.exportKind===id})),jsonExport:this.jsonExport,contentText:this.contentText,contentMode:this.contentMode,contentModes:['auto','session','quest','package'].map(id=>({id,selected:this.contentMode===id})),contentPreview:this.contentPreview,contentResult:this.contentResult,isContentImport:Boolean(this.contentPreview||this.contentResult),importHistory:api().getImportHistoryView?.()||[],hasContentUndo:api().hasImportUndo?.(),userRows,hasPrivateData:Boolean(this.importPackage?.privateData),buildVersion:api().migration.revision,isImport:this.activeTab!=='export',isExport:this.activeTab==='export',importFileName:this.importFileName,canDoImport:Boolean(this.importResult?.relationshipsPending)||this.importPlan?.rows.some(row=>Boolean(row.data)&&!completed.has(row.sourceUuid))||Boolean(this.importPlan?.privateData&&(!this.importResult||this.importResult.partial)),busy:this.busy,error:this.error,importProgress:this.importProgress,hasAnalysis:Boolean(m),canDownload:Boolean(m)&&!this.busy,
        importPlan:this.importPlan?{warnings:this.importPlan.warnings,excludedSystemEntries:this.importPlan.excludedSystemEntries}:null,importResult:this.importResult,hasPackage:Boolean(this.importPackage),unsupportedGroups:[...unsupported.values()],showAllMappings:Boolean(this.showAllMappings),targetWorld:game.world.title||game.world.id,targetId:game.system.id,
        importReadyCount:this.importPlan?.rows.filter(row=>!completed.has(row.sourceUuid)&&(row.status==='ready'||row.approved)).length||0,skippedDefinitionCount:this.importPlan?.rows.filter(row=>row.intentionalExclusion).length||0,importExceptionCount:this.importPlan?.rows.filter(row=>row.status!=='ready'&&!row.intentionalExclusion&&!row.approved).length||0,
        importRows:this.importPlan?.rows.map((row,index)=>({row,index})).filter(({row})=>this.showAllMappings||row.sourceUuid===this.contactEditSource||(row.status!=='ready'&&row.status!=='unsupported'&&!row.approved&&!(tafBatchMode&&!row.choice.tafTransfer&&['Actor','Item'].includes(row.type)))).map(({row,index})=>({...row,index,collapseDetails:tafBatchMode&&row.sourceUuid!==this.contactEditSource,contactRepairs:[...(row.contactRepairs||[])].sort(byRole).map(repair=>({...repair,options:(this.importPackage?.documents||[]).filter(entry=>entry.documentType==='Actor'&&!entry.packId&&entry.sourceUuid!==row.sourceUuid&&!AdventurersTomeMigrationCore.systemLibraryCopy(entry.sourceData)).map(entry=>({uuid:entry.sourceUuid,name:entry.name,selected:repair.selectedUuid===entry.sourceUuid})).sort((a,b)=>a.name.localeCompare(b.name))})),preview:row.data?JSON.stringify(row.data,null,2):'',isTafActor:row.type==='Actor'&&this.importPackage?.manifest.source.systemId==='taf'&&game.system.id==='realm-guard',canImport:Boolean(row.data),isCharacter:row.choice.type==='character',isNpc:row.choice.type==='npc',suggestions:this.mappingSuggestions(row)}))||[],
        types:inventory.types.map(row=>({...row,selected:this.selection.types.includes(row.type)})),
        packs:inventory.packs.map(row=>({...row,selected:this.selection.packs.includes(row.id)})),excludedPacks:inventory.excludedPacks,targetSystem:this.selection.targetSystem,
        includeMedia:this.selection.mediaMode==='include',manifest:m,
        canIncludeWorldGmNotes:game.user.hasRole?.('GAMEMASTER',{exact:true})===true,pendingGmNotes:this.pendingGmNotes,skipPendingGmNotes:this.skipPendingGmNotes,
        ready:this.snapshot?.documents.filter(row=>row.status==='ready').length||0,
        needsReview:this.snapshot?.documents.filter(row=>row.status==='needs-review').length||0,
        unmapped:m?.unmappedEntries.length||0,unsupported:m?.unsupportedEntries.length||0,unresolved:m?.unresolvedEntries.length||0,
        assets:this.snapshot?.assets.length||0,mediaRows:this.snapshot?.assets||[],excluded:m?.excludedEntries.filter(row=>row.reason.startsWith('Player Chronicle')).length||0,
        documents:this.snapshot?.documents.map(row=>({name:row.name,type:row.documentType,status:row.status,pack:row.packId||'World',review:row.review.join(' ')}))||[],
        unresolvedRows:m?.unresolvedEntries||[],dependencies:m?.dependencies||[],mediaIssues:this.exportResult?.manifest.mediaIssues||[],exported:Boolean(this.exportResult)};
    }
    capture() {
      const root=this.element?.[0]||this.element;const form=root.querySelector('[data-migration-selection]');
      this.captureUsers();
      this.contentText=root.querySelector('[name="contentText"]')?.value??this.contentText;this.contentMode=root.querySelector('[name="contentMode"]')?.value??this.contentMode;
      this.exportKind=root.querySelector('[name="transferExportKind"]')?.value||this.exportKind;
      if(form)this.selection={types:[...form.querySelectorAll('[name="type"]:checked')].map(el=>el.value),packs:[...form.querySelectorAll('[name="pack"]:checked')].map(el=>el.value),mediaMode:form.querySelector('[name="mediaMode"]').value,targetSystem:form.querySelector('[name="targetSystem"]').value.trim()};
    }
    _onRender(context,options){super._onRender?.(context,options);const root=this.element?.[0]||this.element;const select=root?.querySelector('[name="transferExportKind"]');for(const node of root.querySelectorAll('[data-taf-group],[name="tafFallback"],[name="tafSceneBase"]'))node.onchange=()=>void this.prepareTaf();for(const node of root.querySelectorAll('[data-contact-repair]'))node.onchange=()=>{if(this.busy)return;if(this.contactEditSource!==node.dataset.contactOwner){this.contactEditSource=node.dataset.contactOwner;this.contactEditPinned=false;}void this.reviewImport();};if(select)select.onchange=()=>{this.capture();this.jsonExport=null;void this.render({force:true});};}
    captureUsers(){const root=this.element?.[0]||this.element;this.userMapping||={};for(const select of root?.querySelectorAll('[data-migration-user]')||[]){const id=select.dataset.migrationUser;if(select.value==='private')this.userMapping[id]=null;else if(select.value)this.userMapping[id]=select.value;else delete this.userMapping[id];}}
    async switchTab(tab) {if(this.busy)return;this.capture();this.activeTab=tab;return this.render({force:true});}
    progress(row) {
      const root=this.element?.[0]||this.element;
      if(row.phase==='content'){const node=root?.querySelector('[data-content-progress]');if(node)node.textContent=`${row.documents} / ${row.total} entries processed · ${row.message}`;return;}
      if(row.phase==='private'){this.importProgress={...(this.importProgress||{}),text:row.message};const node=root?.querySelector('[data-import-progress-text]');if(node)node.textContent=row.message;}
      else if(row.phase==='import'||row.phase==='media') {
        const percent=row.total?Math.floor(row.documents*100/row.total):0;
        this.importProgress={documents:row.documents,total:row.total,percent,text:`${percent}% · ${row.documents} / ${row.total} ${row.phase==='media'?'media processed':'copies saved'} · ${row.message}`};
        const panel=root?.querySelector('[data-import-progress]');if(panel){panel.hidden=false;const bar=panel.querySelector('progress');bar.max=Math.max(1,row.total);bar.value=row.documents;panel.querySelector('[data-import-progress-text]').textContent=this.importProgress.text;}
      } else {const node=root?.querySelector('[data-migration-progress]');if(node)node.textContent=`${row.message} · ${row.documents} documents`;}
    }
    async run(callback) {
      gm();if(this.busy)return;
      this.capture();this.busy=true;this.error='';this.pendingGmNotes=null;this.accountMappingNeedsReview=false;this.controller=new AbortController();
      await this.render({force:true});
      try {await callback(this.controller.signal);}catch(error){if(error.code==='TOME_ACCOUNT_MAPPING')this.accountMappingNeedsReview=true;if(error.partialResult){this.importResult={...error.partialResult,partial:true};this.error=`${error.message} ${this.importResult.created.length} target copies remain; ${this.importResult.relationshipsPending?"PC Relationships still need restoring; retry resumes the contact step.":this.importResult.privateDataPending?"GM data or account permissions still need restoring.":`${this.importResult.remaining} copies still need importing.`} Retry reads existing saved copies; source documents are unchanged.`;globalThis.ui?.notifications?.error?.(this.error,{permanent:true});}else this.error=error.name==='AbortError'?'Cancelled. Source world is unchanged.':error.message;}
      finally {this.busy=false;this.controller=null;if(this.rendered)await this.render({force:true});}
    }
    async openPendingGmNotes() {
      gm();
      if(this.busy||!this.pendingGmNotes?.own)return;
      try {await api().privateVaultWorkspace.open({inbox:true});}
      catch(error){globalThis.ui?.notifications?.error?.(error.message);}
    }
    async analyze({skipPending=false}={}) {
      this.capture();if(this.exportKind!=='campaign')return this.run(async()=>{const data=this.exportKind==='gm-private'?await AdventurersTomeGmPrivateTransfer.exportWithMedia(privateEnv()):api().transfer.content.exportContent(this.exportKind);this.jsonExport={kind:this.exportKind,bytes:new TextEncoder().encode(JSON.stringify(data)).length};});
      return this.run(async signal=>{
        this.snapshot=null;
        this.exportResult=null;
        this.skipPendingGmNotes=false;
        this.pendingGmNotes=skipPending?null:pendingGmNotes();
        if(this.pendingGmNotes)return;
        this.snapshot=await api().migration.analyze({...this.selection,signal,progress:row=>this.progress(row)});
        this.skipPendingGmNotes=skipPending;
      });
    }
    async download() {
      const previous=JSON.stringify(this.selection);
      return this.run(async signal=>{
        if(previous!==JSON.stringify(this.selection)){this.snapshot=null;throw Error('Selection changed. Analyze again before exporting.');}
        if(!this.snapshot)throw Error('Analyze first.');
        this.pendingGmNotes=this.skipPendingGmNotes?null:pendingGmNotes();
        if(this.pendingGmNotes){this.snapshot=null;return;}
        const result=await api().migration.exportPackage(this.snapshot,{signal,progress:row=>this.progress(row)});gm();
        if(signal.aborted)throw new DOMException('Cancelled','AbortError');
        this.exportResult=result;
        const link=document.createElement('a'),url=URL.createObjectURL(result.blob);link.href=url;link.download=`tome-migration-${game.world.id.replace(/[^a-z0-9_-]/gi,'_')}.zip`;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);
        this.skipPendingGmNotes=false;
      });
    }
    async downloadFullWorld() {
      const includeNotes=this.element?.querySelector('[name="includeWorldGmNotes"]')?.checked===true;
      return this.run(async signal=>{
        gm();
        const url=new URL(foundry.utils.getRoute(includeNotes?'tome-world-backup/download':'tome-world-backup/download-data'),document.baseURI);
        if (url.origin!==location.origin) throw Error('The full world backup must come from this Foundry server.');
        const response=await fetch(url,{method:'HEAD',credentials:'same-origin',cache:'no-store',redirect:'error',signal});
        if (response.status===401 || response.status===403) throw Error('This Foundry account does not have access to full world backups.');
        if (!response.ok || response.headers.get('content-type')?.split(';')[0]!=='application/zip') {
          throw Error(includeNotes?'No full world ZIP is available. Ask your server administrator to prepare it.':'No world-data ZIP is available. Ask your server administrator to prepare a ZIP without Tome GM Notes.');
        }
        gm();
        if (signal.aborted) return;
        const link=document.createElement('a');
        link.href=url.href;
        link.download=`${game.world.id}-${includeNotes?'full-world':'world-data'}.zip`;
        link.click();
      });
    }
    async close(options) {this.controller?.abort();return super.close(options);}
    importChoices() {
      this.captureUsers();
      const root=this.element?.[0]||this.element,choices=Object.fromEntries((this.importPlan?.rows||[]).map(row=>[row.sourceUuid,{...row.choice,include:row.included,approved:row.approved}]));
      for(const node of root.querySelectorAll('[data-import-row]')) {
        const row=this.importPlan.rows[Number(node.dataset.importRow)];
        const type=node.querySelector('[name="actorType"]')?.value??row.choice.type??'',include=Boolean(node.querySelector('[name="include"]')?.checked),approved=Boolean(node.querySelector('[name="approve"]')?.checked),attributes={...row.choice.attributes},contactTargets={...row.choice.contactTargets};
        let modified=type!==(row.choice.type||'')||include!==Boolean(row.included)||approved!==Boolean(row.approved);
        for(const el of node.querySelectorAll('[data-attribute]')){const id=el.dataset.attribute,expected=row.choice.attributes?.[id]??row.suggestions?.find(s=>s.id===id)?.applied??'';if(el.value!==expected){attributes[id]=el.value;modified=true;}}
        for(const el of node.querySelectorAll('[data-contact-repair]')){const key=el.dataset.contactRepair;if(el.value!==(contactTargets[key]||'')){if(el.value)contactTargets[key]=el.value;else delete contactTargets[key];}}
        choices[row.sourceUuid]={...row.choice,...(modified?{tafProposed:false}:{}),type,include,approved,attributes,contactTargets};
      }
      return choices;
    }
    async previewGap() {
      gm();
      if (game.system.id !== "genesys-vtt" || this.busy) return;
      const file = (this.element?.[0] || this.element).querySelector('[name="gapPackage"]')?.files?.[0];
      this.focusGap = true;
      this.gapAdventure = null;
      this.gapFull = null;
      this.gapPreview = null;
      this.gapBrief = null;
      this.gapEncounter = null;
      return this.run(async signal => {
        const {previewGap} = await import("./gap-preview.mjs");
        this.gapPreview = await previewGap(file, {
          systemId: game.system.id, digest: AdventurersTomeMigrationCore.digest, signal
        });
        for (const choice of this.gapPreview.protectionChoices ?? []) {
          const actor = game.actors.get(choice.actorId);
          choice.checked = actor?.getFlag(ID, "gapRc14ProtectionSelected") === true;
          choice.materialized = actor?.getFlag(ID, "gapRc14NpcPolicy") && actor.getFlag(ID, "gapProtectedNpc") !== true;
        }
      });
    }

    async importGapAdventure() {
      gm();
      if (game.system.id !== "genesys-vtt" || this.busy || !this.gapPreview) return;
      const element = this.element?.[0] || this.element;
      const repairPrivateAttacks = element?.querySelector('[name="gapRepairPrivateAttacks"]')?.checked === true;
      const updateCampaignInfo = element?.querySelector('[name="gapUpdateCampaignInfo"]')?.checked === true;
      this.gapAdventure = null;
      return this.run(async signal => {
        const {installGapAdventure} = await import("./gap-install.mjs");
        this.gapAdventure = await installGapAdventure(this.gapPreview, this.gapInstallEnv(signal, {repairPrivateAttacks, updateCampaignInfo}));
      });
    }

    async importGapReference() {
      gm();
      if (game.system.id !== "genesys-vtt" || this.busy || !this.gapPreview?.referenceReady) return;
      return this.run(async signal => {
        const {getGapAdventureSource} = await import("./gap-preview.mjs");
        const {installGapReference} = await import("./gap-projection-import.mjs");
        const source = getGapAdventureSource(this.gapPreview);
        const result = await installGapReference(source?.reference, this.gapPreview.id, this.gapInstallEnv(signal));
        this.gapEncounter = {actors: [{id: result.id, name: "Open Gute"}], warnings: [result.reused
          ? "Reference Actor reused. Your existing play state was preserved."
          : "Reference Actor created. The encounter and introduction are ready for GM review in Private Vault."]};
      });
    }

    async importRc14Archive() {
      gm();
      if (game.system.id !== "genesys-vtt" || this.busy || !this.gapPreview?.fullArchiveReady) return;
      const root = this.element?.[0] || this.element;
      const protectedProfiles = new Set([...root.querySelectorAll('input[name="rc14ProtectedProfile"]:checked')].map(input => input.value));
      return this.run(async signal => {
        const {getGapAdventureSource} = await import("./gap-preview.mjs");
        const {installGapReference} = await import("./gap-projection-import.mjs");
        const {planRc14Actors, installRc14Actors, readRc14ArtworkBindings} = await import("./gap-rc14-actors.mjs");
        const {inspectRc14, rememberRc14, prepareRc14ProjectionImages} = await import("./gap-rc14-workspace.mjs");
        const {completeRc14Coverage, reconcileAdventureSource} = await import("./gap-rc14-coverage.mjs");
        const {saveRc14Archive, saveRc14GmActorNames, rc14Archives, rc14ActiveArchives, activateRc14Archive,
          compareAdventureRevisions, loadRc14Archive} = await import("./gap-rc14-archive.mjs");
        const {planRc14Vault, saveRc14Vault} = await import("./gap-rc14-vault.mjs");
        const source = getGapAdventureSource(this.gapPreview), env = this.gapInstallEnv(signal);
        if (!source?.archive || !env.canWriteGapReference()) throw Error("Open Private Vault as the active GM before importing RC14.");
        const {id:packId, title, version, archiveRevision, archiveSha256} = this.gapPreview;
        const metadata = {packId,title,version,archiveRevision,sha256:archiveSha256};
        const current = rc14ActiveArchives().find(row=>row.packId===packId);
        if (current && compareAdventureRevisions(current,metadata) > 0) {
          throw Error("A newer package is already active. Import that version to update this campaign.");
        }
        const model = await inspectRc14(source.archive);
        const plan = await planRc14Actors(source.archive, source.reference, env, protectedProfiles);
        const privatePlan = await planRc14Vault(source.archive, plan, env.digest);
        const {earlierRc14ArchiveRevisions} = await import("./gap-projection-import.mjs");
        const savedArchives = rc14Archives().filter(row=>row.packId===packId&&row.version===version&&!row.pending);
        const previous = earlierRc14ArchiveRevisions(archiveRevision)
          .map(revision=>savedArchives.find(row=>row.archiveRevision===revision)).find(Boolean);
        const {previewGap} = await import("./gap-preview.mjs");
        const loadSource = async entry => {
          const file = await loadRc14Archive(entry.id, signal);
          const preview = await previewGap(file, {systemId:game.system.id,digest:env.digest,signal});
          const archive = getGapAdventureSource(preview)?.archive;
          if (!archive) throw Error("Tome could not verify the previously installed adventure.");
          return archive;
        };
        let prior;
        if (previous) {
          env.progress("Reading previously imported artwork…");
          prior = await loadSource(previous);
          env.previousRc14Artwork = await readRc14ArtworkBindings(prior);
          env.renderPreviousRc14Artwork = (bindings, selected, legacy) =>
            prepareRc14ProjectionImages(prior, bindings, selected, env.digest, env.canWrite, legacy);
        }
        const previousModel = !current ? null : compareAdventureRevisions(current,metadata) === 0 ? model :
          await inspectRc14(current.id === previous?.id ? prior : await loadSource(current));
        const reconciliation = reconcileAdventureSource(model,previousModel);
        const noteBaseline = previousModel === model ? prior ?? model.archive : previousModel?.archive;
        let previousPrivatePlan;
        if (noteBaseline === model.archive) previousPrivatePlan = privatePlan;
        else if (noteBaseline) {
          const bindings = await noteBaseline.json(noteBaseline.manifest.standardPlayContract.bindingIndex);
          const paths = new Map(bindings.records.map(row=>[row.sourceActorId,row.path]));
          previousPrivatePlan = await planRc14Vault(noteBaseline,{
            actors:plan.actors.flatMap(actor=>{
              const profilePath = paths.get(actor.sourceActorId);
              return profilePath ? [{...actor,profilePath}] : [];
            })
          },env.digest);
        }
        env.renderLegacyRc14Artwork = (bindings, selected) =>
          prepareRc14ProjectionImages(source.archive, bindings, selected, env.digest, env.canWrite, true);
        const assetRoot = "worlds/" + game.world.id + "/assets/actors/";
        env.isRc14ProjectedImage = path => Boolean(path && (path.startsWith("data:image/webp;base64,") ||
          (path.startsWith(assetRoot) && /^(?:(?:img|prototypeToken-texture-src)-[\w-]+|[a-zA-Z0-9]{16}-(?:img|prototypeToken-texture-src))\.webp$/.test(path.slice(assetRoot.length)))));
        const projectedBytes = image => Uint8Array.from(atob(image.split(",")[1]), character => character.charCodeAt(0));
        if (game.release.generation === 13) {
          let folderReady;
          env.persistRc14ProjectedImage = async (purpose, image) => {
            signal.throwIfAborted();
            if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");
            const picker = foundry.applications.apps.FilePicker.implementation;
            const bytes = projectedBytes(image);
            const field = purpose === "portrait" ? "img" : "prototypeToken-texture-src";
            const name = field + "-tome-gap-" + await env.digest(bytes) + ".webp";
            const folder = assetRoot.slice(0,-1);
            folderReady ??= (async () => {
              const parent = folder.slice(0,folder.lastIndexOf("/"));
              for (const path of [parent,folder]) {
                const exists = await picker.browse("data",path).then(result=>!result.error,()=>false);
                if (!exists) {
                  const created = await picker.createDirectory("data",path);
                  if (created?.error) throw Error(created.error);
                }
              }
            })();
            await folderReady;
            if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");
            const result = await picker.upload("data",folder,new File([bytes],name,{type:"image/webp"}),{},{notify:false});
            if (result?.error || result?.path !== assetRoot + name) throw Error("The updated Actor image could not be saved.");
            return result.path;
          };
        }
        env.matchesRc14ProjectedImage = async (path, expected) => {
          if (path.startsWith("data:")) return path === expected;
          signal.throwIfAborted();
          if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");
          const response = await fetch(foundry.utils.getRoute(path), {signal, credentials:"same-origin",cache:"no-store"});
          if (!response.ok) return false;
          const bytes = new Uint8Array(await response.arrayBuffer());
          const priorBytes = projectedBytes(expected);
          return bytes.length === priorBytes.length && bytes.every((byte, index) => byte === priorBytes[index]);
        };
        signal.throwIfAborted();
        const {entry, reused} = await saveRc14Archive(source.archive.file, metadata, signal, env.progress);
        const actorReport = await installRc14Actors(plan, env, this.gapPreview.title);
        const standardNames = new Map(plan.actors.filter(row => !row.protectedActor).flatMap(({document}) => {
          const actor = game.actors.get(document._id);
          return actor?.getFlag(ID,"gapStandardReference") === document.flags[ID].gapStandardReference &&
            actor.getFlag(ID,"gapProtectedNpc") !== true && actor.name !== "Protected NPC" ? [[actor.id,actor.name]] : [];
        }));
        for (const scene of game.scenes.contents) {
          const tokenUpdates = scene.tokens.contents.flatMap(token => {
            const name = standardNames.get(token.actorId);
            if (!name) return [];
            const tokenName = token.name === "Protected NPC";
            const deltaName = !token.actorLink && token.delta?.name === "Protected NPC";
            const artwork = actorReport.tokenArtwork?.get(token.actorId);
            const refreshArtwork = artwork?.before && artwork.before === token.texture.src;
            return tokenName || deltaName || refreshArtwork ? [{_id:token.id,...(tokenName && {name}),
              ...(deltaName && {"delta.name":name}),...(refreshArtwork && {"texture.src":artwork.after})}] : [];
          });
          if (!tokenUpdates.length) continue;
          if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");
          await scene.updateEmbeddedDocuments("Token",tokenUpdates);
        }
        env.progress("Linking private profiles and references to Actors…");
        const vaultReport = await saveRc14Vault(packId, privatePlan, env, api()?.privateVault, previousPrivatePlan);
        let actorIssue = "";
        try {
          await installGapReference(source.reference, this.gapPreview.id, env);
        } catch (error) {
          actorIssue = error.message;
        }
        const coverage = completeRc14Coverage({...model.coverage,reconciliation}, actorReport, vaultReport, plan,
          id => game.actors.get(id), actorIssue);
        const active = !actorIssue && !actorReport.issues.length && !coverage.spellsNotImported && !vaultReport.issues.length;
        if (active) {
          await saveRc14GmActorNames(Object.fromEntries(plan.actors.filter(row => row.gmName)
            .map(row => [row.document._id,row.gmName])),signal,entry.id);
          await activateRc14Archive(entry,signal);
          rememberRc14(entry.id,model);
          Hooks.callAll("adventurersTomeRc14ArtworkChanged",{id:entry.id,packId});
        }
        this.gapFull = {id: entry.id, reused, chapters: model.chapters.length, encounters: model.encounterCount,
          areas: model.areaCount, maps: model.mapCount, profiles: model.profileCount, rewards: model.rewardCount,
          active, actorIssue, actorReport, vaultReport, coverage};
      });
    }

    async openRc14Archive() {
      gm();
      if (!this.gapFull?.active) return;
      const {openRc14Workspace} = await import("./gap-rc14-workspace.mjs");
      const workspace = await openRc14Workspace(this.gapFull.id);
      await this.minimize();
      workspace.bringToFront();
    }

    downloadRc14Attacks() {
      gm();
      const report = this.gapFull?.actorReport.attackInventory;
      if (!report || !api()?.securePrivateVault?.unlocked()) return;
      foundry.utils.saveDataToFile(JSON.stringify({...report,packId:this.gapPreview.id,
        version:this.gapPreview.version},null,2),"application/json","rc14-attack-reconciliation-gm.json");
    }

    downloadRc14Coverage() {
      gm();
      const report = this.gapFull?.coverage;
      if (!report || !api()?.securePrivateVault?.unlocked()) return;
      foundry.utils.saveDataToFile(JSON.stringify(report,null,2),"application/json","gap-import-coverage-gm.json");
    }

    gapInstallEnv(signal, {repairPrivateAttacks = false, updateCampaignInfo = false} = {}) {
      const worldId = game.world.id;
      const userId = game.user.id;
      const digest = AdventurersTomeMigrationCore.digest;
      const packageId = digest(new TextEncoder().encode("gap:" + this.gapPreview.id));
      const canWrite = () => !signal.aborted && game.user?.isGM && game.user.id === userId &&
        game.world.id === worldId && game.system.id === "genesys-vtt";
      const unlinkedTokens = new Map();
      for (const scene of game.scenes.contents) {
        for (const token of scene.tokens ?? []) {
          if (token.actorLink || !token.actorId) continue;
          const tokens = unlinkedTokens.get(token.actorId) ?? [];
          tokens.push(token);
          unlinkedTokens.set(token.actorId, tokens);
        }
      }
      async function writeGapNotes(source, notes, metadataKey) {
        const vault = api()?.privateVault;
        if (!canWrite() || !vault?.allowed()) throw Error("Unlock Private Vault and reimport these records.");
        const prior = new Map(vault.notes(source).map(note => [note.id, note]));
        if (notes.every(note => prior.get(note.id)?.[metadataKey] === note[metadataKey] &&
          !note.gapAttackArchive?.length)) return;
        const {attackText} = metadataKey === "gapAttack" ? await import("./gap-attacks.mjs") : {};
        await vault.saveNotes(source, current => {
          if (!canWrite()) throw Error("GM access changed.");
          const pending = new Map(notes.map(note => [note.id, note]));
          const updated = current.map(note => {
            const incoming = pending.get(note.id);
            if (!incoming) return note;
            pending.delete(note.id);
            const archives = new Map((note.gapAttackArchive ?? []).map(row => [row.uuid, row]));
            for (const row of incoming.gapAttackArchive ?? []) archives.set(row.uuid, row);
            const changes = {};
            if (attackText && note.gapAttack !== incoming.gapAttack) {
              changes.gapAttackV2Review = null;
              try {
                if (note.body === attackText(JSON.parse(note.gapAttack).profile)) {
                  changes.body = incoming.body;
                  changes.richText = "";
                }
              } catch { /* Preserve custom and legacy text. */ }
            }
            return {...note, ...changes, [metadataKey]: incoming[metadataKey],
              ...(archives.size ? {gapAttackArchive: [...archives.values()]} : {})};
          });
          return [...updated, ...pending.values()];
        });
      }
      return {canWrite, digest, repairPrivateAttacks,
        prepareMagic:typeof game.genesysMagic?.prepare === "function"
          ? (actor, spell) => game.genesysMagic.prepare(actor, spell) : undefined,
        nativeAcid:game.genesysMagic?.actionCatalog?.attack?.effects?.some(row=>row.id === "acid") === true,
        prepareGapReferenceImages: async (bindings, selected) => {
          const {getGapAdventureSource} = await import("./gap-preview.mjs");
          const {prepareRc14ProjectionImages} = await import("./gap-rc14-workspace.mjs");
          const archive = getGapAdventureSource(this.gapPreview)?.archive;
          return prepareRc14ProjectionImages(archive, bindings, selected, digest, canWrite);
        },
        canWriteGapReference: () => canWrite() && game.users.activeGM?.id === userId &&
          api()?.privateVault?.allowed() === true && typeof api()?.privateVault?.saveNotesBatch === "function" &&
          Boolean(CONFIG.Actor.dataModels.npc && CONFIG.Item.dataModels.weapon && CONFIG.Item.dataModels.armor),
        ...(updateCampaignInfo ? {async applyCampaignInfo(info) {
          let count = 0;
          for (const key of ["campaignTitle", "campaignSubtitle", "welcomeTitle", "welcomeText"]) {
            if (!info?.[key]) continue;
            if (!canWrite()) throw Error("GM access changed.");
            await globalThis.ATTestAI.settings.set(ID, key, info[key]);
            count++;
          }
          return count;
        }} : {}),
        hasUnlinkedAttackCopies(actor, rows) {
          const names = new Set(rows.map(row => row.data.name));
          return (unlinkedTokens.get(actor.id) ?? []).some(token =>
            token.actor?.items?.some(item => item.type === "weapon" && names.has(item.name)));
        },
        isPrivateDocument: document => canWrite() && Number(document.ownership?.default ?? 0) === 0 &&
          !game.users.contents.some(user => !user.isGM && document.testUserPermission(user, "LIMITED")),
        nativeTalents() {
          const library = game.genesysTalentLibrary;
          return new Map((library?.protocol === "genesys-talent-library-v1" ? library.list() : []).map(row => [row.id, row]));
        },
        async writeCharacterProfiles(packId, updates) {
          const vault = api()?.privateVault;
          if (!canWrite() || !vault?.allowed()) throw Error("Unlock Private Vault and reimport these records.");
          const {mergeGapCharacterProfileNotes} = await import("./gap-character-profiles.mjs");
          const result = await vault.saveNotesBatch(updates.map(({actor, notes}) => ({
            source: actor, update(current) {
              if (!canWrite()) throw Error("GM access changed.");
              return mergeGapCharacterProfileNotes(packId, current, notes);
            }
          })));
          if (!result.legacySynced) throw Error("Private Vault saved the profiles. GM Notebook synchronization needs to be retried.");
        },
        async prepareTruebloodArt(document, noteId, path, bytes, title) {
          const vault = api()?.privateVault;
          if (!canWrite() || !vault?.allowed()) throw Error("Unlock Private Vault before importing artwork.");
          const sourceHash = await digest(bytes);
          const note = vault.notes(document).find(entry => entry.id === noteId);
          const prior = note?.attachments?.find(ref => ref.id === note.gapTrueblood?.artworkId);
          if (prior?.sourceHash === sourceHash && prior.recipientOnly && prior.vaultData) return prior;
          const type = /\.png$/i.test(path) ? "image/png" : /\.jpe?g$/i.test(path) ? "image/jpeg" : "image/webp";
          const ref = await api().privateVaultMedia.prepareRecipientImage(new File([bytes], "gap-image", {type}));
          return {...ref, caption: title, sourceHash};
        },
        async writeTrueblood(updates) {
          const vault = api()?.privateVault;
          if (!canWrite() || !vault?.allowed()) throw Error("Unlock Private Vault before importing private Trueblood records.");
          const {mergeGapTruebloodNotes} = await import("./gap-trueblood.mjs");
          const result = await vault.saveNotesBatch(updates.map(({document, notes}) => ({
            source: document, update(current) {
              if (!canWrite()) throw Error("GM access changed.");
              return mergeGapTruebloodNotes(current, notes);
            }
          })));
          if (!result.legacySynced) throw Error("Private Vault saved the records. GM Notebook synchronization needs to be retried.");
        },
        writeTalentReferences: (source, notes) => writeGapNotes(source, notes, "gapTalent"),
        writeAttackReferences: (source, notes) => writeGapNotes(source, notes, "gapAttack"),
        get: (type, id) => ({Scene: game.scenes, Actor: game.actors, Item: game.items, JournalEntry: game.journal})[type]?.get(id),
        list: type => ({Scene: game.scenes, Actor: game.actors, Item: game.items, JournalEntry: game.journal})[type]?.contents,
        create: (type, data) => getDocumentClass(type).create(data, {keepId: true, adventurersTomeIdentityChecked: true}),
        createManyActors: rows => getDocumentClass("Actor").createDocuments(rows, {keepId: true, keepEmbeddedIds: true,
          adventurersTomeIdentityChecked: true}),
        async folder(type, name, parent) {
          const existing = game.folders.find(row => row.type === type && row.name === name && (row.folder?.id ?? null) === parent);
          if (existing) return existing.id;
          if (!canWrite()) throw Error("GM access changed.");
          return (await getDocumentClass("Folder").create({type, name, folder: parent})).id;
        },
        validateActor(data) {
          const ActorModel = CONFIG.Actor.dataModels[data.type];
          if (!ActorModel) throw Error("The Genesys Actor schema is unavailable.");
          new ActorModel(data.system, {strict: true});
          for (const item of data.items) new CONFIG.Item.dataModels[item.type](item.system, {strict: true});
        },
        async uploadImage(path, bytes) {
          const sha256 = await digest(bytes);
          const uploads = await restoreMedia({assets: [{source: path, packagePath: path, sha256}],
            files: new Map([[path, bytes]]), packageId: await packageId, signal});
          return {path: uploads[path]};
        },
        progress: message => {
          const progress = this.element?.querySelector("[data-gap-progress]");
          if (progress) progress.textContent = message;
        }
      };
    }

    async importGapBrief(encounterId) {
      gm();
      if (game.system.id !== "genesys-vtt" || this.busy || !this.gapPreview) return;
      this.gapBrief = null;
      return this.run(async signal => {
        const {createGapEncounterBrief, registerGapAdventure, requireLegacyGapImport} = await import("./gap-preview.mjs");
        requireLegacyGapImport(this.gapPreview);
        const env = this.gapInstallEnv(signal);
        const folder = await env.folder("JournalEntry", this.gapPreview.title, null);
        const journalEnv = {
          ...env, get: id => env.get("JournalEntry", id),
          create: data => env.create("JournalEntry", {...data, folder})
        };
        await registerGapAdventure(this.gapPreview, journalEnv);
        this.gapBrief = await createGapEncounterBrief(this.gapPreview, encounterId, journalEnv);
      });
    }

    async importGapEncounter(button) {
      gm();
      if (game.system.id !== "genesys-vtt" || this.busy || !this.gapPreview) return;
      const panel = button.closest("[data-gap-encounter]");
      const choices = {
        includeOptional: panel.querySelector('[name="gapIncludeOptional"]')?.checked === true
      };
      this.gapEncounter = null;
      this.gapBrief = null;
      return this.run(async signal => {
        const {materializeGapEncounter} = await import("./gap-materialize.mjs");
        const {registerGapAdventure, requireLegacyGapImport} = await import("./gap-preview.mjs");
        requireLegacyGapImport(this.gapPreview);
        const env = this.gapInstallEnv(signal);
        const journalFolder = await env.folder("JournalEntry", this.gapPreview.title, null);
        await registerGapAdventure(this.gapPreview, {...env, get:id => env.get("JournalEntry", id),
          create:data => env.create("JournalEntry", {...data, folder:journalFolder})});
        this.gapEncounter = await materializeGapEncounter(this.gapPreview, button.dataset.encounterId, choices, {
          ...env,
          create: async (type, data) => {
            const root = await env.folder(type, this.gapPreview.title, null);
            const folder = type === "Actor" ? await env.folder(type, "Encounter groups", root) : root;
            return env.create(type, {...data, folder});
          }
        });
        this.gapBrief = this.gapEncounter.brief;
      });
    }

    openGapActor(id) {
      gm();
      if (game.system.id === "genesys-vtt" && this.gapEncounter?.actors.some(actor => actor.id === id)) {
        return game.actors.get(id)?.sheet?.render(true);
      }
    }

    async openGapBrief() {
      gm();
      if (game.system.id !== "genesys-vtt") return;
      const id = this.gapBrief?.id ?? this.gapAdventure?.firstId;
      if (await api().openAdventure(id)) await this.close();
    }

    async loadPackage() {
      const root=this.element?.[0]||this.element,file=root.querySelector('[name="migrationPackage"]')?.files?.[0];
      if(this.busy)return;this.importAnalysis=null;this.sceneBackgroundRepairResult=null;this.contactEditSource=null;this.contactEditPinned=false;this.gmPrivateBundle=null;this.gmPrivateResult=null;this.contentPreview=null;this.contentResult=null;this.importPlan=null;this.importPackage=null;this.importResult=null;this.importFileName=file?.name||'';
      if(!file){return this.run(async()=>{this.contentPreview=api().transfer.content.preview(this.contentText,'Pasted text',this.contentMode);this.reviewedContentText=this.contentText;this.reviewedContentMode=this.contentMode;this.contentResult=null;this.importPackage=null;this.importPlan=null;});}
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(bytes[0]!==0x50||bytes[1]!==0x4b)return this.run(async()=>{if(bytes.length>64*1024*1024)throw Error('JSON or text file exceeds 64 MiB.');this.contentText=new TextDecoder().decode(bytes);if(AdventurersTomeTransferContent.detect(this.contentText)==='gm-private'){const bundle=JSON.parse(this.contentText);AdventurersTomeGmPrivateTransfer.validate(bundle);this.gmPrivateBundle=bundle;this.importFileName=file.name;return;}if(bytes.length>5*1024*1024)throw Error('Text content exceeds 5 MiB.');this.contentPreview=api().transfer.content.preview(this.contentText,file.name,this.contentMode);this.reviewedContentText=this.contentText;this.reviewedContentMode=this.contentMode;this.contentResult=null;this.importPackage=null;this.importPlan=null;this.importFileName=file.name;});
      this.contentPreview=null;this.contentResult=null;
      return this.run(async()=>{this.importProgress=null;this.importResult=null;this.importPlan=null;this.importFileName=file.name;this.importPackage=await api().migration.readPackage(new Uint8Array(await file.arrayBuffer()));const saved=this.importPackage.privateData?privateEnv().state().imports?.[this.importPackage.packageId]?.users:null;this.userMapping=saved|| (this.importPackage.privateData?{[this.importPackage.privateData.gmOwnerId]:game.user.id}:{});await api().migration.refreshImportedPacks(this.importPackage.packageId);this.importPlan=this.initialPlan();});
    }
    contentChoices(){const root=this.element?.[0]||this.element;return {choices:Object.fromEntries([...root.querySelectorAll('[data-content-choice]')].map(el=>[el.dataset.contentChoice,el.value])),links:Object.fromEntries([...root.querySelectorAll('[data-content-link]')].map(el=>[el.dataset.contentLink,el.value]))};}
    async applyContent(){const {choices,links}=this.contentChoices();return this.run(async signal=>{if(this.contentText!==this.reviewedContentText||this.contentMode!==this.reviewedContentMode)throw Error('Content or type changed after preview. Preview Import again.');const preview=this.contentPreview;this.contentPreview=null;this.contentResult=await api().transfer.content.apply(preview,choices,links,{signal,progress:row=>this.progress(row)});this.contentResult.remaining=preview.entries.length-this.contentResult.created-this.contentResult.updated-this.contentResult.skipped-this.contentResult.failed;if(!this.contentResult.cancelled&&!this.contentResult.failed&&!this.contentResult.linksFailed)this.contentText='';});}
    async restoreGmPrivate(){const root=this.element?.[0]||this.element,mapping=root.querySelector('[name="gmPrivateMapping"]')?.value,bundle=this.gmPrivateBundle;return this.run(async signal=>{this.gmPrivateResult=await AdventurersTomeGmPrivateTransfer.restore(privateEnv(),bundle,mapping,signal);});}
    async undoContent(){gm();if(!await foundry.applications.api.DialogV2.confirm({window:{title:'Undo last content import'},content:'<p>Remove entries created by the latest content import and restore the fields and links it changed?</p>',rejectClose:false}))return;return this.run(async()=>{await api().transfer.content.undo();this.contentResult=null;this.contentPreview=null;});}
    async clearHistory(){gm();if(!await foundry.applications.api.DialogV2.confirm({window:{title:'Clear import history'},content:'<p>Clear the audit history? Imported documents remain.</p>',rejectClose:false}))return;return this.run(()=>api().clearImportHistory());}
    saveJson(data,name){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);}
    async downloadContent(copy=false){return this.run(async()=>{const data=this.exportKind==='gm-private'?await AdventurersTomeGmPrivateTransfer.exportWithMedia(privateEnv()):api().transfer.content.exportContent(this.exportKind);if(copy)await navigator.clipboard.writeText(JSON.stringify(data,null,2));else this.saveJson(data,`tome-${this.exportKind}-${game.world.id}.json`);});}
    async personalImport(){if(this.busy)return;const root=this.element?.[0]||this.element,file=root.querySelector('[name="chronicleFile"]')?.files?.[0],receipt=root.querySelector('[name="chronicleReceipt"]')?.value;this.busy=true;this.personalError='';try{if(!file)throw Error('Choose your Chronicle JSON file.');if(file.size>64*1024*1024)throw Error('Chronicle file exceeds 64 MiB.');this.personalResult=await AdventurersTomeChronicleStorage.importOwn(JSON.parse(await file.text()),receipt);}catch(error){this.personalError=error.message;}finally{this.busy=false;await this.render({force:true});}}
    async personalExport(){if(this.busy)return;try{this.saveJson(AdventurersTomeChronicleStorage.exportOwn(),`tome-chronicle-${game.user.id}.json`);}catch(error){this.personalError=error.message;await this.render({force:true});}}
    async reviewImport() {
      const choices=this.importChoices(),options=this.isTaf()?this.tafOptions():null;return this.run(async()=>{this.importPlan=options?api().migration.proposeTaf(this.importPackage,choices,{...options,userMapping:this.userMapping}):api().migration.prepare(this.importPackage,choices,this.userMapping);if(this.contactEditSource&&!this.contactEditPinned&&this.importPlan.rows.find(row=>row.sourceUuid===this.contactEditSource)?.status==='ready')this.contactEditSource=null;});
    }
    tafContext(){
      const groups=this.importPackage?api().migration.tafGroups(this.importPackage):[];
      const actors=(this.importPlan?.rows||[]).filter(row=>row.type==='Actor');
      return {accountMappingNeedsReview:Boolean(this.accountMappingNeedsReview),tafCharacters:actors.filter(row=>row.choice.type==='character').length,tafNpcs:actors.filter(row=>row.choice.type==='npc').length,newPlayerCount:Object.values(this.userMapping||{}).filter(id=>id==='new-player').length,tafSceneBase:this.tafSceneBase!==false,tafFallbackNpc:(this.tafFallback??'npc')==='npc',tafFallbackCharacter:this.tafFallback==='character',tafGroups:groups.map(group=>{const choice=this.importPlan?.rows.find(row=>row.type==='Actor'&&JSON.stringify([row.packId||'',row.sourceData.folder||''])===group.id)?.choice;
        const role=this.tafGroupChoices?.[group.id]??group.suggested;return {...group,isCharacter:role==='character',isNpc:role==='npc'};}),hasTafGroups:Boolean(groups.length),tafPrepared:this.importPlan?.rows.some(row=>row.choice.tafTransfer),importAnalysis:this.importAnalysis};
    }
    mappingSuggestions(row){return row.suggestions?.filter(s=>!row.choice.tafTransfer||this.showAllMappings||s.target||row.choice.attributes?.[s.id]).map(s=>{const selected=row.choice.attributes?.[s.id]??s.applied??'';return {...s,selected,options:['health','will','nature','resources','circles'].map(field=>({field,selected:selected===field}))};});}
    async prepareTaf(){
      if(this.busy)return;const options=this.tafOptions(),choices=this.importChoices();
      return this.run(async()=>{this.importPlan=api().migration.proposeTaf(this.importPackage,choices,{...options,userMapping:this.userMapping});});
    }
    isTaf(){return this.importPackage?.manifest.source.systemId==='taf'&&game.system.id==='realm-guard';}
    tafOptions(){const root=this.element?.[0]||this.element;this.tafFallback=root.querySelector('[name="tafFallback"]')?.value??this.tafFallback??'npc';this.tafSceneBase=root.querySelector('[name="tafSceneBase"]')?.checked??this.tafSceneBase??true;this.tafGroupChoices=Object.fromEntries([...root.querySelectorAll('[data-taf-group]')].map(node=>[node.dataset.tafGroup,node.value]));return {groups:this.tafGroupChoices,fallback:this.tafFallback,sceneBase:this.tafSceneBase};}
    initialPlan(){
      if(!this.isTaf())return api().migration.prepare(this.importPackage,{},this.userMapping);
      this.tafFallback='npc';this.tafSceneBase=true;this.tafGroupChoices={};
      this.userMapping=AdventurersTomeMigrationAccounts.propose({user:()=>game.user,users:()=>game.users.contents},this.importPackage.privateData,this.userMapping);
      const choices={};for(const actor of game.actors?.contents||[]){const saved=actor.flags?.[ID]?.migrationV1;if(saved?.packageId===this.importPackage.packageId&&saved.contactTargets&&saved.sourceUuid)choices[saved.sourceUuid]={contactTargets:Array.isArray(saved.contactTargets)?Object.fromEntries(saved.contactTargets.filter(row=>typeof row.key==='string'&&typeof row.targetUuid==='string').map(row=>[row.key,row.targetUuid])):{...saved.contactTargets}};}
      return api().migration.proposeTaf(this.importPackage,choices, {userMapping:this.userMapping});
    }
    async analyzeImported(){
      return this.run(async()=>{const engine=api().campaignRelationshipEvidence;if(!engine?.suggestMigration)throw Error('Tome relationship analysis is not ready. Reload Tome and try again.');
        const imported=api().migration.importedCopies(this.importPackage.packageId);this.importAnalysis=await engine.suggestMigration(imported);api().campaignIndex?.request?.('migration-import-complete');});
    }
    async reuseMappings() {
      const choices=this.importChoices();return this.run(async()=>{this.importPlan=api().migration.prepare(this.importPackage,api().migration.reuseMappings(this.importPackage,choices),this.userMapping);});
    }
    async repairSceneBackgrounds() {
      if(this.busy||!this.importPackage)return;
      this.sceneBackgroundRepairResult=null;
      this.importProgress=null;
      return this.run(async signal=>{
        this.sceneBackgroundRepairResult=await api().migration.repairSceneBackgrounds(this.importPackage,{signal,progress:row=>this.progress(row)});
      });
    }
    async classifyUnknown(type) {
      const choices=this.importChoices();
      return this.run(async()=>{this.importPlan=api().migration.prepare(this.importPackage,api().migration.classifyUnknown(this.importPackage,choices,type),this.userMapping);});
    }
    async toggleMappings() {
      const choices=this.importChoices();return this.run(async()=>{this.importPlan=api().migration.prepare(this.importPackage,choices,this.userMapping);this.showAllMappings=!this.showAllMappings;});
    }
    async executeImport() {
      return this.importReady();
    }
    async importReady() {
      let choices=this.importChoices();const taf=this.isTaf(),options=taf?this.tafOptions():null;this.importProgress=null;this.importResult=null;return this.run(async signal=>{if(taf){const proposal=api().migration.proposeTaf(this.importPackage,choices,{...options,userMapping:this.userMapping});choices=Object.fromEntries(proposal.rows.map(row=>[row.sourceUuid,row.choice]));}this.userMapping=await AdventurersTomeMigrationAccounts.resolve({user:()=>game.user,users:()=>game.users.contents,playerRole:globalThis.CONST?.USER_ROLES?.PLAYER||1,create:data=>getDocumentClass('User').create(data)},this.importPackage.privateData,this.userMapping,this.importPackage.manifest.source);await api().migration.refreshImportedPacks(this.importPackage.packageId);this.importPlan=api().migration.approveReady(this.importPackage,choices,this.userMapping);this.importResult=await api().migration.execute(this.importPlan,{signal,progress:row=>this.progress(row)});if(this.importResult.privateDataRestored)this.progress({phase:'private',message:'Import complete — GM data and mapped permissions restored.'});});
    }
  }
  let app,sourceEpoch=0;
  for(const type of ['Actor','Item','JournalEntry','JournalEntryPage','Scene','Token','Tile','Wall','AmbientLight','AmbientSound','Note','Drawing','MeasuredTemplate','Region','RegionBehavior','Playlist','PlaylistSound','RollTable','TableResult','Folder','Adventure','Macro','Cards'])for(const operation of ['create','update','delete'])Hooks.on(`${operation}${type}`,()=>{sourceEpoch++;});
  function attach() {
    const core=api();if(!core||core.migration)return;
    const toolkit=AdventurersTomeMigrationCore.createMigrationToolkit({user:()=>game.user,world:()=>game.world,system:()=>game.system,module:()=>globalThis.ATTestAI.modules.get(ID),foundryVersion:()=>game.version,
      collection:key=>game[key]?.contents||[],packs:()=>[...game.packs.values()],revision:()=>sourceEpoch,yield:()=>new Promise(resolve=>setTimeout(resolve,0)),readAsset,privateSnapshot:()=>globalThis.ATTestAI.settings?.settings?AdventurersTomePrivateMigration.capture(privateEnv()):null});
    const migratedPacks=id=>[...game.packs.values()].filter(pack=>pack.collection.startsWith(`world.tome-migration-${id.slice(0,12)}-`));
    const refreshImportedPacks=async id=>{gm();for(const pack of migratedPacks(id))await pack.getDocuments();};
    let importing=false;
    const migrationDocuments=id=>[...['actors','items','journal','scenes','playlists','tables','folders'].flatMap(key=>(game[key]?.contents||[]).filter(doc=>!doc.flags?.[ID]?.migrationV1?.sourceUuid?.startsWith('Compendium.'))),...migratedPacks(id).flatMap(pack=>[...(pack.contents||[]),...(pack.folders?.contents||[])])];
    const importer=AdventurersTomeMigrationImport.createImporter({user:()=>game.user,world:()=>game.world,
      scenes:()=>game.scenes.contents,defaultSceneLevel:()=>getDocumentClass('Scene').metadata.defaultLevelId,
      users:()=>game.users.contents,restoreMedia,restorePortraits:options=>AdventurersTomeMigrationPortraits.restore({user:()=>game.user,systemId:()=>game.system.id,available:async(path,signal)=>{try{const routed=/^(?:[a-z]+:|\/)/i.test(path)?path:(foundry.utils.getRoute?.(path)||path),url=new URL(routed,document.baseURI);if(!['http:','https:'].includes(url.protocol)||url.origin!==location.origin)return null;const response=await fetch(url.href,{method:'HEAD',signal,credentials:'same-origin'});return response.ok?true:[404,410].includes(response.status)?false:null;}catch(error){if(signal?.aborted)throw error;return null;}}},options),restoreRelationships:options=>AdventurersTomeMigrationRelationships.restore({user:()=>game.user,systemId:()=>game.system.id,api:()=>game.realmGuard?.core?.m8,actor:uuid=>fromUuid(uuid),progression:async(actor,fate,persona)=>{const target=await import(foundry.utils.getRoute('systems/realm-guard/module/progression.mjs'));if(typeof target.setProgressionTotals!=='function')throw Error('Target system has no progression restoration API.');return target.setProgressionTotals(actor,fate,persona);}},options),restorePrivate:options=>AdventurersTomePrivateMigration.restore(privateEnv(),options),
      beginImport:async()=>{importing=true;await core.backendFolderParity?.pauseForMigration?.();},endImport:async()=>{importing=false;core.backendFolderParity?.resumeAfterMigration?.();Hooks.callAll?.('adventurersTomeMigrationFinished');},
      reuseStandardFolders:async(rows,packageId)=>{const bootstrap=await core.folderQuickCreate?.bootstrap?.();const aliases=AdventurersTomeMigrationCore.standardFolderAliases(rows,bootstrap);for(const [sourceUuid,targetUuid] of Object.entries(aliases)){const folder=game.folders.get(targetUuid.split('.')[1]);const previous=folder.flags?.[ID]?.migrationFolderAliasesV1||[];if(!previous.some(row=>row.packageId===packageId&&row.sourceUuid===sourceUuid))await globalThis.ATTestAI.flags(folder).setFlag(ID,'migrationFolderAliasesV1',[...previous,{packageId,sourceUuid,targetUuid}]);}return aliases;},
      ensurePack:async({packageId,sourceId,label,type})=>{gm();const name=AdventurersTomeMigrationCore.packName(packageId,sourceId),key=`world.${name}`;let pack=game.packs.get(key);if(!pack){const Collection=foundry.documents?.collections?.CompendiumCollection||globalThis.CompendiumCollection;if(!Collection?.createCompendium)throw Error('Foundry compendium creation is unavailable.');pack=await Collection.createCompendium({name,label:`${label} — Migrated`,type,package:'world',system:game.system.id});}if(!pack||pack.documentName!==type)throw Error('Migration compendium has an incompatible document type.');await pack.configure({locked:false,ownership:{PLAYER:'NONE',TRUSTED:'NONE',ASSISTANT:'NONE',GAMEMASTER:'OWNER'}});return pack.collection;},
      system:()=>({id:game.system.id,version:game.system.version,types:{Actor:Object.keys(CONFIG.Actor.dataModels||{}),Item:Object.keys(CONFIG.Item.dataModels||{})}}),
      validateCopy:(type,data)=>{
        const validate=(kind,raw)=>{
          if(!['Actor','Item'].includes(kind))return;
          const Model=CONFIG[kind].dataModels?.[raw.type];
          if(typeof Model==='function'){const model=new Model(structuredClone(raw.system||{}),{strict:true});if(model.validate({changes:structuredClone(raw.system||{}),strict:true,clean:false,fallback:false})===false)throw Error(`Invalid ${kind} system data.`);}
          if(kind==='Actor')for(const item of raw.items||[]){if(!CONFIG.Item.dataModels?.[item.type])throw Error(`Unsupported embedded Item type: ${item.type}`);validate('Item',item);}
        };validate(type,data);return true;
      },
      randomId:()=>foundry.utils.randomID(),hasPackage:id=>['actors','items','journal','scenes','playlists','tables','folders'].some(key=>(game[key]?.contents||[]).some(doc=>doc.flags?.[ID]?.migrationV1?.packageId===id)),
      imported:id=>Object.fromEntries(migrationDocuments(id).flatMap(doc=>{
        const aliases=(doc.flags?.[ID]?.migrationFolderAliasesV1||[]).filter(row=>row.packageId===id).map(row=>[row.sourceUuid,doc.uuid]);
        const record=doc.flags?.[ID]?.migrationV1;if(record?.packageId!==id)return aliases;
          const pairs=record.identities?AdventurersTomeMigrationCore.identityPairs(record):[[record.sourceUuid,doc.uuid]];
          return [...aliases,...pairs.filter(([,uuid])=>typeof fromUuidSync!=='function'||fromUuidSync(uuid))];
      })),
      // The approved plan copies distinct source UUIDs, even when their names match existing documents.
      create:(type,data,{pack}={})=>getDocumentClass(type).create(data,{keepId:true,renderSheet:false,cloning:true,adventurersTomeIdentityChecked:true,...(pack?{pack}:{})})});
    const content=AdventurersTomeTransferContent.create({user:()=>game.user,api:()=>core,revision:()=>sourceEpoch});
    const open=({tab='import',mode='auto',kind,adventure=false}={})=>{if(!game.user)throw Error('Sign in to Import & Export.');if(!app||app.ownerId!==game.user.id){app?.close();app=new TomeMigrationApp();app.ownerId=game.user.id;}app.activeTab=tab;app.contentMode=mode;if(adventure&&game.user.isGM&&game.system.id==='genesys-vtt')app.focusGap=true;if(kind&&game.user.isGM&&app.exportKind!==kind){app.exportKind=kind;app.jsonExport=null;}return app.render({force:true});};
    core.transfer=Object.freeze({open,content});
    core.migration=Object.freeze({...toolkit,...importer,importedCopies:id=>migrationDocuments(id).filter(doc=>doc.flags?.[ID]?.migrationV1?.packageId===id),refreshImportedPacks,isImporting:()=>importing,open:options=>{gm();return open(options);}});
  }
  Hooks.once('ready',attach);
  Hooks.on('adventurersTomeCoreApiReady',attach);
})();
