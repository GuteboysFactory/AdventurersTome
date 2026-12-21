import {fixedProtectedAttack} from "./gap-protected-combat.mjs";

const MODULE = "adventurers-tome";
const publicLabels = new Set(["public", "player-public"]);
const slug = value => String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function planGapAttacks(actor, definitions = new Map()) {
  const rows = new Map();
  for (const [index, attack] of (actor.attacks ?? []).entries()) {
    const ref = attack.itemRef ?? attack.id;
    const definition = definitions.get(ref);
    if (definition && definition.ownerActorId !== actor.id) throw Error("GAP attack belongs to another Actor.");
    const id = definition?.stableAttackId ?? ref ?? actor.id + ":attack:" + slug(attack.name) + ":" + index;
    if (rows.has(id)) throw Error("Duplicate GAP attack identity.");
    rows.set(id, {id, attack, definition, declared: Boolean(attack.itemRef)});
  }
  for (const definition of definitions.values()) {
    if (definition.ownerActorId !== actor.id) continue;
    const id = definition.stableAttackId ?? definition.id;
    if (!rows.has(id)) rows.set(id, {id, attack: definition.attackProfile, definition});
  }

  const publicAttacks = [], privateAttacks = [];
  for (const row of rows.values()) {
    const {id, definition, attack} = row;
    const mechanics = definition?.attackMechanics;
    const profile = definition?.attackProfile ?? attack;
    const name = definition?.name ?? attack?.name;
    if (!name || !profile) throw Error("GAP attack has no profile.");
    const protectedFixed = actor.importPolicy?.protectPrivatePayload === true ? fixedProtectedAttack(definition) : null;
    const data = {...profile, name,
      skill: protectedFixed?.profile.skillId ?? mechanics?.skill ?? profile.skill,
      range: mechanics?.range ?? profile.range,
      damage: protectedFixed?.profile.damage ?? mechanics?.sourceDamage ?? mechanics?.damage ?? profile.damage,
      critical: mechanics?.criticalRating ?? profile.critical,
      qualities: mechanics?.weaponQualities ?? profile.qualities,
      id
    };
    const classification = definition ?? attack;
    const restrictions = [attack?.visibility, classification.definitionVisibility, classification.effectiveVisibility]
      .filter(value => value != null);
    if (publicLabels.has(actor.visibility) && publicLabels.has(classification.visibility) &&
      classification.grantToPlayers !== false && restrictions.every(value => publicLabels.has(value)) &&
      (!row.declared || definition)) {
      publicAttacks.push(data);
    } else {
      privateAttacks.push({id, data, legacy: attack, definition, protectedFixed});
    }
  }
  return {publicAttacks, privateAttacks};
}

function legacyWeaponMatches(item, row) {
  if (item.type !== "weapon") return false;
  const tagged = item.getFlag?.(MODULE, "gapAttackId");
  if (tagged) return tagged === row.id;
  const attack = row.legacy;
  return Boolean(attack && item.name === attack.name && item.system?.skillId === slug(attack.skill) &&
    item.system?.range === slug(attack.range) && item.system?.damage === attack.damage && item.system?.critical === attack.critical);
}

export function attackText({skill, damage, critical, range, qualities, notes}) {
  const labels = (qualities ?? []).map(quality => typeof quality === "string" ? quality :
    (quality.name ?? quality.id) + " " + (quality.rank ?? 1));
  return [`${skill} · Damage ${damage} · Critical ${critical} · ${range}`,
    labels.join(", "), ...(Array.isArray(notes) ? notes.filter(note => typeof note === "string") : []),
    "GM reference. Automated attack execution is unavailable."].filter(Boolean).join("\n");
}

export async function protectGapAttacks(actor, rows, env, legacyDocuments = new Map()) {
  const conflicts = [];
  const candidates = new Map();
  const actorItems = actor.items?.contents ?? actor.items ?? [];
  for (const row of rows) {
    const matches = actorItems.filter(item => legacyWeaponMatches(item, row));
    if (matches.length > 1 || actorItems.some(item => item.type === "weapon" && item.name === row.data.name && !matches.includes(item))) {
      conflicts.push(row.data.name);
      continue;
    }
    candidates.set(row.id, [...matches, ...(legacyDocuments.get(row.id) ?? [])]);
  }
  const repeated = new Map();
  for (const docs of candidates.values()) {
    for (const doc of docs) repeated.set(doc, (repeated.get(doc) ?? 0) + 1);
  }
  let repaired = 0, legacy = 0;
  const removals = [];
  const notes = [];
  for (const row of rows) {
    const docs = candidates.get(row.id) ?? [];
    if (docs.some(doc => repeated.get(doc) > 1)) conflicts.push(row.data.name);
    const removable = docs.filter(doc => repeated.get(doc) === 1);
    legacy += removable.length;
    const archived = env.repairPrivateAttacks ? removable.map(doc => ({
      uuid: doc.uuid, data: doc.toObject(), doc
    })) : [];
    removals.push(...archived);
    const noteKey = JSON.stringify([row.id, "private-attack"]);
    notes.push({
      id: "gap-attack-" + (await env.digest(new TextEncoder().encode(noteKey))).slice(0, 24),
      title: row.data.name, body: attackText(row.data), type: "secret", status: "open",
      gapAttack: JSON.stringify({sourceId: row.id, visibility: "gm-private",
        reviewRequired: row.definition?.importPolicy?.gmReviewBeforeBinding === true,
        structured: row.definition?.visibility === "gm-private" &&
          Array.isArray(row.definition.attackMechanics?.weaponQualities), profile: row.data,
        ...(row.protectedFixed ? {protectedFixed: row.protectedFixed} : {})}),
      gapAttackArchive: archived.map(({uuid, data}) => ({uuid, data}))
    });
  }
  if (!notes.length) return {repaired, legacy, conflicts};
  if (!env.canWrite() || !env.writeAttackReferences) throw Error("Private Vault is required to store protected attacks.");
  await env.writeAttackReferences(actor, notes);
  for (const {doc, data} of removals) {
    if (!env.canWrite()) throw Error("GM access changed.");
    if (JSON.stringify(doc.toObject()) !== JSON.stringify(data)) {
      conflicts.push(doc.name);
      continue;
    }
    await doc.delete();
    repaired++;
  }
  return {repaired, legacy, conflicts: [...new Set(conflicts)]};
}
