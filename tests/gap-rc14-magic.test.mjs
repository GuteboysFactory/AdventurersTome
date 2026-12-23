import assert from "node:assert/strict";
import test from "node:test";
import {applyRc14MagicToActor, isRc14StandardSpell, projectRc14Magic} from "../scripts/gap-rc14-magic.mjs";

const SID = "genesys-vtt";
const skill = {id:"arcana",rank:4,career:false};
const card = {id:"card",disposition:"approved-design-standard-gm-staging-runtime-pending",profileMode:"Standard",
  designApproved:true,ownerApproved:true,recipe:{input:{skillId:"arcana",actionId:"barrier",effects:{}}}};
const spell = {id:"stable-spell",name:"Mage Armor",...card.recipe.input};
const binding = {type:"monster",role:"nemesis",cards:[{card,spell}]};
const prepare = (actor, recipe) => {
  assert.equal(actor.getFlag(SID,"rulesProfile"),"realms-of-terrinoth");
  assert.ok(actor.system.skills.find(row => row.id === recipe.skillId)?.rank);
};
const baseActor = () => ({_id:"unchanged",type:"monster",flags:{},items:[],
  system:{role:"nemesis",skills:[skill],wounds:{value:6,threshold:20}}});

test("native import excludes acid even if the basic attack shape passes validation", () => {
  assert.equal(isRc14StandardSpell(card),true);
  assert.equal(isRc14StandardSpell({...card,recipe:{...card.recipe,manualEnergy:"acid"}}),false);
  assert.equal(isRc14StandardSpell({...card,profileMode:"Protected"}),false);
});

test("a fresh caster can use the spellbook and a repeated import reuses its stable spell ID", () => {
  const document = baseActor();
  const result = projectRc14Magic(binding,document,null,prepare);
  assert.equal(result.outcomes[0].status,"added");
  applyRc14MagicToActor(document,result.changes);
  assert.deepEqual(document.flags[SID],{rulesProfile:"realms-of-terrinoth",spells26:[spell]});
  const again = projectRc14Magic(binding,document,document,prepare);
  assert.deepEqual(again.changes,{});
  assert.equal(again.outcomes[0].status,"reused");
});

test("a failed recipe does not block the rest, and reimport preserves live ranks and edited spells", () => {
  const planned = baseActor();
  const live = baseActor();
  const edited = {...spell, name:"My Ward", effects:{"add-defense":1}};
  live.flags[SID] = {spells26:[edited,{name:"Homebrew",id:"gm-custom"}]};
  live.system.skills = [{...skill,rank:5,career:true},{id:"brawl",rank:2}];
  const invalid = {card:{id:"invalid"},spell:{...spell,id:"invalid",name:"Invalid",actionId:"unknown"}};
  const valid = {card:{id:"valid"},spell:{...spell,id:"valid",name:"Shield"}};
  const result = projectRc14Magic({...binding,cards:[...binding.cards,invalid,valid]},planned,live,(actor,recipe) => {
    if (recipe.actionId === "unknown") throw Error("Unsupported action");
    prepare(actor,recipe);
  });
  assert.deepEqual(result.outcomes.map(row=>row.status),["reused","blocked","added"]);
  assert.equal(result.changes["system.skills"],undefined);
  assert.equal(result.changes["system.wounds"],undefined);
  assert.deepEqual(result.changes["flags.genesys-vtt.spells26"],[edited,{name:"Homebrew",id:"gm-custom"},valid.spell]);
});

test("the reviewed rank fills zero without changing unrelated skills", () => {
  const original = baseActor();
  const live = baseActor();
  const brawl = {id:"brawl",rank:2,career:true};
  live.system.skills = [brawl,{id:"arcana",rank:0,career:true,characteristicOverride:"willpower"}];
  const result = projectRc14Magic({...binding,skill:{id:"arcana",rank:3,career:false}}, {
    ...original, system:{...original.system, skills:[]}
  },live,prepare);
  assert.deepEqual(result.changes["system.skills"],[brawl,{id:"arcana",rank:3,career:true,characteristicOverride:"willpower"}]);
  assert.equal(live.system.skills[1].rank,0);
});
