import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {createInboxKey,createSenderKey,sealInbox,signInbox,openInbox,verifySender} from '../../scripts/private-vault-inbox-codec.mjs';

const script=readFileSync(new URL('../../scripts/private-vault-inbox.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'');
const payload={version:1,worldId:'world',senderId:'sender',recipientId:'gm',sourceUuid:'JournalEntry.original',sourceTitle:'Session 14',
 notes:[{id:'one',title:'Private note',body:'Test text',type:'prep'}]};

async function fixture() {
 const [key,sender]=await Promise.all([createInboxKey(),createSenderKey()]);
 const packet=signInbox({...await sealInbox(payload,key),receipt:'a'.repeat(64)},sender);
 const docs=[],saved=new Map(),callbacks=new Map();
 const journal=(id,name,flags={})=>{
  const doc={id,uuid:'JournalEntry.'+id,name,documentName:'JournalEntry',getFlag:(_id,k)=>flags[k],setFlag:async(_id,k,value)=>{flags[k]=value;}};
  docs.push(doc);
  return doc;
 };
 let unlocked=false;
 const api={securePrivateVault:{unlocked:()=>unlocked,get:()=>JSON.stringify({keys:{[key.id]:key}})},
  privateVault:{canonical:doc=>doc,saveNotes:async(doc,update)=>saved.set(doc.uuid,update(saved.get(doc.uuid)||[]))}};
 const game={world:{id:'world'},user:{id:'gm',isGM:true},modules:new Map([['adventurers-tome',{api}]]),
  users:new Map([['sender',{getFlag:()=>({[sender.id]:sender.publicKey})}]]),
  journal:{contents:docs,get:id=>docs.find(doc=>doc.id===id)}};
 const flags={type:'private-vault-inbox',vaultInboxV1:packet};
 const record=journal('inbox','Inbox',flags);
 const context=vm.createContext({game,openInbox,verifySender,Hooks:{once:(name,fn)=>callbacks.set(name,fn),on(){},callAll(){}}});
 vm.runInContext(script,context);
 callbacks.get('ready')();
 unlocked=true;
 return {inbox:api.gmInbox,record,journal,flags,saved};
}

test('renamed original journal accepts the signed notes even when Foundry reorders packet fields',async()=>{
 const t=await fixture(),original=t.journal('original','Renamed session',{type:'session'});
 const review=await t.inbox.review(t.record);
 assert.equal(review.source,original);
 t.flags.vaultInboxV1=Object.fromEntries(Object.entries(t.flags.vaultInboxV1).reverse());
 await t.inbox.decide(t.record.id,true,{expectedPacket:review.expectedPacket});
 assert.equal(t.saved.get(original.uuid)[0].body,'Test text');
 assert.equal(t.inbox.pending().length,0);
});

test('a missing source keeps the record pending until the GM selects a valid session or quest',async()=>{
 const t=await fixture(),replacement=t.journal('replacement','Session 14',{type:'session'}),other=t.journal('other','Other');
 const review=await t.inbox.review(t.record);
 assert.equal(review.source,null);
 assert.deepEqual(Array.from(review.choices,row=>row.uuid),[replacement.uuid]);
 for(const sourceUuid of [undefined,other.uuid,t.record.uuid]){
  await assert.rejects(t.inbox.decide(t.record.id,true,{expectedPacket:review.expectedPacket,sourceUuid}),/could not be found|no longer available/);
  assert.equal(t.saved.size,0);
  assert.equal(t.inbox.pending().length,1);
 }
 await t.inbox.decide(t.record.id,true,{expectedPacket:review.expectedPacket,sourceUuid:replacement.uuid});
 assert.equal(t.saved.get(replacement.uuid)[0].body,'Test text');
 assert.equal(t.inbox.pending().length,0);
});

test('an exact handoff link can recover a source, while modified packets are rejected before writes',async()=>{
 const t=await fixture(),linked=t.journal('linked','Recovered session',{type:'session',privateHandoffV1:{storageUuid:t.record.uuid}});
 const review=await t.inbox.review(t.record);
 assert.equal(review.source,linked);
 t.flags.vaultInboxV1={...t.flags.vaultInboxV1,data:'Changed'};
 await assert.rejects(t.inbox.decide(t.record.id,true,{expectedPacket:review.expectedPacket}),/changed/);
 assert.equal(t.inbox.pending().length,1);
 assert.equal(t.saved.size,0);
});
