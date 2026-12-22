import assert from "node:assert/strict";
import test from "node:test";
import {standardActorData} from "../scripts/gap-rc14-actors.mjs";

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

test("owner projection uses base mechanics while leaving protected attacks, talents and source text out", () => {
  const protectedSource = {...base, profileMode:"Protected", visibility:"gm-private",
    nativeTalents:[{name:"Private talent"}], equipment:[{name:"Private item"}], futurePhase:"Private story"};
  assert.throws(() => standardActorData(protectedSource), /Invalid Standard/);
  const actor = standardActorData(protectedSource,{declassifyBase:true});
  assert.equal(actor.system.role,"minion");
  assert.equal(actor.system.wounds.threshold,5);
  assert.deepEqual(actor.ownership,{default:0});
  assert.deepEqual(actor.items,[]);
  assert.doesNotMatch(JSON.stringify(actor), /Private|Bite/);
});
