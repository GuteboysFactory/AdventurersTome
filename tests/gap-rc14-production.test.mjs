import assert from "node:assert/strict";
import test from "node:test";
import {rc14ProductionGear, rc14ProductionTotals, rc14ProductionWeaponChanges} from "../scripts/gap-rc14-production.mjs";
import {projectRc14Magic} from "../scripts/gap-rc14-magic.mjs";

test("production armor records the starting gear without adding to printed totals", () => {
  const index = {assignments:new Map([["actor",[{definitionReviewId:"def"}]]]),
    definitions:new Map([["def",{type:"armor",catalogId:"leather-armor"}]])};
  const profile = {id:"actor",equipment:[{id:"armor",name:"Leather Armor",itemType:"armor",equipmentState:"equipped"}]};
  const coverage = {bonusModel:{printedTotalsIncludeEquipment:true,applyOnTop:false},
    gear:[{id:"armor",native:{type:"armor",system:{soak:1,defense:0,equipped:true},
      flags:{"genesys-vtt":{contentId:"leather-armor"}}}}]};
  assert.deepEqual(rc14ProductionGear(index,profile,coverage),[{handle:"armor",name:"Leather Armor",type:"armor",
    system:{soak:1,defense:0,equipped:true},flags:{"genesys-vtt":{contentId:"leather-armor",printedEquipment:true}}}]);
});

test("production totals and weapon updates preserve changed play state and gear toggles", () => {
  const previous = {old:[3,{melee:0,ranged:0}],current:[4,{melee:1,ranged:1}]};
  assert.deepEqual(rc14ProductionTotals(previous,{system:{soak:4,defense:{melee:1,ranged:1}}},
    {soak:6,defense:{melee:0,ranged:2}}),{"system.defense.melee":1});
  const item = {_id:"club",handle:"rotl.play.2c119b1271734eeb9969f7adfbc74dd2",
    system:{damage:3,damageCharacteristic:"brawn",critical:4,qualities:[{id:"cumbersome",rank:3}]}};
  const live = {id:"club",type:"weapon",system:{damage:11,damageCharacteristic:"none",critical:3,qualities:[],equipped:false}};
  assert.deepEqual(rc14ProductionWeaponChanges(item,live),{"system.damage":3,"system.damageCharacteristic":"brawn",
    "system.critical":4,"system.qualities":[{id:"cumbersome",rank:3}]});
  assert.deepEqual(rc14ProductionWeaponChanges(item,{...live,system:{...live.system,damage:12}}),{});
});

test("production recipes preserve existing QA spell identities on known legacy NPC shells", () => {
  const spell = {id:"gap-existing",name:"Shield",skillId:"arcana",actionId:"barrier",effects:{}};
  const binding = {type:"monster",role:"nemesis",production:true,cards:[{card:{id:"source"},spell}]};
  const document = {_id:"stable",type:"monster",system:{role:"nemesis",skills:[{id:"arcana",rank:4,career:false}]}};
  const live = {type:"npc",system:document.system,flags:{"adventurers-tome":{gapProtectedNpc:false},
    "genesys-vtt":{rulesProfile:"realms-of-terrinoth",spells26:[spell]}}};
  const result = projectRc14Magic(binding,document,live,actor=>assert.equal(actor.type,"npc"));
  assert.equal(result.outcomes[0].status,"reused");
  assert.deepEqual(result.changes,{});
  assert.equal(projectRc14Magic(binding,document,{...live,flags:{}},()=>{}).outcomes[0].status,"blocked");
});
