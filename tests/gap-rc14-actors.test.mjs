import assert from "node:assert/strict";
import test from "node:test";
import {standardActorData} from "../scripts/gap-rc14-actors.mjs";
import {reconcileRc14ProfileAttacks} from "../scripts/gap-rc14-attacks.mjs";

const base = {
  profileMode:"Standard", visibility:"player-public", documentType:"monster", genesysRole:"minion", name:"Published alias",
  characteristics:{brawn:3,agility:2,intellect:2,cunning:2,willpower:2,presence:1},
  skills:[{id:"brawl",rank:0,career:false}], soak:3, defense:{melee:0,ranged:0}, silhouette:1, adversary:0, extraActivations:0,
  health:{woundThreshold:5,initialWounds:0,strainThreshold:null,initialStrain:null},
  group:{defaultSize:1,individualWoundThreshold:5,skillIds:["brawl"]}, nativeTalents:[], spellRecipes:[], equipment:[],
  attacks:[{id:"opaque.attack",name:"Bite",itemType:"weapon",execution:"genesys-native-attack",skillId:"brawl",
    damageModel:"fixed-total",damageCharacteristic:null,addCharacteristic:false,damage:6,criticalRating:3,range:"engaged",
    attackType:"natural",equipmentState:"innate",meleeProfile:"brawl",qualities:[]}]
};

test("the RC14 owner policy adds distinct natural actions, holds missing gear and uses native Unarmed", () => {
  const native = {skillId:"brawl",attackMode:"melee",engagedProfile:"auto",damageCharacteristic:"brawn",
    damage:3,critical:3,range:"engaged",qualities:[]};
  const reviewed = (id,name,sourceActionKind,nativeSystemReviewOnly=native) => ({id,name,sourceActionKind,
    sourceActorId:"source",profileId:"profile",sourceEvidence:{status:"direct"},nativeSystemReviewOnly});
  const index = {grouped:new Map([["profile",[
    reviewed("a","Claws","natural"), reviewed("b","Tail Strike","natural"),
    reviewed("c","Sword","held-melee"), reviewed("d","Unarmed Strike","unarmed",{...native,damage:0,critical:5,qualities:[{id:"knockdown",rank:1}]})
  ]]])};
  const data = {items:[]};
  const profile = {id:"profile"};
  const states = reconcileRc14ProfileAttacks("source",profile,data,null,{},index);
  assert.deepEqual(states.map(row=>row.status),["native","native","manual","native-unarmed"]);
  assert.deepEqual(data.items.map(item=>item.handle),["a","b"]);
  const privateData = {items:[]};
  reconcileRc14ProfileAttacks("source",profile,privateData,null,{privateSource:true},index);
  assert.deepEqual(privateData.items,[]);
});

test("Standard RC14 actor projects only mechanical and approved presentation fields", () => {
  const result = standardActorData({...base, sourceActorId:"private-name", futurePhase:"secret"});
  assert.equal(result.type,"monster");
  assert.equal(result.system.role,"minion");
  assert.deepEqual(result.system.minionGroup,{members:1,memberWoundThreshold:5,casualties:0,groupSkillIds:["brawl"]});
  assert.equal(result.items[0].system.damage,6);
  assert.equal(result.items[0].system.damageCharacteristic,"none");
  assert.equal(result.items[0].flags["genesys-vtt"].naturalWeapon,true);
  assert.doesNotMatch(JSON.stringify(result),/private-name|secret/);
  assert.deepEqual(standardActorData(base,{noncombat:true}).items,[]);
});

test("Protected and ambiguous attack data never become normal mechanical Items", () => {
  assert.throws(() => standardActorData({...base, profileMode:"Protected"}), /Invalid Standard/);
  assert.throws(() => standardActorData({...base, attacks:[{...base.attacks[0], addCharacteristic:true}]}), /damage model/);
});

test("owner projection imports Standard base weapons with neutral labels and keeps source text out of the system data", () => {
  const protectedSource = {...base, profileMode:"Protected", visibility:"gm-private",
    attacks:[{...base.attacks[0],name:"Skinsaw Claws"}],
    nativeTalents:[{name:"Private talent"}], equipment:[{name:"Private item"}], futurePhase:"Private story"};
  assert.throws(() => standardActorData(protectedSource), /Invalid Standard/);
  const actor = standardActorData(protectedSource,{declassifyBase:true});
  assert.equal(actor.system.role,"minion");
  assert.equal(actor.system.wounds.threshold,5);
  assert.deepEqual(actor.ownership,{default:0});
  assert.equal(actor.items[0].name,"Claws");
  assert.equal(actor.items[0].system.equipped,true);
  assert.doesNotMatch(JSON.stringify(actor.system), /Private|Skinsaw/);
});
