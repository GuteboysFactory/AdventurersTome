import {protectedAttackGrant} from "./gap-protected-combat.mjs";

const fields = ["actorUuid", "attackId", "targetUuid", "sceneId", "encounter", "turn", "range", "mode", "commandId"];
const modes = new Set(["public", "details", "secret"]);
const ranges = ["engaged", "short", "medium", "long", "extreme"];
const skills = new Set(["melee", "melee-heavy", "melee-light", "brawl", "ranged", "ranged-light", "ranged-heavy", "gunnery"]);
const unavailable = () => ({status: "unavailable"});
const id = value => typeof value === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
const within = (value, max) => Number.isSafeInteger(value) && value >= 0 && value <= max;

function readRequest(input) {
  if (!input || Object.keys(input).length !== fields.length || !fields.every(
    key => Object.hasOwn(input, key) && typeof input[key] === "string" && input[key].trim()
  )) return null;
  const request = Object.fromEntries(fields.map(key => [key, input[key]]));
  if (!modes.has(request.mode) || !ranges.includes(request.range)) return null;
  return Object.freeze(request);
}

function storedProfile(notes, attackId, range) {
  let match;
  for (const note of notes) {
    if (typeof note.gapAttack !== "string") continue;
    let record;
    try { record = JSON.parse(note.gapAttack); } catch { continue; }
    if (record?.sourceId !== attackId) continue;
    if (match || record.visibility !== "gm-private" || record.structured !== true ||
        typeof record.reviewRequired !== "boolean" ||
        (record.reviewRequired && note.gapAttackApproval !== note.gapAttack)) return null;
    match = record.profile;
    if (!match) return null;
  }
  if (!match || match.id !== attackId) return null;
  const name = typeof match.name === "string" ? match.name.trim() : "";
  const skillId = String(match.skill ?? "").trim().toLowerCase().replace(/\s+/g, "-");
  const maximumRange = String(match.range ?? "").trim().toLowerCase();
  if (!name || !skills.has(skillId) || !ranges.includes(maximumRange) || ranges.indexOf(range) > ranges.indexOf(maximumRange) ||
    !within(match.damage, 100) || !within(match.critical, 10) || !Array.isArray(match.qualities) || match.qualities.length > 30) return null;
  const qualities = [];
  const used = new Set();
  for (const quality of match.qualities) {
    if (!id(quality?.id) || !within(quality.rank, 100) || used.has(quality.id)) return null;
    used.add(quality.id);
    qualities.push({id: quality.id, rank: quality.rank});
  }
  return {name, visibility: "gm-private", damageMode: "fixed", damage: match.damage,
    critical: match.critical, skillId, range: maximumRange, qualities};
}

export function createGenesysPrivateAttack({session, vault, context, version = 1, seen = new Set()}) {
  const resolveGrant = version === 2 ? protectedAttackGrant : (notes, request) => {
    const profile = storedProfile(notes, request.attackId, request.range);
    return profile ? {payload: {profile}} : null;
  };
  const grants = new Map();
  let suspended = false;
  const available = () => !suspended && session() !== null && vault()?.allowed() === true;

  const api = Object.freeze({
    version,
    async authorize(input) {
      try {
        if (!available()) return unavailable();
        const owner = session(), store = vault(), request = readRequest(input);
        if (!request || seen.has(request.commandId) || (version === 2 &&
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(request.commandId))) return unavailable();
        seen.add(request.commandId);
        const current = context(request);
        if (!current) return unavailable();
        const result = resolveGrant(store.notes(current.vaultActor), request, current);
        if (!result || !available() || session() !== owner || vault() !== store) return unavailable();
        grants.set(request.commandId, {owner, store, request, context: current, profileKey: JSON.stringify(result)});
        const {actorUuid, attackId, mode, commandId} = request;
        return {status: "ok", actorUuid, attackId, mode, commandId, ...result.payload};
      } catch {
        return unavailable();
      }
    },
    valid(commandId) {
      const grant = grants.get(commandId);
      if (!grant) return false;
      try {
        if (available() && session() === grant.owner && vault() === grant.store) {
          const current = context(grant.request);
          if (current && current.stamp === grant.context.stamp &&
            current.vaultActor === grant.context.vaultActor && current.actor === grant.context.actor &&
            current.target === grant.context.target) {
            const result = resolveGrant(grant.store.notes(current.vaultActor), grant.request, current);
            if (result && JSON.stringify(result) === grant.profileKey) return true;
          }
        }
      } catch {
        // A disappearing scene, actor, or Vault revokes the grant.
      }
      grants.delete(commandId);
      return false;
    }
  });
  return {
    api, available,
    invalidate(event) {
      if (event === "pagehide") suspended = true;
      if (event === "pageshow") suspended = false;
      grants.clear();
    }
  };
}
