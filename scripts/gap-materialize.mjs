import {createGapEncounterBrief, getGapEncounterSource} from "./gap-preview.mjs";
import {embedGapTalents, planGapTalents, saveGapTalentReferences} from "./gap-talents.mjs";
import {planGapAttacks, protectGapAttacks} from "./gap-attacks.mjs";

const MODULE = "adventurers-tome";
const CHARACTERISTICS = ["brawn", "agility", "intellect", "cunning", "willpower", "presence"];

function number(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) throw Error("Invalid GAP " + label + ".");
  return value;
}

function slug(value) {
  return typeof value === "string" ? value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "";
}

export function prepareGapAdversary(source, count, {publicAttacks} = planGapAttacks(source)) {
  const role = String(source.genesysRole ?? source.actorType ?? source.role ?? "").toLowerCase();
  if (!["minion", "rival", "nemesis"].includes(role)) throw Error("Unsupported Genesys Actor type: " + role);
  const characteristics = Object.fromEntries(CHARACTERISTICS.map(key => [
    key, number(source.characteristics?.[key], 1, 6, key)
  ]));
  const wounds = number(source.woundThreshold, 1, 100, "wound threshold");
  const members = role === "minion" ? number(count, 1, 50, "minion group size") : 1;
  const groupSkillIds = [...new Set((source.groupSkills ?? []).map(slug).filter(Boolean))];
  const skills = new Map(Object.entries(source.skills ?? {}).map(([key, rank]) => [slug(key), number(rank, 0, 5, "skill rank")]));
  for (const id of groupSkillIds) if (!skills.has(id)) skills.set(id, 0);
  const attacks = publicAttacks.map(attack => {
    const skillId = slug(attack.skill);
    const range = slug(attack.range);
    if (!skillId || !["engaged", "short", "medium", "long", "extreme"].includes(range)) throw Error("Invalid GAP weapon skill or range.");
    if (!skills.has(skillId)) skills.set(skillId, 0);
    return {
      name: attack.name, type: "weapon", flags: {[MODULE]: {gapAttackId: attack.id}},
      system: {
        skillId, range, damage: number(attack.damage, 0, 100, "weapon damage"),
        critical: number(attack.critical, 0, 20, "weapon critical rating"),
        damageCharacteristic: "none", equipped: true,
        qualities: (attack.qualities ?? []).map(quality => {
          const legacy = typeof quality === "string" ? /^(.*?)(?:\s+(\d+))?$/.exec(quality.trim()) : null;
          return {
            id: slug(legacy ? legacy[1] : quality.id ?? quality.name),
            rank: number(legacy ? Number(legacy[2] ?? 1) : quality.rank ?? 1, 0, 100, "weapon quality rank")
          };
        }).filter(quality => quality.id),
        notes: Array.isArray(attack.notes) ? attack.notes.join("\n") : ""
      }
    };
  });

  return {
    name: source.name, type: "character", ownership: {default: 0}, items: attacks,
    system: {
      role, characteristics, soak: number(source.soak, 0, 100, "soak"),
      wounds: {value: 0, threshold: wounds * members},
      strain: {value: 0, threshold: role === "nemesis" ? number(source.strainThreshold, 1, 100, "strain threshold") : 0},
      defense: {
        melee: number(source.defense?.melee, 0, 4, "melee defense"),
        ranged: number(source.defense?.ranged, 0, 4, "ranged defense")
      },
      adversaryRank: number(source.adversary ?? 0, 0, 10, "adversary rank"),
      skills: [...skills].map(([id, rank]) => ({id, rank: role === "minion" ? 0 : rank, career: false, sourceId: "gap"})),
      ...(role === "minion" ? {minionGroup: {members, memberWoundThreshold: wounds, casualties: 0, groupSkillIds}} : {})
    }
  };
}

export async function gapDestination(env, type, scope, {protectedIdentity = false} = {}) {
  const sourceKey = JSON.stringify(scope);
  const id = (await env.digest(new TextEncoder().encode(sourceKey))).slice(0, 16);
  const key = protectedIdentity ? JSON.stringify([scope[0], id, "protected-actor"]) : sourceKey;
  function get() {
    const document = env.get(type, id);
    if (!document) return null;
    const existingKey = document.getFlag(MODULE, "gapDocument")?.key;
    if (protectedIdentity && existingKey === sourceKey) throw Error("Earlier import exposed protected Actor data. Review this legacy Actor before reimport; UUID preserved.");
    if (existingKey !== key) throw Error("The GAP destination ID is already in use.");
    return document;
  }
  const existing = get();
  return {existing, async create(data) {
    if (existing) return existing;
    if (!env.canWrite()) throw Error("GM access changed.");
    try {
      return await env.create(type, {...data, _id: id, flags: {[MODULE]: {
        ...data.flags?.[MODULE], gapDocument: {key}, access: {visibility: "gm", discovered: false}
      }}});
    } catch (error) {
      const match = get();
      if (match) return match;
      throw error;
    }
  }};
}

export async function materializeGapEncounter(preview, encounterId, choices, env) {
  if (!env.canWrite()) throw Error("Only a GM in Genesys VTT can import an encounter.");
  const source = getGapEncounterSource(preview, encounterId);
  if (!source) throw Error("The selected GAP encounter is unavailable.");

  const scope = [preview.id, encounterId];
  const {existing: scene} = source.scene
    ? await gapDestination(env, "Scene", [preview.id, source.scene.id, "scene"]) : {};
  if (source.encounter.participants?.length) {
    const brief = await createGapEncounterBrief(preview, encounterId, {
      ...env, get: id => env.get("JournalEntry", id), create: data => env.create("JournalEntry", data)
    });
    const linked = env.get("JournalEntry", brief.id)?.pages?.find?.(page => page.name === "Encounter documents");
    if (linked) choices = {...choices, installedActors: [...(linked.text?.content ?? "").matchAll(/@UUID\[Actor\.([a-zA-Z0-9]+)\]/g)].map(([,id]) => env.get("Actor",id)).filter(Boolean)};
  }
  const plans = [];
  const warnings = [];
  for (const [index, row] of (choices.installedActors?.length ? [] : source.encounter.participants ?? []).entries()) {
    if (row.optional && !choices.includeOptional) continue;
    const association = source.actors.get(row.actorId);
    const actor = source.actors.get(association?.linkedActorId) ?? association;
    if (!actor?.actorType) {
      warnings.push((actor?.name ?? row.actorId) + " has no Genesys stat block.");
      continue;
    }
    const group = row.grouping === "single-minion-group";
    if (group && actor.actorType !== "minion") throw Error("A minion group needs a minion stat block.");
    const quantity = number(row.quantity, 1, 50, "participant quantity");
    for (let copy = 0; copy < (group ? 1 : quantity); copy++) {
      plans.push({
        source: actor,
        data: prepareGapAdversary(actor, group ? quantity : 1, planGapAttacks(actor, source.attacks)),
        destination: await gapDestination(env, "Actor", [...scope, row.actorId, index, copy])
      });
    }
  }
  if (plans.length > 50) throw Error("This encounter exceeds the 50-Actor import limit.");
  for (const plan of plans) if (!plan.destination.existing) env.validateActor(plan.data);

  const actors = (choices.installedActors ?? []).map(({id, name}) => ({id, name}));
  const nativeTalents = env.nativeTalents?.();
  const planned = new Map();
  async function attachTalents(actor, row) {
    if (!row) return;
    if (!planned.has(row.id)) {
      const talentPlan = planGapTalents(row, source.talents, nativeTalents);
      for (const id of talentPlan.missing) warnings.push(row.name + " · missing Talent definition " + id);
      if (talentPlan.protectedTalents) warnings.push(row.name + " · " + talentPlan.protectedTalents + " private talents require a protected Genesys sheet view.");
      planned.set(row.id, talentPlan);
    }
    const {blocked} = await embedGapTalents(actor, planned.get(row.id), env);
    if (blocked) warnings.push(row.name + " · Talent import requires a private Actor.");
    try { await saveGapTalentReferences(actor, planned.get(row.id).references, env); }
    catch (error) { warnings.push(row.name + " · " + error.message); }
    const {privateAttacks} = planGapAttacks(row, source.attacks);
    if (!privateAttacks.length) return;
    try {
      const {legacy, conflicts} = await protectGapAttacks(actor, privateAttacks, env);
      warnings.push(row.name + " · Protected attacks are GM Vault references. Automated attack execution is unavailable.");
      if (legacy || conflicts.length) warnings.push(row.name + " · Previously embedded attacks require review or repair from the adventure import.");
    } catch (error) {
      warnings.push(row.name + " · " + error.message);
    }
  }
  for (const actor of choices.installedActors ?? []) {
    let key;
    try { key = JSON.parse(actor.getFlag(MODULE, "gapDocument")?.key); }
    catch { continue; }
    if (!Array.isArray(key) || key[0] !== preview.id) continue;
    const association = source.actors.get(key.length === 3 ? key[1] : key[2]);
    await attachTalents(actor, source.actors.get(association?.linkedActorId) ?? association);
  }
  for (const plan of plans) {
    const actor = await plan.destination.create(plan.data);
    await attachTalents(actor, plan.source);
    actors.push({id: actor.id, name: actor.name});
  }
  const brief = await createGapEncounterBrief(preview, encounterId, {
    ...env, get: id => env.get("JournalEntry", id), create: data => env.create("JournalEntry", data)
  });
  const journal = env.get("JournalEntry", brief.id);
  const linksDest = await gapDestination({
    ...env, get: (_type, id) => journal.pages.get(id), create: async (_type, data) =>
      (await journal.createEmbeddedDocuments("JournalEntryPage", [data], {keepId: true}))[0]
  }, "JournalEntryPage", [...scope, "references"]);
  const actorLinks = actors.map(actor => "<li>@UUID[Actor." + actor.id + "]</li>").join("");
  await linksDest.create({
    name: "Encounter documents", type: "text",
    text: {format: 1, content: (scene ? "<p>@UUID[Scene." + scene.id + "]</p>" : "") + "<ul>" + actorLinks + "</ul>"}
  });
  return {actors, brief, warnings};
}
