import {gapCharacterProfileNotes, mergeGapCharacterProfileNotes, readGapCharacterProfiles} from "./gap-character-profiles.mjs";
import {attackText} from "./gap-attacks.mjs";
import {gapTalentReferenceNotes, planGapTalents} from "./gap-talents.mjs";

const ID = "adventurers-tome";
const encode = value => new TextEncoder().encode(JSON.stringify(value));

export async function planRc14Vault(archive, actorPlan, digest) {
  const {manifest,json,paths} = archive;
  const play = manifest.standardPlayContract;
  const [bindings, talentRows, definitions, itemBindings, identity] = await Promise.all([
    json(play.bindingIndex), json(manifest.npcTalentContract.index),
    Promise.all(paths.filter(path => /^talents\/definitions\/[\w.-]+\.json$/.test(path)).map(path => json(path))),
    json(play.itemBindingIndex), json(manifest.sourceIdentityIndex)
  ]);
  const groupedTalents = new Map(), definitionMap = new Map(definitions.map(row => [row.id,row]));
  for (const assignment of talentRows.records) {
    const list = groupedTalents.get(assignment.actorId) ?? [];
    list.push(assignment);
    groupedTalents.set(assignment.actorId,list);
  }
  const attacksByHandle = new Map(itemBindings.records.map(row => [row.playItemId,row.sourceItemId]));
  const profiles = await readGapCharacterProfiles(manifest.characterProfileContract, paths, json,
    new Set(bindings.records.map(row => row.sourceActorId)));
  const profileByActor = new Map(profiles.profiles.map(record => [record.profile.actorId,record]));
  const updates = [];
  for (const entry of actorPlan.actors) {
    const {sourceActorId, profilePath, document} = entry;
    const playProfile = await json(profilePath);
    const rawPath = identity.records[sourceActorId];
    const source = /^actors\/[\w.-]+\.json$/.test(rawPath ?? "") ? await json(rawPath) : null;
    if (source && source.id !== sourceActorId) throw Error("The RC14 Vault source does not match its Actor.");
    const talentNotes = source ? await gapTalentReferenceNotes(planGapTalents(source,
      {definitions:definitionMap,assignments:groupedTalents}).references.filter(row => row.assignmentId),digest) : [];
    const attackNotes = (entry.protectedActor || playProfile.profileMode === "Protected") ? await Promise.all(playProfile.attacks.map(async row => {
      const sourceId = attacksByHandle.get(row.id) ?? row.id;
      const profile = {skill:row.skillId, damage:row.damage, critical:row.criticalRating, range:row.range, qualities:row.qualities};
      const hash = await digest(encode([sourceId,"private-attack"]));
      return {id:"gap-attack-" + hash.slice(0,24), title:row.name, body:attackText(profile), type:"secret", status:"open",
        gapAttack:JSON.stringify({sourceId,visibility:"gm-private",referenceOnly:true,structured:false,profile})};
    })) : [];
    const record = profileByActor.get(sourceActorId);
    const character = record ? gapCharacterProfileNotes(manifest.id,record) : [];
    updates.push({id:document._id, mark:document.flags[ID].gapStandardReference, character, references:[...talentNotes,...attackNotes]});
  }
  return {updates,issues:profiles.issues};
}

export async function saveRc14Vault(packId, plan, env, vault) {
  if (!env.canWriteGapReference() || !vault?.allowed()) throw Error("Open Private Vault before linking the RC14 profiles.");
  const updates = [];
  let notes = 0;
  for (const {id,mark,character,references} of plan.updates) {
    const source = env.get("Actor",id);
    if (!source || source.getFlag(ID,"gapStandardReference") !== mark || !character.length && !references.length) continue;
    notes += character.length + references.length;
    updates.push({source,update(current) {
      if (!env.canWriteGapReference()) throw Error("The GM or Vault session changed.");
      const merged = character.length ? mergeGapCharacterProfileNotes(packId,current,character) : current;
      const byId = new Set(merged.map(note => note.id));
      return [...merged,...references.filter(note => !byId.has(note.id))];
    }});
  }
  const result = await vault.saveNotesBatch(updates);
  return {actors:updates.length,notes,issues:[...plan.issues,
    ...(!result.legacySynced ? ["Private Vault saved the profiles. GM Notebook synchronization needs to be retried."] : [])]};
}
