import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import Handlebars from './helpers/vendor/handlebars-4.7.10.cjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const block = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const projection = read('scripts/semantic-contact-projection.js');

test('Realm Guard relinks one contact by source ID and keeps each character’s details and same-name NPCs separate', () => {
  const gm = {isGM:true};
  const source = id => ({uuid:'Actor.' + id, documentName:'Actor', type:'character'});
  const owners = [source('first'), source('second')];
  const npc = id => ({id, uuid:'Actor.' + id, documentName:'Actor', name:'Rowan'});
  const npcs = [npc('merchant'), npc('guide'), npc('smith')];
  const person = (id, actor, profession) => ({id, name:'Rowan', actorUuid:actor.uuid, profession});
  const firstContact = person('contact', npcs[0], 'Merchant');
  const snapshots = [
    {people:[firstContact, person('other', npcs[1], 'Guide')], relationships:[{id:'one', personId:'contact'}, {id:'two', personId:'other'}]},
    {people:[person('contact', npcs[0], 'Healer')], relationships:[{id:'one', personId:'contact'}]}
  ];
  const context = vm.createContext({
    game:{user:gm, users:{contents:[]}, actors:new Map(npcs.map(a=>[a.id,a])), journal:{contents:[]},
      realmGuard:{core:{m8:{social:{snapshot:actor=>snapshots[owners.indexOf(actor)]}}}}},
    MODULE_ID:'adventurers-tome',
    foundry:{utils:{deepClone:structuredClone}},
    ATTestAI:{modules:{get:()=>({api:context.api})}},
    readableRelationTarget:document=>({document, actorId:document.id, journalId:'', action:'openProfile'}),
    canViewInTome:()=>true, actorView:actor=>actor,
    normalizeImportName:value=>value.toLowerCase()
  });
  const adapter = read('scripts/world-system-adapter-realm-guard-semantic.js');
  const discovery = read('scripts/universal-campaign-discovery.js');
  const app = read('scripts/adventurers-tome.js');
  vm.runInContext(
    'const clean=x=>String(x??"").trim(), clone=x=>JSON.parse(JSON.stringify(x)); const relationLabel=e=>e.role; const ATRG_SEMANTIC_ADAPTER_ID="realm-guard";' +
    block(adapter,'function atRgText','function atRgNativeQuickNpc') +
    block(adapter,'function atRgRelationshipRole','function atRgSemanticWritePlan') +
    block(discovery,'function mergeProvenance','function addStructuralRelationships') +
    block(projection,'function buildProjectionGroups','function generatedFacts') +
    block(app,'function semanticRelationLabel','function resolveTomeRefKey'), context
  );

  function snapshot() {
    const entities = new Map([...owners,...npcs].map(actor=>['foundry:'+actor.uuid,
      {key:'foundry:'+actor.uuid, canonicalUuid:actor.uuid, kind:'actor', name:actor.name, attributes:{}}]));
    const index = new Map([...entities.values()].map(row=>[row.canonicalUuid,row.key]));
    const aliases = new Map();
    const relationships = [];
    for (const owner of owners) {
      const result = context.atRgEntityDiscovery({source:owner,user:gm});
      const provenance = {sourceUuid:owner.uuid};
      for (const row of result.entities) context.upsertEntity(entities,index,aliases,row,provenance);
      for (const row of result.relationships) relationships.push(context.normalizeRelationship(row,provenance,index,aliases));
    }
    context.api = {discovery:{
      get:key=>entities.get(key),
      relationshipsFor:uuid=>relationships.filter(row=>row.from.canonicalUuid===uuid)
    }};
    const groups = context.buildProjectionGroups({entities:[...entities.values()],relationships});
    const rows = owner => context.convergeContextualRelations([],context.contextualSemanticRelationsForActor(owner));
    return {groups, first:rows(owners[0]), second:rows(owners[1])};
  }

  const before = snapshot();
  assert.equal(before.first.length,2);
  assert.equal(before.first[0].target.name,before.first[1].target.name);
  assert.notEqual(before.first[0].actorId,before.first[1].actorId);
  assert.equal(before.first[0].details[0].text,'Merchant');
  assert.equal(before.second[0].details[0].text,'Healer');

  firstContact.actorUuid = npcs[2].uuid;
  firstContact.profession = 'Smith';
  const after = snapshot();
  assert.equal(after.groups.length,before.groups.length);
  assert.equal(after.groups[0].key,before.groups[0].key);
  assert.equal(after.groups[0].linkedUuid,npcs[2].uuid);
  assert.equal(after.groups[0].target.attributes.profession,'Smith');
  assert.equal(after.first[0].actorId,npcs[2].id);
  assert.deepEqual(after.second,before.second);

  firstContact.actorUuid = '';
  const unlinked = snapshot();
  assert.equal(unlinked.groups[0].linkedUuid,'');
  assert.equal(unlinked.groups[0].key,before.groups[0].key);
  assert.deepEqual(unlinked.second,before.second);
});

test('a contact update replaces the generated Overview text and keeps GM-authored HTML', async () => {
  const context = vm.createContext({
    MODULE_ID:'adventurers-tome',
    foundry:{utils:{escapeHTML:text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;')}},
    ATTestAI:{flags:doc=>doc},
    DOMParser:class {
      parseFromString(text) {return {body:{textContent:text.replaceAll('&amp;','&')}};}
    }
  });
  vm.runInContext(block(projection,'async function ensureOverview','async function createProjection'),context);
  let updates = 0;
  const page = {text:{content:'<h2 data-at-tome-summary="true">Merchant &amp; Friend</h2><p><em>GM note</em></p>'},
    update:async changes=>{updates++;page.text.content=changes['text.content'];}};
  const journal = {pages:new Map([['overview',page]]), getFlag:()=> 'overview'};
  await context.ensureOverview(journal,'Smith < West','Merchant & Friend');
  assert.equal(page.text.content,'<p data-at-contact-summary="true">Smith &lt; West</p><p><em>GM note</em></p>');
  await context.ensureOverview(journal,'Other','Merchant & Friend');
  assert.equal(updates,1);
  page.text.content = '<p><em>GM note</em></p>';
  await context.ensureOverview(journal,'New market','Old market');
  assert.equal(page.text.content,'<p data-at-contact-summary="true">New market</p><p><em>GM note</em></p>');
  assert.equal(updates,2);
});

test('a contact projection already matched by source key skips interactive name matching', async () => {
  let created;
  const journal = {id:'projection'};
  const context = vm.createContext({
    MODULE_ID:'adventurers-tome', WORLD_PROFILE_FLAG:'worldProfile', PROJECTION_FLAG:'semanticProjection',
    managedProjectionOwnership:async()=>({ownership:{default:0}}), ownershipSignature:()=> '',
    projectionProfile:()=>({profile:{},generatedSummary:''}), ensureOverview:async()=>{},
    JournalEntry:{create:async(data,options)=>{created={data,options};return journal;}}
  });
  vm.runInContext(block(projection,'async function createProjection','async function updateProjection'),context);
  await context.createProjection({key:'Actor.first:contact',name:'Rowan',relationships:[]},{id:'contacts'});
  assert.equal(created.data.flags['adventurers-tome'].semanticProjection.key,'Actor.first:contact');
  assert.equal(created.options.adventurersTomeIdentityChecked,true);
});

test('contact resync replaces ownership on v14 and preserves a GM permission override', async () => {
  const previous = {default:0, StaleUser1234567:2};
  const desired = {default:0, CurrentUser12345:2};
  const updates = [];
  const context = vm.createContext({
    MODULE_ID:'adventurers-tome', WORLD_PROFILE_FLAG:'worldProfile', PROJECTION_FLAG:'semanticProjection',
    foundry:{data:{operators:{ForcedReplacement:{create:value=>({replacement:value})}}}},
    ATTestAI:{modules:{get:()=>null},flags:doc=>doc},
    clone:structuredClone, clean:value=>String(value??''),
    managedProjectionOwnership:async()=>({ownership:desired,sourceUuids:['Actor.source'],policy:'semantic-source'}),
    projectionProfile:()=>({profile:{},generatedSummary:''}), ensureOverview:async()=>{},
    projectionOf:journal=>journal.projection
  });
  vm.runInContext(block(projection,'function ownershipSignature','function relationLabel')
    +block(projection,'async function updateProjection','async function markInactive'),context);
  const journal = {ownership:previous,name:'Old name',folder:'contacts',projection:{},update:async payload=>updates.push(payload)};
  const group = {name:'New name',relationships:[]};
  await context.updateProjection(journal,group,{id:'contacts'});
  assert.deepEqual(updates[0].ownership.replacement,desired);
  assert.ok(!Object.keys(updates[0]).some(key=>key.startsWith('ownership.')));
  assert.deepEqual(journal.ownership,previous);

  journal.projection={permissionOverride:true};
  await context.updateProjection(journal,group,{id:'contacts'});
  assert.ok(!Object.keys(updates[1]).some(key=>key.startsWith('ownership')));
  assert.equal(updates[1]['flags.adventurers-tome.semanticProjection'].ownershipManaged,false);

  journal.projection={};
  context.foundry={};
  await context.updateProjection(journal,group,{id:'contacts'});
  assert.equal(updates[2]['ownership.-=StaleUser1234567'],null);
  assert.equal(updates[2]['ownership.CurrentUser12345'],2);
  assert.equal(updates[2]['ownership.default'],0);
  assert.equal(updates[2].ownership,undefined);
});

test('the open character profile exposes a stable refresh region even when it has no relations', () => {
  Handlebars.registerHelper('atImageSrc',value=>value);
  const render = Handlebars.compile(read('templates/tome.hbs'));
  const empty = render({isProfile:true,isGM:true,settings:{nav:{}},profileView:{relations:[]}});
  assert.match(empty,/data-at-index-region="profile-relations"/);
  assert.match(empty,/No relationships have been discovered yet/);
});
