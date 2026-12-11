import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import Handlebars from './helpers/vendor/handlebars-4.7.10.cjs';

const source=readFileSync(new URL('../scripts/migration-ui.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'');
const template=Handlebars.compile(readFileSync(new URL('../templates/migration.hbs',import.meta.url),'utf8'));

function fixture() {
  const game={user:{id:'gm',isGM:true},world:{id:'world'},journal:{contents:[]}};
  const hooks=new Map(),downloads=[],navigation=[];
  let analyzed=0;
  const core={privateVaultWorkspace:{open:({inbox})=>navigation.push(inbox)}};
  const snapshot={manifest:{format:'tome-migration'}};
  class Application {
    element={querySelector:()=>null,querySelectorAll:()=>[]};
    render(){this.rendered=true;return this;}
  }
  const context=vm.createContext({
    game,AbortController,setTimeout(){},URL:{createObjectURL:()=> 'blob:campaign'},
    document:{createElement:()=>({click(){downloads.push(this.download);}})},
    Hooks:{once:(name,fn)=>hooks.set(name,fn),on(){}},
    ATTestAI:{assertEnabled(){},modules:{get:()=>({api:core})}},
    foundry:{applications:{api:{ApplicationV2:Application,HandlebarsApplicationMixin:base=>base}}},
    AdventurersTomeMigrationCore:{createMigrationToolkit:()=>({
      analyze:async()=>{analyzed++;return snapshot;},
      exportPackage:async result=>{assert.equal(result,snapshot);return {blob:{}};}
    })},
    AdventurersTomeMigrationImport:{createImporter:()=>({})},
    AdventurersTomeTransferContent:{create:()=>({})}
  });
  vm.runInContext(source,context);
  hooks.get('ready')();
  const app=core.migration.open({tab:'export'});
  const add=recipientId=>{
    const flags={vaultInboxV1:{recipientId,signature:'synthetic'}};
    game.journal.contents.push({getFlag:(_id,key)=>flags[key]});
    return flags;
  };
  const markup=()=>template({isGM:true,isExport:true,isCampaignExport:true,pendingGmNotes:app.pendingGmNotes});
  return {app,add,markup,downloads,navigation,analyzed:()=>analyzed};
}

test('Review in GM Inbox opens the recipient inbox and supports a fresh preview after review',async()=>{
  const t=fixture(),flags=t.add('gm');
  await t.app.analyze();
  assert.equal(t.analyzed(),0);
  assert.match(t.markup(),/data-action="openPendingGmNotes"/);
  await t.app.openPendingGmNotes();
  assert.deepEqual(t.navigation,[true]);
  flags.vaultInboxDecisionV1={gm:{accepted:true}};
  await t.app.analyze();
  assert.equal(t.analyzed(),1);
  assert.doesNotMatch(t.markup(),/data-action="ignorePendingGmNotes"/);
});

test('Ignore permits one export with another GM’s pending record and leaves the record untouched',async()=>{
  const t=fixture();
  await t.app.analyze();
  const flags=t.add('other');
  const before=JSON.stringify(flags);
  await t.app.download();
  assert.deepEqual(t.downloads,[]);
  assert.match(t.markup(),/data-action="ignorePendingGmNotes"/);
  assert.doesNotMatch(t.markup(),/data-action="openPendingGmNotes"/);
  await t.app.constructor.DEFAULT_OPTIONS.actions.ignorePendingGmNotes.call(t.app);
  assert.equal(t.analyzed(),2);
  await t.app.download();
  assert.deepEqual(t.downloads,['tome-migration-world.zip']);
  await t.app.download();
  assert.equal(t.downloads.length,1);
  assert.equal(JSON.stringify(flags),before);
});
