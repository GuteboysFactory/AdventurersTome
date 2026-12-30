import assert from "node:assert/strict";
import test from "node:test";
import {activeAdventureEntries} from "../scripts/gap-rc14-archive.mjs";
import {reconcileAdventureSource} from "../scripts/gap-rc14-coverage.mjs";
import {reconcileRc14ReferenceNotes} from "../scripts/gap-rc14-vault.mjs";

test("active adventure selection ignores storage order and uncommitted upgrades", () => {
  const base = {packId:"adventure",version:"0.9.9-rc14",id:"older"};
  const updated = {...base,id:"newer",archiveRevision:"0.9.9-rc14-artqa.4-img04-ws02-ws03"};
  const other = {packId:"other",version:"0.9.9-rc14",id:"other"};
  const entries = current => activeAdventureEntries(current).map(row=>row.id);
  assert.deepEqual(entries({archives:[updated,base]}),["newer"]);
  assert.deepEqual(entries({archives:[base,{...updated,pending:true}]}),["older"]);
  assert.deepEqual(entries({archives:[{...updated,pending:true}]}),[]);
  assert.deepEqual(entries({archives:[other,updated,base],activeByPack:{adventure:"newer"},lastActiveId:"newer"}),["other","newer"]);
});

test("source reconciliation keys by stable ID and compares assets by checksum", () => {
  const model = (rows, checksum) => ({
    archive:{sha256:checksum,checksum:()=>checksum},
    rows:new Map([["Items",rows]]),
    chapters:[],coverage:{files:[{path:"assets/portrait.webp",destination:"private-archive"}]}
  });
  const prior = model([{id:"changed",raw:{b:2,a:1}},{id:"same",raw:{a:1,b:2}},{id:"retired"}],"older");
  const current = model([{id:"changed",raw:{a:3,b:2}},{id:"same",raw:{b:2,a:1}},{id:"new"}],"newer");
  const {previousSha256,categories} = reconcileAdventureSource(current,prior);
  assert.equal(previousSha256,"older");
  const [items,,media] = categories;
  assert.deepEqual([items.created,items.updated,items.unchanged,items.retired],[1,1,1,1]);
  assert.equal(media.updated,1);
  assert.equal(reconcileAdventureSource(current,current).categories[0].unchanged,3);
});

test("changed private references retain note status and preserve local edits", () => {
  const note = (id, body) => ({id,title:id,body,gapTalent:"{}",status:"open"});
  const previous = [note("clean","old"),note("conflict","old"),note("retired","old")];
  const notes = [{...previous[0],status:"resolved"},{...previous[1],body:"GM edit"},previous[2]];
  const incoming = [note("clean","new"),note("conflict","new"),note("added","new")];
  const dispositions = new Map();
  const result = reconcileRc14ReferenceNotes(notes,incoming,new Map(previous.map(row=>[row.id,row])),
    (id,status)=>dispositions.set(id,status));
  assert.deepEqual(result,[{...incoming[0],status:"resolved",richText:""},notes[1],notes[2],incoming[2]]);
  assert.deepEqual([...dispositions],[["clean","updated"],["conflict","conflict"],["retired","retired"],["added","created"]]);
});
