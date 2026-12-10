import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { installWorldBackupDownload } from '../scripts/foundry-world-backup-server.mjs';

test('a full backup uses Foundry sessions, exact roles and an explicit Assistant GM allowlist',async t=>{
  const root=await mkdtemp(join(tmpdir(),'tome-world-backup-test-'));
  const archive=join(root,'fixture.zip'), safeArchive=join(root,'fixture-data.zip'), publicZip=join(root,'Data','public.zip');
  const zip=Buffer.from('504b0304002a','hex'), safeZip=Buffer.from('504b0304002b','hex');
  await mkdir(join(root,'Data'));
  await mkdir(join(root,'public'));
  await writeFile(archive,zip);
  await writeFile(safeArchive,safeZip);
  await writeFile(publicZip,zip);
  const assistant='Assistant0000001', other='Assistant0000002', gm='FullGM0000000001', player='Player0000000001';
  const roles=new Map([[gm,'GAMEMASTER'],[assistant,'ASSISTANT'],[other,'ASSISTANT'],[player,'PLAYER']]);
  const world={id:'world'};
  globalThis.game={ready:true,world};
  globalThis.db={User:{findOne:async ({_id})=>({hasRole:(role,{exact})=>exact&&roles.get(_id)===role})}};
  const methods=new Map();
  const express={routePrefix:'/table/',sessions:{get:req=>({worlds:{world:req.headers['fixture-session']}})},app:{
    route(path){return {head(fn){methods.set('HEAD '+path,fn);return this;},get(fn){methods.set('GET '+path,fn);return this;}};}
  }};
  const config={appRoot:root,dataRoot:root,worldId:'world',archivePath:archive,dataArchivePath:safeArchive,assistantIds:[assistant]};
  t.after(async()=>{delete globalThis.game;delete globalThis.db;await rm(root,{recursive:true,force:true});});
  await assert.rejects(installWorldBackupDownload(express,{...config,archivePath:publicZip}),/publicly served/);
  await assert.rejects(installWorldBackupDownload(express,{...config,dataArchivePath:archive}),/separate archives/);
  await installWorldBackupDownload(express,config);
  const server=createServer((req,res)=>{
    req.get=name=>req.headers[name.toLowerCase()];
    res.set=(name,value)=>res.setHeader(name,value);
    res.sendStatus=status=>{res.statusCode=status;res.end();};
    methods.get(req.method+' '+req.url)(req,res);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url=`http://127.0.0.1:${server.address().port}/table/tome-world-backup/download`;
  const request=(id,method='GET',site='same-origin',dataOnly=true)=>fetch(url+(dataOnly?'-data':''),{method,headers:{'fixture-session':id,'Sec-Fetch-Site':site}});
  for (const [id,status] of [['',401],[player,403],[other,403],[gm,200],[assistant,200]]) {
    const head=await request(id,'HEAD');
    assert.equal(head.status,status);
    assert.equal(head.headers.get('cache-control'),'private, no-store');
    const get=await request(id);
    assert.equal(get.status,status);
    assert.deepEqual(Buffer.from(await get.arrayBuffer()),status===200?safeZip:Buffer.alloc(0));
    if (status===200) assert.equal(get.headers.get('content-disposition'),'attachment; filename="world-world-data.zip"');
  }
  for (const method of ['GET','HEAD']) assert.equal((await request(assistant,method,'same-origin',false)).status,403);
  const full=await request(gm,'GET','same-origin',false);
  assert.equal(full.status,200);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()),zip);
  assert.equal(full.headers.get('content-disposition'),'attachment; filename="world-full-world.zip"');
  await installWorldBackupDownload(express,{...config,dataArchivePath:undefined});
  assert.equal((await request(assistant)).status,404);
  assert.equal((await request(assistant,'GET','same-origin',false)).status,403);
  await installWorldBackupDownload(express,config);
  assert.equal((await request(gm,'GET','cross-site')).status,403);
  roles.set(assistant,'PLAYER');
  assert.equal((await request(assistant)).status,403);
  globalThis.game.world={id:'another-world'};
  assert.equal((await request(gm)).status,404);
});

test('Tome shows the download to GMs and starts a native ZIP download only after an authorized HEAD request',async()=>{
  const require=createRequire(import.meta.url);
  const handlebars=require('./helpers/vendor/handlebars-4.7.10.cjs');
  const template=handlebars.compile(await readFile(new URL('../templates/migration.hbs',import.meta.url),'utf8'));
  const assistant=template({isGM:true,isExport:true});
  assert.match(assistant,/data-action="downloadFullWorld"/);
  assert.doesNotMatch(assistant,/name="includeWorldGmNotes"/);
  assert.match(template({isGM:true,isExport:true,canIncludeWorldGmNotes:true}),/name="includeWorldGmNotes"(?![^>]*\bchecked)/);
  assert.doesNotMatch(template({isGM:false,isExport:true}),/data-action="downloadFullWorld"/);

  const core={}, hooks=new Map(), requests=[], downloads=[];
  const game={user:{isGM:true,id:'gm'},world:{id:'world'}};
  const origin='https://example.test';
  let status=403, include=false;
  class Application {
    element={querySelector:selector=>selector==='[name="includeWorldGmNotes"]'?{checked:include}:null,querySelectorAll:()=>[]};
    render(){this.rendered=true;return this;}
  }
  const ctx=vm.createContext({
    game,URL,AbortController,location:{origin},document:{baseURI:origin+'/table/game',
      createElement:()=>({click(){downloads.push(this.href);}})},
    Hooks:{once:(name,callback)=>hooks.set(name,callback),on(){}},
    ATTestAI:{assertEnabled(){},modules:{get:()=>({api:core})}},
    foundry:{utils:{getRoute:path=>'/table/'+path},applications:{api:{ApplicationV2:Application,HandlebarsApplicationMixin:base=>base}}},
    AdventurersTomeMigrationCore:{createMigrationToolkit:()=>({})},AdventurersTomeMigrationImport:{createImporter:()=>({})},
    AdventurersTomeTransferContent:{create:()=>({})},
    fetch:async(url,options)=>{requests.push([url.href,options.method,options.credentials]);return new Response(null,
      {status,headers:status===200?{'Content-Type':'application/zip'}:{}});}
  });
  const source=await readFile(new URL('../scripts/migration-ui.js',import.meta.url),'utf8');
  vm.runInContext(source.replace(/^import .*;\r?\n/gm,''),ctx);
  hooks.get('ready')();
  const app=core.migration.open({tab:'export'});
  await app.downloadFullWorld();
  assert.match(app.error,/does not have access/);
  assert.deepEqual(downloads,[]);
  status=200;
  await app.downloadFullWorld();
  include=true;
  await app.downloadFullWorld();
  const target=origin+'/table/tome-world-backup/download';
  const data=target+'-data';
  assert.deepEqual(requests,[[data,'HEAD','same-origin'],[data,'HEAD','same-origin'],[target,'HEAD','same-origin']]);
  assert.deepEqual(downloads,[data,target]);
});
