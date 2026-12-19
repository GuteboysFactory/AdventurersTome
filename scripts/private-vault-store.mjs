// User-private notes. No document flags, campaign writes, sockets or world scans.
export function createPrivateVaultStore({owner,allowed,read,write,canonical,aliases=()=>[],now=()=>Date.now(),id=()=>crypto.randomUUID(),changed=()=>{}}){
 let memo=null,tail=Promise.resolve();const stats={parses:0,reads:0,saves:0};
 const clone=x=>structuredClone(x),key=d=>`${d.documentName.toLowerCase()}:${d.id}`;
 function check(stamp=owner()){if(!allowed()||owner()!==stamp)throw Error('Private Vault owner or permission changed.');}
 function parse(raw,label){let value;try{value=JSON.parse(raw||'{}');}catch{throw Error(`${label} is unreadable. Existing data has been preserved.`);}if(!value||typeof value!=='object'||Array.isArray(value))throw Error(`${label} has an unsupported format.`);return value;}
 function data(){check();stats.reads++;const stamp=owner(),v=read('gmContextualPrivateVaultV2')||'{}',l=read('gmPrivateVault')||'{}';if(!memo||memo.owner!==stamp||memo.v!==v||memo.l!==l){const vault=parse(v,'Private Vault'),legacy=parse(l,'GM Notebook');if(vault.records!=null&&(!vault.records||typeof vault.records!=='object'||Array.isArray(vault.records)))throw Error('Private Vault records have an unsupported format.');memo={owner:stamp,v,l,vault:{...vault,records:{...(vault.records||{})}},legacy,targets:new Map()};stats.parses++;}return memo;}
 function documents(input){check();const target=canonical(input);if(!target?.uuid||target.pack)throw Error('This Private Vault source is no longer available.');const linked=aliases(target).filter(d=>d?.uuid&&!d.pack);return {target,docs:[...new Map([target,...linked].map(d=>[d.uuid,d])).values()]};}
 const legacyId=n=>{const s=JSON.stringify([n.title,n.body??n.text,n.createdAt]);let h=2166136261;for(const c of s)h=Math.imul(h^c.charCodeAt(0),16777619);return `legacy-${(h>>>0).toString(16)}-${s.length}`;};
 function note(n,writing=false){if(!n||typeof n!=='object')throw Error('Invalid private note.');return {...clone(n),id:String(n.id||(writing?id():legacyId(n))),title:String(n.title||'GM Note'),body:String(n.body??n.text??''),type:String(n.type||'reminder'),status:n.status==='resolved'?'resolved':'open',pinned:n.pinned===true,createdAt:Number(n.createdAt)||(writing?now():0),updatedAt:Number(n.updatedAt)||(writing?now():0)};}
 function readRecord(input,state,{target,docs}){const raw=input?.document||input,source=raw?.documentName==='JournalEntry'&&docs.some(d=>d.uuid===raw.uuid)?raw:target;const cacheKey=target.uuid+'|'+docs.map(d=>d.uuid).join('|')+'|'+source.uuid;if(state.targets.has(cacheKey))return clone(state.targets.get(cacheKey));
  const primary=state.vault.records[target.uuid],sources=primary?.notesAuthority===target.uuid?[primary]:docs.flatMap(d=>{const v=state.vault.records[d.uuid];return v?[v]:(state.legacy[key(d)]?[state.legacy[key(d)]]:[]);});
  const byId=new Map();for(const source of sources)for(const raw of source.notes||[]){const n=note(raw),k=String(raw.id||JSON.stringify([raw.title,raw.body??raw.text,raw.createdAt]));const prior=byId.get(k);if(!prior||n.updatedAt>prior.updatedAt)byId.set(k,n);}
  const notes=[...byId.values()],base=state.vault.records[source.uuid]||state.legacy[key(source)]||{},revision=JSON.stringify(notes);
  const value={...clone(base),uuid:target.uuid,documentName:target.documentName,documentId:target.id,nameSnapshot:target.name,notes,facts:clone(base.facts||[]),relations:clone(base.relations||[]),revision};state.targets.set(cacheKey,value);return clone(value);
 }
 function record(input){
  if(!allowed()||!canonical(input)?.uuid)return null;
  return readRecord(input,data(),documents(input));
 }
 function notesForDocuments(inputs){
  if(!allowed())return [];
  const stamp=owner(),state=data(),rows=[];
  for(const document of inputs){
   if(!canonical(document)?.uuid)continue;
   const source=documents(document),primary=state.vault.records[source.target.uuid];
   const notes=primary?.notesAuthority===source.target.uuid?primary.notes:null;
   const hasNotes=notes?notes.length:source.docs.some(doc=>
     (state.vault.records[doc.uuid]??state.legacy[key(doc)])?.notes?.length);
   if(!hasNotes)continue;
   const record=readRecord(document,state,source);
   if(record.notes.length)rows.push({document,notes:record.notes});
  }
  check(stamp);
  return rows;
 }
 function saveNotes(input,notes,{expectedRevision}={}){const stamp=owner();check(stamp);const targetUuid=documents(input).target.uuid;const captured=typeof notes==='function'?notes:clone(notes);
  const work=async()=>{check(stamp);const {target,docs}=documents(input);if(target.uuid!==targetUuid)throw Error('The linked identity changed. Reopen Private Vault.');const state=data(),current=record(input);if(expectedRevision!==undefined&&current.revision!==expectedRevision)throw Error('These notes changed elsewhere. Reopen Private Vault before saving.');
   const normalized=(typeof captured==='function'?captured(clone(current.notes)):captured).map(n=>note(n,true)),vault={...state.vault,records:{...state.vault.records}},legacy={...state.legacy};
   for(const d of docs){const old=vault.records[d.uuid]||{},oldLegacy=legacy[key(d)]||{};vault.records[d.uuid]={...old,uuid:d.uuid,documentName:d.documentName,documentId:d.id,nameSnapshot:d.name,notes:normalized,notesAuthority:target.uuid,updatedAt:now(),createdAt:old.createdAt||now(),facts:old.facts||oldLegacy.facts||[],relations:old.relations||oldLegacy.relations||[]};legacy[key(d)]={...oldLegacy,notes:normalized,facts:oldLegacy.facts||old.facts||[],relations:oldLegacy.relations||old.relations||[]};}
   check(stamp);await write('gmContextualPrivateVaultV2',JSON.stringify(vault));check(stamp);memo=null;let legacySynced=true;
   try{await write('gmPrivateVault',JSON.stringify(legacy));check(stamp);}catch(error){check(stamp);legacySynced=false;}
   memo=null;stats.saves++;try{changed({uuid:target.uuid});}catch{}return {...record(target),legacySynced};
  };const result=tail.then(work,work);tail=result.catch(()=>{});return result;
 }
 function saveNotesBatch(updates) {
  const stamp=owner();check(stamp);
  const queued=updates.map(({source,update})=>({source,update,uuid:documents(source).target.uuid}));
  const work=async()=>{
   check(stamp);
   const state=data(),vault={...state.vault,records:{...state.vault.records}},legacy={...state.legacy};
   let vaultChanged=false,legacyChanged=false;
   const targets=new Set();
   for(const {source,update,uuid} of queued){
    check(stamp);
    const {target,docs}=documents(source);
    if(target.uuid!==uuid||targets.has(uuid))throw Error('The linked identity changed. Reopen Private Vault.');
    targets.add(uuid);
    const current=record(target),normalized=update(clone(current.notes)).map(n=>note(n,true));
    const notesJson=JSON.stringify(normalized),previousJson=current.revision;
    if(notesJson===previousJson&&!normalized.length)continue;
    for(const d of docs){
     const old=vault.records[d.uuid]||{},oldLegacy=legacy[key(d)]||{};
     if(notesJson!==previousJson){
      vault.records[d.uuid]={...old,uuid:d.uuid,documentName:d.documentName,documentId:d.id,
       nameSnapshot:d.name,notes:normalized,notesAuthority:uuid,updatedAt:now(),createdAt:old.createdAt||now(),
       facts:old.facts||oldLegacy.facts||[],relations:old.relations||oldLegacy.relations||[]};
      vaultChanged=true;
     }
     if(notesJson!==JSON.stringify(oldLegacy.notes||[])){
      legacy[key(d)]={...oldLegacy,notes:normalized,facts:oldLegacy.facts||old.facts||[],relations:oldLegacy.relations||old.relations||[]};
      legacyChanged=true;
     }
    }
   }
   check(stamp);
   if(vaultChanged){await write('gmContextualPrivateVaultV2',JSON.stringify(vault));check(stamp);memo=null;}
   let legacySynced=true;
   if(legacyChanged){
    try{await write('gmPrivateVault',JSON.stringify(legacy));check(stamp);}
    catch{check(stamp);legacySynced=false;}
   }
   if(vaultChanged||legacyChanged){
    memo=null;stats.saves++;
    try{changed({batch:true});}catch{}
   }
   return {legacySynced};
  };
  const result=tail.then(work,work);tail=result.catch(()=>{});return result;
 }
 return Object.freeze({record,notesForDocuments,saveNotesBatch,notes:input=>record(input)?.notes||[],saveNotes,addNote:(input,n)=>{const captured=clone(n);return saveNotes(input,current=>[captured,...current]);},canonical:input=>allowed()?canonical(input):null,invalidate:()=>{memo=null;},stats:()=>({...stats}),owner,allowed});
}
