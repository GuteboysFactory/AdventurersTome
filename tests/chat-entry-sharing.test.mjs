import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../scripts/universal-sharing.js', import.meta.url), 'utf8');

function setup() {
  const gm = {id: 'gm', name: 'GM', isGM:true};
  const player = {id: 'player'};
  const offline = {id: 'offline'};
  const contents = [gm, player, offline];
  const visibleTo = new Set([gm, player]);
  const messages = [], warnings = [], errors = [], opened = [];
  const documents = new Map();
  const hooks = new Map();
  const packs = new Map();
  const entry = {
    name: 'QA Quest',
    uuid: 'JournalEntry.qa',
    documentName: 'JournalEntry',
    testUserPermission: user => visibleTo.has(user),
    privateNote: 'Private fixture',
    toAnchor: () => ({outerHTML: '<a class="content-link" data-link data-uuid="JournalEntry.qa">Open QA Quest</a>'})
  };
  const api = {
    resolveEntry: (key) => key === 'quest:qa' ? entry : null,
    refForDocument: (uuid) => uuid === entry.uuid ? 'quest:qa' : '',
    openRef: async (refKey) => { opened.push(refKey); return visibleTo.has(context.game.user); },
    canView: (document, user) => document === entry && visibleTo.has(user)
  };
  documents.set(entry.uuid,entry);
  const context = vm.createContext({
    Hooks: {once() {}, on(name,callback) { hooks.set(name,callback); }},
    game: {user: gm, packs, users: {contents, get: (id) => contents.find((user) => user.id === id)}},
    CONST: {DOCUMENT_OWNERSHIP_LEVELS:{OBSERVER:2}},
    foundry: {utils:{fromUuid:async uuid => documents.get(uuid) || null}},
    ATTestAI: {assertEnabled() {}, modules: {get: () => ({api})}},
    ChatMessage: {create: async (data) => messages.push(data), getSpeaker:()=>({actor:"secret",alias:"Private source"})},
    ui: {notifications: {warn: (message) => warnings.push(message), error: (message) => errors.push(message)}}
  });
  vm.runInContext(source, context);
  return {post: context.atusCreateChat, click:context.atusHandleClick, context, player, offline, visibleTo, messages, warnings, errors, opened, hooks, packs, entry, documents};
}

test('entry links can only be posted publicly if offline users also have access', async () => {
  const {post, offline, visibleTo, messages, warnings} = setup();
  await post({refKey: 'quest:qa'});
  assert.equal(messages.length, 0);
  assert.equal(warnings.length, 1);
  visibleTo.add(offline);
  await post({refKey: 'quest:qa'});
  assert.equal(messages.length, 1);
  assert.match(messages[0].content, /data-atus-open-entry="quest:qa"/);
  assert.doesNotMatch(messages[0].content, /data-link/);
  assert.doesNotMatch(messages[0].content, /Private fixture/);
  assert.equal(messages[0].whisper, undefined);
});

test('native links work with Tome closed and recheck compendium permissions', async () => {
  const {post, player, packs, entry, hooks, messages}=setup();
  entry.pack='world.qa';
  packs.set(entry.pack,{testUserPermission:()=>false});
  const payload={documentUuid:entry.uuid, document:entry};
  await post(payload,[player.id]);
  assert.equal(messages.length,0);
  packs.set(entry.pack,{testUserPermission:()=>true});
  await post(payload,[player.id]);
  assert.equal(messages.length,1);
  assert.match(messages[0].content,/data-atus-native-share/);
  assert.match(messages[0].content,/data-uuid="JournalEntry.qa"/);
  const options=[];
  hooks.get('getJournalEntryContextOptions')({},options);
  hooks.get('getJournalEntryContextOptions')({},options);
  assert.equal(options.length,1);
  assert.equal(options[0].name,'Send to Chat');
  assert.ok(hooks.has('renderApplicationV2'));
});

test('entry whispers recheck access and keep their explicitly selected audience', async () => {
  const {post, player, visibleTo, messages} = setup();
  await post({refKey: 'quest:qa'}, ['player']);
  assert.equal(messages.length, 1);
  assert.deepEqual([...messages[0].whisper], ['player', 'gm']);
  visibleTo.delete(player);
  await post({refKey: 'quest:qa'}, ['player']);
  await post({refKey: 'quest:qa'}, ['wrong-user']);
  assert.equal(messages.length, 1);
});

test('an excerpt is sent in place of the link only when the recipient can read each selected page', async () => {
  const {post, player, entry, messages, documents} = setup();
  let readable = false;
  const page = {uuid:`${entry.uuid}.JournalEntryPage.page`, documentName:'JournalEntryPage', parent:entry, testUserPermission:()=>readable};
  documents.set(page.uuid,page);
  const payload = {sourceUuids:[entry.uuid,page.uuid], title:entry.name, html:'<strong>Selected passage</strong>', text:'Selected passage'};
  await post(payload,[player.id]);
  assert.equal(messages.length,0);
  readable = true;
  await post(payload,[player.id]);
  assert.match(messages[0].content,/<strong>Selected passage<\/strong>/);
  assert.doesNotMatch(messages[0].content,/data-uuid=/);
  documents.delete(page.uuid);
  await post(payload,[player.id]);
  assert.equal(messages.length,1);
});

test('Genesys NPC snapshots share only Observer fields without granting Actor access', async () => {
  const {post, context, player, documents, messages} = setup();
  context.game.system={id:"genesys-vtt"};
  const actor={uuid:"Actor.secret",documentName:"Actor",type:"npc",name:"Private source",
    system:{soak:123},ownership:{default:0},testUserPermission:()=>false};
  documents.set(actor.uuid,actor);
  context.atusReadGenesysObserver=async()=>({name:"Unknown figure", portrait:"private-portrait.webp",
    known:{occupation:"Gatekeeper",learned:"Use the <north> gate.",privateVault:"secret note",soak:"123"}});
  const snapshot={genesysObserverUuid:actor.uuid};
  await post(snapshot);
  await post(snapshot,[player.id]);
  assert.equal(messages.length,2);
  for (const message of messages) {
    assert.match(message.content,/Gatekeeper/);
    assert.match(message.content,/Use the &lt;north&gt; gate\./);
    assert.doesNotMatch(JSON.stringify(message),/Private source|Actor\.secret|secret note|private-portrait|123/);
  }
  assert.equal(messages[0].content,messages[1].content);
  assert.equal(messages[0].whisper,undefined);
  assert.deepEqual([...messages[1].whisper],[player.id,"gm"]);
  assert.deepEqual(actor.ownership,{default:0});
  await post({documentUuid:actor.uuid});
  assert.equal(messages.length,2);
});

test('Genesys snapshot failures report an error and create no chat message', async () => {
  const {context, player, documents, messages, errors} = setup();
  context.game.system={id:"genesys-vtt"};
  const actor={uuid:"Actor.secret",documentName:"Actor",type:"monster"};
  documents.set(actor.uuid,actor);
  context.atusReadGenesysObserver=async()=>({name:"Unknown figure",known:{}});
  const payload={genesysObserverUuid:actor.uuid};
  await context.atusPostChat(payload);
  assert.match(errors.at(-1),/no approved Player View/);
  await context.atusPostChat(payload,["missing-user"]);
  assert.match(errors.at(-1),/recipient is no longer available/);
  context.game.user=player;
  await context.atusPostChat(payload);
  assert.match(errors.at(-1),/unavailable to share/);
  assert.equal(messages.length,0);
});

test('chat routes Tome entries and older shared journals through Tome while native sheet links keep their click', async () => {
  const {click,context,player,visibleTo,opened,warnings,entry}=setup();
  const eventFor = ({ref,uuid,native=false,shared=true}) => ({
    target: {closest(selector) {
      if (selector.startsWith('.chat-message ')) return shared ? this : null;
      if (selector === 'button[data-atus-open-entry]') return ref ? {dataset:{atusOpenEntry:ref}} : null;
      if (selector.includes(':not([data-atus-native-share])')) return uuid && !native ? {dataset:{uuid}} : null;
      return null;
    }},
    preventDefault() { this.prevented=true; },
    stopPropagation() { this.stopped=true; }
  });
  for (const data of [{ref:'quest:qa'},{uuid:entry.uuid}]) {
    const event=eventFor(data);
    await click(event);
    assert.equal(event.prevented,true);
    assert.equal(event.stopped,true);
  }
  for (const data of [{uuid:entry.uuid,native:true},{uuid:'Actor.qa'},{uuid:'Actor.qa.Item.sword'},{uuid:entry.uuid,shared:false}]) {
    const event=eventFor(data);
    await click(event);
    assert.equal(event.prevented,undefined);
  }
  assert.deepEqual(opened,['quest:qa','quest:qa']);
  context.game.user=player;
  visibleTo.delete(player);
  const restricted=eventFor({ref:'quest:qa'});
  await click(restricted);
  assert.equal(restricted.prevented,true);
  assert.match(warnings.at(-1),/unavailable in Tome/);
});
