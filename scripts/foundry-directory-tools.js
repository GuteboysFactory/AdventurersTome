import {ownershipLevel,ownershipLevels} from './people-ownership.mjs';
import {rc14ArchiveAccess,rc14GmActorNames} from './gap-rc14-archive.mjs';

const ID='adventurers-tome';
const types=['Actor','Item','JournalEntry','Scene','RollTable','Cards'];
const views=new Map(), mounted=new WeakSet();
const privateLabels=new Map();
const privateProfiles=new Map();
const searchableDirectories=new WeakSet();
const privateTokenLabels=new WeakSet();
let gmTokenNames={};
const privatePortraits=new Map();
const privateTokenArt=new Map();
let artworkEpoch=0;
const tome=()=>game.modules.get(ID)?.api;
const esc=value=>foundry.utils.escapeHTML(String(value??''));
const dialog=()=>foundry.applications.api.DialogV2;
const fail=error=>ui.notifications.error(error.message);
const scope=()=>`${game.world.id}:${game.user.id}`;
const neutralArt=path=>!path||['icons/svg/mystery-man.svg','systems/genesys-vtt/assets/items/v1775/actor-human.svg'].includes(path)||
  /^modules\/adventurers-tome\/assets\/genesys-adversaries\/[a-z-]+\.webp$/.test(path);
const actorKey=actor=>actor?.token?.actorId??actor?.id;

async function paintPrivatePortrait(image,actor,names){
  const id=actorKey(actor);
  if(!image||!id||!names[id]||privatePortraits.get(image)?.src===image.getAttribute('src'))return;
  if(!neutralArt(actor.img)&&actor.img!==actor.prototypeToken?.texture?.src)return;
  const epoch=artworkEpoch,original=image.getAttribute('src');
  const {rc14GmArtworkUrl}=await import('./gap-rc14-workspace.mjs');
  if(epoch!==artworkEpoch||!rc14ArchiveAccess())return;
  const src=await rc14GmArtworkUrl(id);
  if(!src||epoch!==artworkEpoch||!rc14ArchiveAccess()||!image.isConnected||image.getAttribute('src')!==original)return;
  privatePortraits.set(image,{actor,original,src,draggable:image.draggable});
  image.src=src;
  image.draggable=false;
}

function clearPrivateArtwork(){
  artworkEpoch++;
  for(const [image,{original,src,draggable}] of privatePortraits){
    if(image.getAttribute('src')===src){
      if(original===null)image.removeAttribute('src');else image.src=original;
      image.draggable=draggable;
    }
  }
  privatePortraits.clear();
  for(const token of privateTokenArt.keys())clearPrivateTokenArtwork(token);
}

function clearPrivateTokenArtwork(token){
  const stamp=privateTokenArt.get(token);
  if(!stamp)return;
  const {mesh,original,texture}=stamp;
  if(token.mesh===mesh&&!mesh.destroyed&&mesh.texture===texture)mesh.texture=original;
  texture?.destroy(true);
  privateTokenArt.delete(token);
}

function paintPrivateTokenArtwork(token){
  if(!rc14ArchiveAccess()||!gmTokenNames[token.document?.actorId]||!token.mesh||!neutralArt(token.document.texture?.src)){
    clearPrivateTokenArtwork(token);
    return;
  }
  const pending=privateTokenArt.get(token);
  if(pending){
    if(pending.mesh===token.mesh&&pending.texture&&token.mesh.texture!==pending.texture){
      pending.original=token.mesh.texture;
      token.mesh.texture=pending.texture;
    }
    return;
  }
  const stamp={mesh:token.mesh,original:token.mesh.texture};
  privateTokenArt.set(token,stamp);
  const active=()=>rc14ArchiveAccess()&&privateTokenArt.get(token)===stamp&&token.mesh===stamp.mesh&&
    !stamp.mesh.destroyed&&neutralArt(token.document.texture?.src);
  void (async()=>{
    const {rc14GmArtworkUrl}=await import('./gap-rc14-workspace.mjs');
    if(!active())return;
    const src=await rc14GmArtworkUrl(token.document.actorId,'token');
    if(!src||!active())return;
    const image=new Image();
    image.src=src;
    await image.decode();
    if(!active())return;
    stamp.texture=PIXI.Texture.from(image);
    stamp.original=stamp.mesh.texture;
    stamp.mesh.texture=stamp.texture;
  })().catch(error=>console.warn("Adventurer's Tome | Could not display private token artwork.",error));
}

function paintPrivateActorLabel(label, actor, names){
  const actorId=actor?.token?.actorId??actor?.id;
  if(!label||!actorId||!names[actorId])return;
  if(!privateLabels.has(label))privateLabels.set(label,{actorId, original:label.textContent});
  label.textContent=names[actorId];
}

function prunePrivateActorLabels(){
  for(const label of privateLabels.keys())if(!label.isConnected)privateLabels.delete(label);
  for(const image of privatePortraits.keys())if(!image.isConnected)privatePortraits.delete(image);
}

function paintPrivateTokenLabel(token){
  if(!token?.nameplate||!token.document)return;
  const label=token.nameplate;
  const name=rc14ArchiveAccess()?gmTokenNames[token.document.actorId]:undefined;
  if(name&&name!==token.document.name){
    privateTokenLabels.add(label);
    if(label.text!==name)label.text=name;
  }else if(privateTokenLabels.delete(label)){
    label.text=token.document.name;
  }
}

function refreshPrivateTokenLabels(names=rc14GmActorNames()){
  gmTokenNames=names;
  for(const token of globalThis.canvas?.tokens?.placeables??[]){
    paintPrivateTokenLabel(token);
    paintPrivateTokenArtwork(token);
  }
}

function refreshPrivateActorLabels(){
  prunePrivateActorLabels();
  if(!rc14ArchiveAccess())clearPrivateArtwork();
  const names=rc14GmActorNames();
  refreshPrivateTokenLabels(names);
  for(const [label,{actorId,original}] of privateLabels){
    label.textContent=names[actorId]||original;
  }
  for(const [panel,imageUrl] of privateProfiles){
    if(panel.isConnected&&rc14ArchiveAccess())continue;
    if(imageUrl)URL.revokeObjectURL(imageUrl);
    panel.remove();
    privateProfiles.delete(panel);
  }
  const encounter=document.getElementById('genesys-encounter-tracker');
  if(encounter){
    if(rc14ArchiveAccess())paintGmEncounter(encounter,names);
    else encounter.querySelector('[data-tome-encounter-npc]')?.remove();
  }
}

function enableGmActorSearch(app){
  if(searchableDirectories.has(app)||typeof app._matchSearchEntries!=='function')return;
  searchableDirectories.add(app);
  const match=app._matchSearchEntries;
  app._matchSearchEntries=function(query,entries,folders,expand,options){
    match.call(this,query,entries,folders,expand,options);
    const filter=foundry.applications.ux.SearchFilter;
    for(const [id,name] of Object.entries(rc14GmActorNames())){
      if(!filter.testQuery(query,name))continue;
      const actor=this.collection.get(id);
      if(!actor)continue;
      entries.add(id);
      const visited=new Set();
      for(let folder=actor.folder;folder&&!visited.has(folder.id);folder=folder.folder){
        visited.add(folder.id);
        expand.add(folder.id);
      }
    }
  };
}

function paintGmEncounter(root,names){
  if(!Object.keys(names).length)return;
  for(const node of root.querySelectorAll('.gv-token[data-gv-turn], .genesys-participant-card-v1824[data-actor-ref]')){
    const ref=node.dataset.gvTurn??node.dataset.actorRef;
    const actor=foundry.utils.fromUuidSync(ref);
    paintPrivateActorLabel(node.querySelector('.genesys-participant-heading-v1824 strong, :scope > strong'),actor,names);
    void paintPrivatePortrait(node.querySelector('img'),actor,names).catch(console.warn);
  }
  const search=root.querySelector('[data-gv-join="gm"]');
  const initiative=game.genesysVtt?.initiative;
  if(!search||typeof initiative?.addSceneParticipant!=='function'||root.querySelector('[data-tome-encounter-npc]'))return;
  const button=document.createElement('button');
  button.type='button';
  button.dataset.tomeEncounterNpc='';
  button.textContent='Find NPC';
  button.addEventListener('click',()=>{
    const scene=canvas.scene;
    if(!scene||!rc14ArchiveAccess())return;
    const existing=new Set(initiative.sceneState(scene).entries.map(row=>row.actorRef));
    void tome()?.quickSearch?.open({query:'',restrictTypes:['Actor'],allow:row=>{
      const actor=foundry.utils.fromUuidSync(row.uuid);
      return !row.packId&&['npc','monster'].includes(actor?.type)&&!existing.has(row.uuid);
    },onSubmit:async row=>{
      if(!rc14ArchiveAccess()||canvas.scene!==scene)throw Error('The active scene or GM access changed.');
      const actor=foundry.utils.fromUuidSync(row.uuid);
      if(!actor||!['npc','monster'].includes(actor.type))throw Error('This NPC is no longer available.');
      await initiative.addSceneParticipant(actor,undefined,undefined,scene);
    }}).catch(fail);
  });
  search.after(button);
}

async function showPrivateProfile(root,actor){
  if(!rc14ArchiveAccess())return;
  const content=root?.querySelector('.window-content');
  if(!content||content.querySelector('[data-tome-gm-profile]'))return;
  const panel=document.createElement('section');
  panel.dataset.tomeGmProfile='';
  panel.setAttribute('aria-label','Tome · GM profile');
  const add=(tag,text)=>{
    const node=document.createElement(tag);
    node.textContent=text;panel.append(node);return node;
  };
  add('p','Loading protected GM profile…');
  content.prepend(panel);
  privateProfiles.set(panel,null);
  try{
    const {loadRc14GmProfile}=await import('./gap-rc14-workspace.mjs');
    const data=await loadRc14GmProfile(actor.token?.actorId??actor.id);
    if(!panel.isConnected||!rc14ArchiveAccess())return;
    if(!data){panel.remove();privateProfiles.delete(panel);return;}
    panel.replaceChildren();
    const {profile,image}=data;
    if(image){
      const url=URL.createObjectURL(image);
      privateProfiles.set(panel,url);
      const portrait=document.createElement('img');
      portrait.src=url;portrait.alt=profile.name;portrait.width=90;portrait.height=90;
      panel.append(portrait);
    }
    add('h3',profile.name+' · GM profile');
    add('p','GAP source values for GM reference. Genesys rolls use the values on the Actor below.');
    add('p',[profile.genesysRole,
      'Wound threshold '+profile.health.woundThreshold,
      ...(profile.health.strainThreshold!=null?['Strain threshold '+profile.health.strainThreshold]:[]),
      'Soak '+profile.soak,'Defense '+profile.defense.melee+' / '+profile.defense.ranged].join(' · '));
    const stats=Object.entries(profile.characteristics).map(([skill,value])=>skill.charAt(0).toUpperCase()+skill.slice(1)+' '+value);
    add('p',stats.join(' · '));
    if(profile.skills.length)add('p','Skills · '+profile.skills.map(skill=>skill.id+' '+skill.rank).join(', '));
    if(profile.attacks.length)add('p','Attacks · '+profile.attacks.map(attack=>attack.name+' (Damage '+attack.damage+', Critical '+attack.criticalRating+', '+attack.range+')').join(', '));
  }catch{
    if(panel.isConnected&&rc14ArchiveAccess())panel.textContent='The protected GM profile could not be loaded.';
  }
}

function ownershipRows(entry){
  return game.users.contents.filter(user=>!user.isGM).map(user=>{
    const level=ownershipLevels[ownershipLevel(entry.ownership,user.id)]||'None';
    const inTome=tome()?.usesTomeAccess?.(entry)?` · ${tome().canView(entry,user)?'Visible':'Hidden'} in Tome`:'';
    return `<li><strong>${esc(user.name)}</strong> · ${level}${inTome}</li>`;
  }).join('') || '<li>No player accounts</li>';
}

function whoCanSee(documents){
  if(!game.user.isGM || !documents.length)return;
  return dialog().prompt({classes:['at-twt-ownership-dialog'],position:{width:480},rejectClose:false,
    window:{title:'Who can see?'},content:documents.map(entry=>`<h4>${esc(entry.name)}</h4><ul>${ownershipRows(entry)}</ul>`).join(''),
    ok:{label:'Close'}});
}

async function runBulk(action,collection,ids){
  if(!game.user.isGM)return;
  const stamp=scope();
  const selected=()=>[...ids].map(id=>collection.get(id)).filter(doc=>doc&&!doc.pack&&!doc.parent);
  const documents=selected();
  if(!documents.length)return;
  const type=documents[0].documentName;
  const list=documents.map(doc=>`<li>${esc(doc.name)}</li>`).join('');
  const reviewed=()=>{
    const live=selected();
    if(live.length!==documents.length||live.some((item,i)=>item!==documents[i]))throw Error('The selection changed. Review it again.');
    return live;
  };
  if(action==='who')return whoCanSee(documents);
  if(action==='ownership')return tome()?.peopleWorkspace?.configureWorld(documents);
  if(action==='export') {
    const data={format:'adventurers-tome-directory-export',version:1,type,documents:documents.map(doc=>doc.toObject())};
    return foundry.utils.saveDataToFile(JSON.stringify(data,null,2),'application/json',`tome-${type.toLowerCase()}-selection.json`);
  }
  if(action==='move') {
    const folders=game.folders.contents.filter(folder=>folder.type===type&&!folder.pack);
    const path=folder=>[...folder.getParentFolders().reverse().map(parent=>parent.name),folder.name].join(' / ');
    const options=folders.sort((a,b)=>path(a).localeCompare(path(b))).map(folder=>`<option value="${esc(folder.id)}">${esc(path(folder))}</option>`).join('');
    const destination=await dialog().prompt({classes:['at-twt-ownership-dialog'],rejectClose:false,window:{title:`Move ${documents.length} entries`},
      content:`<label>Destination<select name="folder"><option value="">Directory root</option>${options}</select></label><ul>${list}</ul>`,
      ok:{label:'Move',callback:(_e,_b,d)=>d.element.querySelector('[name="folder"]').value}});
    if(typeof destination!=='string'||!game.user.isGM||scope()!==stamp)return;
    const folder=destination&&game.folders.get(destination);
    if(destination&&(!folder||folder.type!==type||folder.pack))throw Error('The folder is no longer available.');
    await collection.documentClass.updateDocuments(reviewed().map(doc=>({_id:doc.id,folder:destination||null})));
  } else if(action==='delete') {
    const yes=await dialog().confirm({classes:['at-twt-ownership-dialog'],rejectClose:false,window:{title:`Delete ${documents.length} entries permanently?`},content:`<ul>${list}</ul>`,yes:{label:'Delete selected'}});
    if(!yes||!game.user.isGM||scope()!==stamp)return;
    await collection.documentClass.deleteDocuments(reviewed().map(doc=>doc.id));
    ids.clear();
  }
}

function decorate(app,html){
  if(!game.user?.isGM)return;
  const root=html?.querySelector?html:html?.[0];
  const collection=app.collection;
  const list=root?.querySelector('.directory-list');
  if(!list||!collection||!types.includes(app.documentName)||game.packs.get(collection.collection)===collection)return;
  prunePrivateActorLabels();
  const names=app.documentName==='Actor'?rc14GmActorNames():{};
  if(app.documentName==='Actor'&&game.system.id==='genesys-vtt')enableGmActorSearch(app);
  const key=`${scope()}:${app.documentName}`;
  const state=views.get(key)||{ids:new Set(),selecting:false};views.set(key,state);
  for(const id of state.ids)if(!collection.get(id))state.ids.delete(id);
  let bar=root.querySelector('[data-tome-directory-tools]');
  if(!bar){bar=document.createElement('div');bar.dataset.tomeDirectoryTools='';list.before(bar);}
  function renderBar(){
    const selection=state.ids.size;
    bar.innerHTML=`<button type="button" data-tome-directory-action="toggle" aria-pressed="${state.selecting}">${state.selecting?'Close selection':'Select entries'}</button>${state.selecting?`
      <span role="status">${selection} selected</span><div class="at-directory-batch">
      ${[['who','Who can see?'],['ownership','Review access'],['move','Move'],['export','Export'],['delete','Delete']].map(([key,label])=>`<button type="button" data-tome-directory-action="${key}" ${selection?'':'disabled'}>${label}</button>`).join('')}
      </div>`:''}`;
    for(const input of list.querySelectorAll('[data-tome-directory-check]')){
      input.hidden=!state.selecting;input.checked=state.ids.has(input.dataset.tomeDirectoryCheck);
    }
  }
  for(const row of list.querySelectorAll('.directory-item[data-entry-id]')){
    const entry=collection.get(row.dataset.entryId);
    if(!entry||entry.pack)continue;
    if(app.documentName==='Actor'){
      const label=row.querySelector('.entry-name a, a.entry-name')??row.querySelector('.entry-name');
      paintPrivateActorLabel(label,entry,names);
      void paintPrivatePortrait(row.querySelector('img.thumbnail'),entry,names).catch(console.warn);
    }
    if(!row.querySelector('[data-tome-directory-check]')){
      const box=document.createElement('input');box.type='checkbox';box.dataset.tomeDirectoryCheck=entry.id;
      box.setAttribute('aria-label',`Select ${entry.name}`);row.prepend(box);
    }
    let badge=row.querySelector('[data-tome-directory-who]');
    if(!badge){badge=document.createElement('button');badge.type='button';badge.dataset.tomeDirectoryWho=entry.id;row.append(badge);}
    const players=game.users.contents.filter(user=>!user.isGM);
    const permission=entry.documentName==='Scene'?'LIMITED':'OBSERVER';
    const count=players.filter(user=>(entry.documentName==='Scene'&&entry.active||entry.testUserPermission(user,permission))&&(!tome()?.usesTomeAccess?.(entry)||tome().canView(entry,user))).length;
    badge.title=`Who can see ${entry.name}?`;
    badge.setAttribute('aria-label',`${badge.title} ${count} of ${players.length} players`);
    badge.innerHTML=`<i class="fa-solid fa-eye" aria-hidden="true"></i> ${count}`;
  }
  renderBar();
  bar.onclick=event=>{
    const button=event.target.closest('[data-tome-directory-action]');
    if(!button)return;
    const action=button.dataset.tomeDirectoryAction;
    if(action==='toggle'){
      state.selecting=!state.selecting;
      if(!state.selecting)state.ids.clear();
      renderBar();bar.querySelector('[data-tome-directory-action="toggle"]').focus();
    }else void runBulk(action,collection,new Set(state.ids)).then(()=>{
      for(const id of state.ids)if(!collection.get(id))state.ids.delete(id);
      renderBar();
    }).catch(fail);
  };
  if(mounted.has(list))return;
  mounted.add(list);
  list.addEventListener('click',event=>{
    const badge=event.target.closest('[data-tome-directory-who]');
    const check=event.target.closest('[data-tome-directory-check]');
    if(!badge&&!check)return;
    event.stopPropagation();
    if(badge){const entry=collection.get(badge.dataset.tomeDirectoryWho);if(entry)void whoCanSee([entry]).catch(fail);}
  });
  list.addEventListener('change',event=>{
    const box=event.target.closest('[data-tome-directory-check]');
    if(!box||!state.selecting||!game.user.isGM)return;
    if(box.checked)state.ids.add(box.dataset.tomeDirectoryCheck);else state.ids.delete(box.dataset.tomeDirectoryCheck);
    renderBar();
  });
}

Hooks.on('renderDocumentDirectory',decorate);
Hooks.on('adventurersTomeRc14Portrait',(image,actor)=>{
  void paintPrivatePortrait(image,actor,rc14GmActorNames()).catch(console.warn);
});
Hooks.on('canvasReady',()=>refreshPrivateTokenLabels());
Hooks.on('drawToken',paintPrivateTokenLabel);
Hooks.on('refreshToken',paintPrivateTokenLabel);
Hooks.on('drawToken',paintPrivateTokenArtwork);
Hooks.on('refreshToken',paintPrivateTokenArtwork);
Hooks.on('destroyToken',clearPrivateTokenArtwork);
Hooks.on('renderApplicationV2',(app,html)=>{
  if(!game.user?.isGM||game.system.id!=='genesys-vtt')return;
  const root=app.element??html;
  const names=rc14GmActorNames();
  if(root?.id==='genesys-encounter-tracker'){
    paintGmEncounter(root,names);
    return;
  }
  const actor=app.document??app.actor;
  if(actor?.documentName!=='Actor')return;
  paintPrivateActorLabel(root?.querySelector('.window-title'),actor,names);
  paintPrivateActorLabel(root?.querySelector('[data-npc42] .banner42 .name42'),actor,names);
  const id=actorKey(actor);
  if(names[id]&&root){
    void paintPrivatePortrait(root.querySelector('[data-npc42] .banner42 > img, img.genesys-portrait'),actor,names).catch(console.warn);
    const header=root.querySelector('.window-header');
    if(header&&!header.querySelector('[data-rc14-sheet-artwork]')){
      const button=document.createElement('button');
      button.type='button';
      button.className='header-control icon fa-solid fa-image';
      button.dataset.rc14SheetArtwork='';
      button.title='Full artwork';
      button.setAttribute('aria-label','Full artwork');
      button.onclick=()=>{
        if(!rc14ArchiveAccess())return;
        void import('./gap-rc14-workspace.mjs').then(async ({openRc14FullArtwork})=>{
          if(!rc14ArchiveAccess())return;
          if(!await openRc14FullArtwork(id,rc14GmActorNames()[id]??actor.name))throw Error('No original portrait is available in this GAP archive.');
        }).catch(fail);
      };
      header.querySelector('.window-title')?.after(button);
    }
  }
  if(actor.getFlag(ID,'gapProtectedNpc')&&names[actor.token?.actorId??actor.id])void showPrivateProfile(root,actor);
});
for(const hook of ['adventurersTomeVaultLockChanged','adventurersTomeRc14GmActorNamesChanged','updateUser','closeGame']){
  Hooks.on(hook,refreshPrivateActorLabels);
}
for(const hook of ['adventurersTomeVaultLockChanged','adventurersTomeRc14GmActorNamesChanged']){
  Hooks.on(hook,()=>{
    if(game.user?.isGM&&game.system.id==='genesys-vtt'&&ui.actors?.rendered)void ui.actors.render({force:true});
  });
}
Hooks.on('closeApplicationV2',prunePrivateActorLabels);
Hooks.on('canvasTearDown',()=>{
  for(const token of privateTokenArt.keys())clearPrivateTokenArtwork(token);
});
Hooks.on('closeGame',clearPrivateArtwork);
Hooks.on('adventurersTomeRc14ArtworkChanged',()=>{
  const portraits=[...privatePortraits];
  clearPrivateArtwork();
  if(rc14ArchiveAccess()){
    refreshPrivateActorLabels();
    const names=rc14GmActorNames();
    for(const [image,{actor}] of portraits){
      if(image.isConnected)void paintPrivatePortrait(image,actor,names).catch(console.warn);
    }
    if(ui.actors?.rendered)void ui.actors.render({force:true});
  }
});
