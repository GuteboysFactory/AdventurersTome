import {collectPeople,matchesEntryType,defaultNpcTypes,ownershipLevels,ownershipLevel,planOwnership,applyOwnership,hideChanges} from './people-ownership.mjs';
const ID='adventurers-tome',api=()=>game.modules.get(ID)?.api;
const esc=v=>foundry.utils.escapeHTML(String(v??''));
let current=null,busy=false,receipt=null;
const users=()=>game.users.contents;
const entries=()=>game.user?.isGM?collectPeople({actors:game.actors.contents,journals:game.journal.contents,items:game.items.contents,users:users(),npcTypes:String(game.settings.get(ID,'peopleNpcActorTypes')).split(',').map(t=>t.trim()).filter(Boolean)}):[];
const safe=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(error=>ui.notifications.error(error.message));
const resolve=uuid=>fromUuidSync(uuid);
const labels={hidden:'Hidden from players',shared:'Shared with all players',custom:'Custom access'};
function sources(documents){const counts=new Map();for(const d of documents){const label=d.documentName==='JournalEntry'?'Journal':d.documentName;counts.set(label,(counts.get(label)||0)+1);}return [...counts].map(([label,n])=>n===1?label:`${n} ${label}s`).join(' + ');}
async function open(){if(!game.user?.isGM)throw Error('Only a GM can manage entries.');const app=api().app();app._pushNavigationState?.();app.activeTab='campaignToolsPeople';await app.render({force:true,parts:['main']});}
async function configure(rows,{worldSelection=false}={}){
 const fields=[{id:'default',name:'All Players'},...users().filter(u=>!u.isGM).map(u=>({id:u.id,name:u.name}))];
 return foundry.applications.api.DialogV2.prompt({classes:worldSelection?['at-twt-ownership-dialog']:[],window:{title:`Configure ownership · ${rows.length} entries`,resizable:true},position:{width:580},content:`<p>Changes are saved to the selected Foundry documents. GM access is preserved.</p>${fields.map(u=>`<label>${esc(u.name)}<small>Current: ${esc([...new Set(rows.flatMap(r=>r.documents.map(d=>u.id!=='default'&&!(Number.isInteger(d.ownership?.[u.id])&&d.ownership[u.id]>=0)?'Default ('+ownershipLevels[ownershipLevel(d.ownership,u.id)]+')':ownershipLevels[ownershipLevel(d.ownership,u.id)])))].join(' / '))}</small><select name="${esc(u.id)}"><option value="keep">Keep existing</option>${u.id==='default'?'':'<option value="-1">Default</option>'}${ownershipLevels.map((name,n)=>`<option value="${n}">${name}</option>`).join('')}</select></label>`).join('')}`,ok:{label:'Review changes',callback:(_e,_b,d)=>Object.fromEntries([...d.element.querySelectorAll('select')].map(s=>[s.name,s.value==='keep'?'keep':Number(s.value)]))},rejectClose:false});
}
async function change(rows,changes,{worldSelection=false}={}){
 if(busy||!changes)return;const plan=planOwnership(rows,changes,users());if(!plan.length)return ui.notifications.info('No ownership changes are needed.');
 const scope=worldSelection?'Tome visibility and discovery still apply. GM overrides are preserved.':'Linked Contact journals are included. Explicit Contact permissions will be kept during synchronization. GM overrides are preserved.';
 const owner=game.user.id,world=game.world.id;
 const confirmed=await foundry.applications.api.DialogV2.confirm({classes:worldSelection?['at-twt-ownership-dialog']:[],window:{title:'Review ownership changes'},content:`<p>Update ${rows.length} entries across ${plan.length} Foundry documents?</p><ul>${Object.entries(changes).filter(([,v])=>v!=='keep').map(([id,v])=>`<li>${esc(id==='default'?'All Players':users().find(u=>u.id===id)?.name)} → ${v===-1?'Default':ownershipLevels[v]}</li>`).join('')}</ul><p>${scope}</p><details ${worldSelection?'open':''}><summary>Affected documents</summary><ul>${plan.map(p=>`<li>${esc(p.name)} · ${esc(p.uuid)}</li>`).join('')}</ul></details>`,rejectClose:false});
 if(!confirmed||busy||!game.user.isGM||game.user.id!==owner||game.world.id!==world)return;busy=true;current?.refresh();
 try{const completed=await applyOwnership(plan,{resolve,users,user:()=>game.user});receipt={owner:game.user.id,world:game.world.id,plan:completed};ui.notifications.info('Foundry ownership updated.');current?.selected.clear();}
 catch(error){if(error.completed?.length)receipt={owner:game.user.id,world:game.world.id,plan:error.completed};ui.notifications.error(error.message);}
 finally{busy=false;current?.refresh();}
}
function mount(app,element){
 const root=(element instanceof HTMLElement?element:element?.[0])?.querySelector('[data-at-people-workspace]');if(!root||!game.user?.isGM)return;
 const previous=current?.owner===game.user.id&&current?.world===game.world.id?current:null;
 if(previous?.root===root){previous.refresh();return;}
 const state={root,app,selected:new Set(previous?.selected||[]),query:previous?.query||'',kind:previous?.kind||'all',subtype:previous?.subtype||'all',folder:previous?.folder||'all',limit:previous?.limit||100,owner:game.user.id,world:game.world.id};current=state;
 root.innerHTML='<div class="at-people-tools"><label>Find entries<input type="search" data-find placeholder="Name or folder…"></label><label>Type<select data-kind><option value="all">All types</option><option value="NPC">NPC</option><option value="Contact">Contact</option><option value="Item">Item</option></select></label><label>Subtype<select data-subtype><option value="all">All subtypes</option></select></label><label>Folder<select data-folder></select></label><button type="button" data-refresh>Refresh</button><button type="button" data-adversary-library hidden>Adversary Library</button></div><div class="at-people-bulk"><strong data-count role="status"></strong><button type="button" data-hide>Hide from all players</button><button type="button" data-share>Share with all players</button><button type="button" data-configure>Configure ownership…</button><button type="button" data-undo>Undo last change</button></div><p data-notice></p><div data-groups></div><button type="button" data-more>Show more entries</button>';
 const adversaryLibrary=root.querySelector("[data-adversary-library]");
 adversaryLibrary.onclick=()=>api()?.genesysAdversaries?.openLibrary().catch(error=>ui.notifications.warn(error.message));
 const subtype=root.querySelector('[data-subtype]');
 const folder=root.querySelector('[data-folder]');folder.innerHTML='<option value="all">All folders</option>'+[...new Set(entries().map(p=>p.folder))].sort().map(f=>`<option>${esc(f)}</option>`).join('');
 root.querySelector('[data-find]').value=state.query;root.querySelector('[data-kind]').value=state.kind;folder.value=state.folder;if(!folder.value){state.folder='all';folder.value='all';}
 state.refresh=()=>{
  if(!root.isConnected||!game.user?.isGM||game.user.id!==state.owner){root.replaceChildren();return;}
  adversaryLibrary.hidden=api()?.genesysAdversaries?.canOpen()!==true;
  const rows=entries(),liveIds=new Set(rows.map(p=>p.id));for(const id of state.selected)if(!liveIds.has(id))state.selected.delete(id);
  const subtypes=[...new Set(rows.filter(p=>matchesEntryType(p,state.kind)).flatMap(p=>p.subtypes))].sort();subtype.innerHTML='<option value="all">All subtypes</option>'+subtypes.map(t=>`<option value="${esc(t)}">${esc(t.replace(':',' · '))}</option>`).join('');if(state.subtype!=='all'&&!subtypes.includes(state.subtype))state.subtype='all';subtype.value=state.subtype;
  state.rows=rows;const matches=rows.filter(p=>matchesEntryType(p,state.kind)&&(state.subtype==='all'||p.subtypes.includes(state.subtype))&&(state.folder==='all'||p.folder===state.folder)&&`${p.name} ${p.folder}`.toLocaleLowerCase().includes(state.query));
  const shown=matches.slice(0,state.limit);state.matches=matches;root.querySelector('[data-count]').textContent=`${state.selected.size} selected · ${matches.length} matching entries`;
  root.querySelector('[data-notice]').textContent='These are Foundry document permissions. Assigned player characters are excluded. Contacts and Items stored inside a character share that character’s permissions.';
  root.querySelector('[data-groups]').innerHTML=Object.entries(labels).map(([group,label])=>{const members=matches.filter(p=>p.group===group),visible=shown.filter(p=>p.group===group);return `<details ${members.length?'open':''} class="at-people-group"><summary>${label} · ${members.length}</summary><label><input type="checkbox" data-group="${group}" ${members.length&&members.every(p=>state.selected.has(p.id))?'checked':''} ${busy||!members.length?'disabled':''}> Select all ${members.length} matching entries in this group</label><table><thead><tr><th>Select</th><th>Name / source</th><th>Type</th><th>Folder</th><th>Access</th></tr></thead><tbody>${visible.map(p=>`<tr><td><input type="checkbox" data-person="${esc(p.id)}" aria-label="Select ${esc(p.name)}" ${state.selected.has(p.id)?'checked':''} ${busy?'disabled':''}></td><td><button type="button" data-open="${esc(p.documents[0].uuid)}">${esc(p.name)}</button><small>${esc(sources(p.documents))}</small></td><td>${p.kind}</td><td>${esc(p.folder)}</td><td><button type="button" data-one="${esc(p.id)}">${p.group==='hidden'?'None':p.group==='shared'?'All players: '+ownershipLevels[ownershipLevel(p.documents[0].ownership,'default')]:'Custom access…'}</button></td></tr>`).join('')}</tbody></table></details>`;}).join('');
  root.querySelector('[data-more]').hidden=shown.length>=matches.length;root.querySelector('[data-undo]').disabled=busy||!receipt||receipt.owner!==game.user.id||receipt.world!==game.world.id;
  for(const button of root.querySelectorAll('[data-hide],[data-share],[data-configure]'))button.disabled=busy||!state.selected.size;
 };
 const chosen=()=>state.rows.filter(p=>state.selected.has(p.id));
 root.querySelector('[data-find]').oninput=e=>{state.query=e.target.value.toLocaleLowerCase();state.limit=100;state.refresh();};
 root.querySelector('[data-kind]').onchange=e=>{state.kind=e.target.value;state.subtype='all';state.selected.clear();state.limit=100;state.refresh();};subtype.onchange=e=>{state.subtype=e.target.value;state.selected.clear();state.limit=100;state.refresh();};folder.onchange=e=>{state.folder=e.target.value;state.refresh();};root.querySelector('[data-refresh]').onclick=state.refresh;
 root.querySelector('[data-more]').onclick=()=>{state.limit+=100;state.refresh();};root.querySelector('[data-hide]').onclick=safe(()=>change(chosen(),hideChanges(users())));
 root.querySelector('[data-share]').onclick=safe(()=>change(chosen(),{...hideChanges(users()),default:2}));
 root.querySelector('[data-configure]').onclick=safe(async()=>{const rows=chosen();await change(rows,await configure(rows));});
 root.querySelector('[data-undo]').onclick=async()=>{if(busy||!receipt||receipt.owner!==game.user.id||receipt.world!==game.world.id)return;busy=true;state.refresh();try{await applyOwnership(receipt.plan,{resolve,users,user:()=>game.user,undo:true});receipt=null;ui.notifications.info('Previous Foundry ownership restored.');}catch(e){if(e.completed?.length){const restored=new Set(e.completed.map(p=>p.uuid));receipt.plan=receipt.plan.filter(p=>!restored.has(p.uuid));}ui.notifications.error(e.message);}finally{busy=false;state.refresh();}};
 root.onchange=e=>{if(e.target.dataset.person){e.target.checked?state.selected.add(e.target.dataset.person):state.selected.delete(e.target.dataset.person);state.refresh();}if(e.target.dataset.group){for(const row of state.matches.filter(p=>p.group===e.target.dataset.group))e.target.checked?state.selected.add(row.id):state.selected.delete(row.id);state.refresh();}};
 root.addEventListener('click',async e=>{try{const b=e.target.closest('[data-one],[data-open]');if(!b||busy)return;if(b.dataset.open)await resolve(b.dataset.open)?.sheet?.render(true);else{const row=entries().find(p=>p.id===b.dataset.one);if(row)await change([row],await configure([row]));}}catch(error){ui.notifications.error(error.message);}});state.refresh();
}
Hooks.once('init',()=>game.settings.register(ID,'peopleNpcActorTypes',{name:'NPCs, Contacts & Items: NPC Actor types',hint:'Comma-separated Actor type IDs for this game system. Assigned player characters are always excluded.',scope:'world',config:true,type:String,default:defaultNpcTypes.join(',')}));
Hooks.once('ready',()=>{api().peopleWorkspace=Object.freeze({open,rows:entries,configure:async doc=>{if(!game.user?.isGM)throw Error('Only a GM can configure ownership.');const row=entries().find(p=>p.documents.some(d=>d.uuid===doc.uuid));if(row)await change([row],await configure([row]));},
 configureWorld:async documents=>{
  if(!game.user?.isGM)throw Error('Only a GM can configure ownership.');
  if(!documents.length)return;
  const rows=documents.map(document=>({documents:[document]}));
  const options={worldSelection:true};
  await change(rows,await configure(rows,options),options);
 }
});});
Hooks.on('renderApplicationV2',mount);
let refreshTimer;for(const hook of ['updateActor','createActor','deleteActor','createItem','updateItem','deleteItem','updateJournalEntry','createJournalEntry','deleteJournalEntry','updateUser','deleteUser','createUser','updateFolder'])Hooks.on(hook,()=>{clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>{if(current?.root.isConnected)current.refresh();},100);});
