import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
function fixture(){
 const writes=[],counts={clones:0},journals=[],actors=[],game={world:{id:'w'},user:{id:'gm',isGM:true},journal:{contents:journals},actors:{get:id=>actors.find(a=>a.id===id)}};
 const ctx=vm.createContext({game,console,performance,Promise,Map,Set,WeakMap,queueMicrotask,setTimeout,Hooks:{on(){},once(){}},foundry:{utils:{deepClone:v=>{counts.clones++;return structuredClone(v)}}},ATTestAI:{assertEnabled(){},flags:d=>({getFlag:(ns,k)=>d?.flags?.[ns]?.[k]})}});
 vm.runInContext(fs.readFileSync(new URL('../scripts/actor-known-information-sync.js',import.meta.url),'utf8'),ctx);vm.runInContext('atKiCleanHtml=value=>String(value||"");atKiPlain=value=>String(value||"");',ctx);
 const add=(id,body='Current')=>{const actor={id,uuid:'Actor.'+id,documentName:'Actor'},profile={category:'npc',actorId:id,body,facts:[{text:'User fact'}],custom:{keep:true}},journal={id:'j'+id,documentName:'JournalEntry',flags:{'adventurers-tome':{type:'world',worldProfile:profile}},pages:{contents:[]},async update(patch){writes.push(patch);if(this.fail)throw Error('write failed');Object.assign(this.flags['adventurers-tome'],Object.fromEntries(Object.entries(patch).map(([k,v])=>[k.split('.').at(-1),v])));}};actors.push(actor);journals.push(journal);return {actor,journal,profile};};
 return {ctx,game,writes,counts,add(...args){
   const row = add(...args);
   row.journal.getFlag = (namespace, key) => row.journal.flags[namespace]?.[key];
   return row;
 }};
}
test('Known Information reads do not clone; equal content causes no writes',async()=>{const w=fixture(),d=w.add('a');assert.equal(w.ctx.atKiProfile(d.journal),d.profile);await w.ctx.atKiMirrorJournal(d.actor,'Current');assert.equal(w.counts.clones,0);assert.equal(w.writes.length,0);});
test('Known Information updates copy once and retain custom fields; rejected writes do not mutate source data',async()=>{const w=fixture(),d=w.add('a');d.journal.fail=true;await assert.rejects(w.ctx.atKiMirrorJournal(d.actor,'Changed'),/write failed/);assert.equal(d.profile.body,'Current');assert.equal(w.counts.clones,1);d.journal.fail=false;await w.ctx.atKiMirrorJournal(d.actor,'Changed');assert.equal(w.writes.at(-1)['flags.adventurers-tome.worldProfile'].custom.keep,true);assert.equal(d.profile.body,'Current');});
test('Startup seeding runs at most one journal job at a time in original order',async()=>{const w=fixture();for(let n=0;n<20;n++)w.add('a'+n);let active=0,max=0;const order=[];w.ctx.atKiEnsureSeed=async actor=>{active++;max=Math.max(active,max);order.push(actor.id);await new Promise(r=>setTimeout(r,1));active--;};w.ctx.AdventurersTomeBackground={checkpoint:async()=>{await new Promise(r=>setTimeout(r,0));}};await w.ctx.atKiSeedWorld();assert.equal(max,1);assert.deepEqual(order,Array.from({length:20},(_,n)=>'a'+n));});
test('A GM or world change stops the remaining seed jobs',async()=>{const w=fixture();for(let n=0;n<5;n++)w.add('a'+n);let calls=0;w.ctx.atKiEnsureSeed=async()=>{calls++;w.game.world.id='other';};await w.ctx.atKiSeedWorld();assert.equal(calls,1);w.game.user.isGM=false;await w.ctx.atKiSeedWorld();assert.equal(calls,1);});
test('GAP source journals never seed or mirror raw Known Information', async () => {
  const w = fixture();
  const {actor, journal} = w.add('gap');
  journal.flags['adventurers-tome'].gapReference = {packageId:'qa'};
  w.ctx.atKiEnsureSeed = () => assert.fail('GAP journal was queued for copying');
  await w.ctx.atKiSeedWorld();
  await w.ctx.atKiMirrorJournal(actor,'Different');
  assert.equal(w.writes.length,0);
});
