import {createGenesysPrivateNpc} from "./genesys-private-npc.mjs";
import {createGenesysPrivateAttack} from "./genesys-private-attack.mjs";

globalThis.ATTestAI.assertEnabled();
const ATGR_ADAPTER_ID = "genesys-vtt-runtime-registry";
const ATGR_MODULE = "adventurers-tome";
const ATGR_ATTACK_TEST = "genesysPrivateAttackQa";

function atGrEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function atGrPlain(value) {
  const host = document.createElement("div");
  host.innerHTML = String(value || "");
  return String(host.textContent || "").replace(/\s+/g, " ").trim();
}

function atGrTalentRow(source) {
  if (String(game.system?.id || "") !== "genesys-vtt") return null;
  if (String(source?.documentName || "") !== "Item" || String(source?.type || "") !== "talent") return null;
  const sourceId = String(source?.system?.sourceId || "").trim();
  if (!sourceId) return null;
  let rows = [];
  try { rows = game.genesysContent?.getContent?.("talents") ?? []; } catch (_err) { rows = []; }
  return rows.find((row) => String(row?.id || "") === sourceId || String(row?.sourceId || "") === sourceId) || null;
}

function atGrRegistry() {
  const earlyBridge = globalThis.AdventurersTomeSystemAdapters;
  if (earlyBridge?.register) return earlyBridge;

  const moduleRegistry = globalThis.ATTestAI.modules?.get?.("adventurers-tome")?.api?.adapters;
  return moduleRegistry?.register ? moduleRegistry : null;
}

function atGrRegister() {
  const registry = atGrRegistry();
  if (!registry?.register) return false;
  if (registry.list?.().includes(ATGR_ADAPTER_ID)) return true;

  registry.register({
    id: ATGR_ADAPTER_ID,
    label: "Genesys VTT Talent Registry",
    apiVersion: 1,
    systemId: "genesys-vtt",
    priority: 50,
    documentTypes: ["Item"],
    sourceTypes: ["talent"],
    capabilities: ["enrich"],
    matches: ({ source, systemId }) => systemId === "genesys-vtt" && String(source?.documentName || "") === "Item" && String(source?.type || "") === "talent",
    enrich: ({ source }) => {
      const row = atGrTalentRow(source);
      if (!row) return { bodyHtml: "", summary: "", facts: [] };

      const rulesSummary = atGrPlain(row.rulesSummary || row.description || "");
      const sourceReference = atGrPlain(row.sourceReference || "");
      const authority = atGrPlain(row.metadata?.rulesSummaryAuthority || "");
      const body = [];

      if (rulesSummary) body.push(`<p>${atGrEscape(rulesSummary)}</p>`);
      if (sourceReference) body.push(`<p><em>Reference: ${atGrEscape(sourceReference)}</em></p>`);
      if (authority) body.push(`<p><small>${atGrEscape(authority)}</small></p>`);

      return {
        bodyHtml: body.join(""),
        summary: rulesSummary.slice(0, 360),
        facts: []
      };
    }
  });
  return true;
}

if (!atGrRegister()) {
  Hooks.once("ready", () => { atGrRegister(); });
}

Hooks.on("adventurersTomeAdapterRegistered", () => {
  if (!atGrRegistry()?.list?.().includes(ATGR_ADAPTER_ID)) atGrRegister();
});


function atGrRelationshipsProvider() {
  if (game.system?.id !== "genesys-vtt") return null;
  const provider = game.genesysVTT?.relationships;
  if (provider?.version !== undefined && provider.version !== 1) return null;
  return typeof provider?.listRelationships === "function" && typeof provider?.openRelationship === "function"
    ? provider : null;
}

function atGrWorldActor(uuid, api) {
  const match = typeof uuid === "string" && /^Actor\.([^.]+)$/.exec(uuid);
  const actor = match ? game.actors?.get(match[1]) : null;
  return actor && actor.uuid === uuid && api.canView(actor) ? actor : null;
}

function atGrRelationText(value) {
  return typeof value === "string" ? value.trim() : "";
}

async function atGrListRelationships(uuid, api) {
  const provider = atGrRelationshipsProvider();
  if (!provider || !atGrWorldActor(uuid, api)) return [];
  let rows;
  try { rows = await provider.listRelationships(uuid); }
  catch { return []; }
  if (!Array.isArray(rows) || provider !== atGrRelationshipsProvider() || !atGrWorldActor(uuid, api)) return [];

  const unique = new Map();
  for (const row of rows) {
    const id = atGrRelationText(row?.id);
    const name = atGrRelationText(row?.name);
    const visibility = atGrRelationText(row?.visibility);
    if (!id || !name || unique.has(id) || (visibility === "gm" && !game.user?.isGM)) continue;
    const target = atGrWorldActor(row.actorUuid, api);
    unique.set(id, {
      id, name, portrait: atGrRelationText(row.portrait), type: atGrRelationText(row.type),
      subtype: atGrRelationText(row.subtype), attitude: atGrRelationText(row.attitude),
      trust: Number.isFinite(row.trust) ? row.trust : atGrRelationText(row.trust),
      lifeStatus: atGrRelationText(row.lifeStatus), lastKnownLocation: atGrRelationText(row.lastKnownLocation),
      description: atGrRelationText(row.description),
      history: Array.isArray(row.history) ? row.history.map(entry => ({
        summary: atGrRelationText(entry?.summary), date: atGrRelationText(entry?.date)
      })).filter(entry => entry.summary) : [],
      visibility,
      revision: Number.isInteger(row.revision) ? row.revision : atGrRelationText(row.revision),
      targetActorId: target?.id ?? null
    });
  }
  return [...unique.values()];
}

function atGrPrivateNpcActor(ref, vault) {
  const match = typeof ref?.actorUuid === "string" && /^Actor\.([^.]+)$/.exec(ref.actorUuid);
  if (match) {
    const actor = game.actors?.get(match[1]);
    return ["minion", "rival", "nemesis"].includes(actor?.system?.role) && actor.uuid === ref.actorUuid ? actor : null;
  }
  if (typeof ref?.packId !== "string" || !ref.packId || typeof ref.sourceId !== "string" || !ref.sourceId) return null;
  const key = JSON.stringify([ref.packId, ref.sourceId, "actor"]);
  const matches = (game.actors?.contents ?? []).filter(actor =>
    actor.getFlag("adventurers-tome", "gapDocument")?.key === key);
  if (matches.length) return matches.length === 1 ? matches[0] : null;
  if (!vault?.allowed()) return null;
  const marker = game.journal?.find(document => document.getFlag(ATGR_MODULE, "gapAdventure")?.id === ref.packId);
  const privateRows = marker ? vault.notes(marker).filter(note => note.gapTrueblood?.kind === "actor" &&
    note.gapTrueblood.packId === ref.packId && note.gapTrueblood.sourceId === ref.sourceId) : [];
  if (privateRows.length) return privateRows.length === 1 ? atGrPrivateNpcActor({actorUuid: privateRows[0].gapTrueblood.actorUuid}) : null;
  return import("./gap-rc14-actors.mjs").then(async ({rc14ActorId}) => {
    const id = await rc14ActorId(ref.packId,ref.sourceId,AdventurersTomeMigrationCore.digest);
    if (!vault.allowed()) return null;
    const actor = atGrPrivateNpcActor({actorUuid:"Actor." + id});
    if (!actor?.getFlag(ATGR_MODULE,"gapStandardReference")) return null;
    return vault.notes(actor).some(note => note.gapCharacterProfile?.packId === ref.packId &&
      note.gapCharacterProfile.actorId === ref.sourceId) ? actor : null;
  });
}

function atGrWatchPrivateNpc(invalidate) {
  const hooks = ["adventurersTomePrivateNotesChanged", "adventurersTomeVaultContentChanged", "adventurersTomeVaultLockChanged",
    "updateUser", "deleteUser", "updateWorld", "updateActor", "deleteActor"];
  const listeners = hooks.map(hook => [hook, Hooks.on(hook, () => invalidate(hook))]);
  const pagehide = () => invalidate("pagehide");
  const pageshow = () => invalidate("pageshow");
  window.addEventListener("pagehide", pagehide);
  window.addEventListener("pageshow", pageshow);
  return () => {
    for (const [hook, id] of listeners) Hooks.off(hook, id);
    window.removeEventListener("pagehide", pagehide);
    window.removeEventListener("pageshow", pageshow);
  };
}

function atGrAttackSession() {
  const module = game.modules?.get(ATGR_MODULE);
  if (game.system?.id !== "genesys-vtt" || !game.world?.id || !game.user?.id || !game.user.isGM ||
    game.users?.activeGM?.id !== game.user.id || !module?.active || !/-qa\./.test(module.version ?? "") ||
    !game.genesysVtt?.initiative || game.settings?.get(ATGR_MODULE, ATGR_ATTACK_TEST) !== true) return null;
  return JSON.stringify([game.world.id, game.user.id]);
}

function atGrAttackV2Session() {
  const version = /^0\.1\.(\d+)(?:-qa\.\d+)?$/.exec(game.system?.version ?? "");
  const initiative = game.genesysVtt?.initiative;
  if (!version || Number(version[1]) < 2050 || typeof initiative?.sceneState !== "function" ||
      typeof initiative.resolveActorRef !== "function") return null;
  return game.settings?.get("genesys-vtt", "pilot45") === true ? atGrAttackSession() : null;
}

function atGrAttackContext(request, version = 1) {
  const scene = globalThis.canvas?.scene;
  const initiative = game.genesysVtt?.initiative;
  if (!scene || scene.id !== request.sceneId || !initiative ||
    scene.getFlag("genesys-vtt", "ruleEncounterId") !== request.encounter) return null;
  const state = initiative.sceneState(scene);
  if (state?.status !== "active" || state.roundPhase === "end-round" || !state.activeActorRef) return null;
  const actor = initiative.resolveActorRef(state.activeActorRef);
  const target = initiative.resolveActorRef(request.targetUuid);
  const roles = ["minion", "rival", "nemesis"];
  const targetRoles = version === 2 ? ["pc", ...roles] : ["pc"];
  if (actor?.uuid !== state.activeActorRef ||
    target?.uuid !== request.targetUuid || actor === target ||
    [actor, target].some(doc => doc.isToken && doc.token?.parent?.id !== scene.id) ||
    !roles.includes(actor.system?.role) || !targetRoles.includes(target.system?.role) ||
    ![actor, target].every(doc => state.entries?.some(
      entry => entry.actorRef === doc.uuid && entry.encounterStatus === "active" && !entry.pendingRoll
    ))) return null;
  const vaultActor = actor.isToken ? actor.token?.baseActor ?? game.actors?.get(actor.token?.actorId) :
    game.actors?.get(actor.id);
  if (vaultActor?.uuid !== request.actorUuid ||
      (vaultActor.getFlag?.(ATGR_MODULE, "gapProtectedNpc") === true) !== (version === 2)) return null;
  if (version === 2) {
    const targetBase = target.isToken ? target.token?.baseActor ?? game.actors?.get(target.token?.actorId) : target;
    const turn = JSON.stringify([request.encounter, state.round, state.turnNumber, state.activeActivationId, state.activeActorRef]);
    if (!targetBase || [target, targetBase].some(doc => doc.getFlag?.(ATGR_MODULE, "gapProtectedNpc") === true) || request.turn !== turn ||
        [actor, target].some(doc => doc.isToken && scene.tokens?.get(doc.token?.id)?.actor !== doc)) return null;
  }
  return {actor, target, vaultActor, stamp: JSON.stringify([
    scene.id, request.encounter, state.round, state.turnNumber, state.activeActivationId, state.activeActorRef
  ])};
}

Hooks.once("init", () => {
  if (game.system?.id !== "genesys-vtt") return;
  game.settings.register(ATGR_MODULE, ATGR_ATTACK_TEST, {
    name: "Test private Genesys attacks",
    hint: "QA world copies only. Allows the active GM to authorize private attacks through the Genesys test adapter.",
    scope: "world", config: true, type: Boolean, default: false
  });
});

Hooks.on("adventurersTomeCoreApiReady", api => {
  if (game.system?.id !== "genesys-vtt") return;
  const privateNpc = createGenesysPrivateNpc({
    vault: () => api.privateVault,
    session: () => game.system?.id === "genesys-vtt" && game.world?.id && game.user?.id && game.user.isGM
      ? JSON.stringify([game.world.id, game.user.id]) : null,
    resolveActor: ref => atGrPrivateNpcActor(ref, api.privateVault),
    watch: atGrWatchPrivateNpc
  });
  const seen = new Set();
  const privateAttack = createGenesysPrivateAttack({
    vault: () => api.privateVault, session: atGrAttackSession, context: atGrAttackContext, seen
  });
  const privateAttackV2 = createGenesysPrivateAttack({
    vault: () => api.privateVault, session: atGrAttackV2Session, context: request => atGrAttackContext(request, 2), version: 2, seen
  });
  const invalidateAttacks = reason => {
    privateAttack.invalidate(reason);
    privateAttackV2.invalidate(reason);
  };
  for (const hook of ["adventurersTomePrivateNotesChanged", "adventurersTomeVaultContentChanged",
    "adventurersTomeVaultLockChanged", "updateUser", "deleteUser", "userConnected", "updateWorld", "canvasTearDown", "closeGame"]) {
    Hooks.on(hook, () => invalidateAttacks(hook));
  }
  Hooks.on("updateSetting", setting => {
    if ([ATGR_MODULE + "." + ATGR_ATTACK_TEST, "genesys-vtt.pilot45"].includes(setting?.key)) invalidateAttacks("updateSetting");
  });
  globalThis.addEventListener?.("pagehide", () => invalidateAttacks("pagehide"));
  globalThis.addEventListener?.("pageshow", () => invalidateAttacks("pageshow"));
  api.genesys = Object.freeze({
    version: 1,
    privateNpc,
    privateAttack: privateAttack.api,
    privateAttackV2: privateAttackV2.api,
    hasCapability(name) {
      switch (name) {
        case "relationships": return Boolean(atGrRelationshipsProvider());
        case "privateNpcV1":
        case "privateCharacterProfileV2": return true;
        case "privateAttackV1": return privateAttack.available();
        case "privateAttackV2": return privateAttackV2.available();
        case "adversaryForge": return api.genesysAdversaries?.canOpen() === true;
        case "tokenBuilder":
        case "portrait": return typeof api.tokenBuilder?.open === "function";
        case "diceVisualization": return api.diceTable?.isVisualizationEnabled?.() === true;
        case "profileNavigation": return typeof api.openRef === "function";
        default: return false;
      }
    },
    listRelationships: actorUuid => atGrListRelationships(actorUuid, api),
    async openRelationship(actorUuid, relationshipId) {
      const provider = atGrRelationshipsProvider();
      if (!provider || typeof relationshipId !== "string") return false;
      const rows = await atGrListRelationships(actorUuid, api);
      if (provider !== atGrRelationshipsProvider() || !rows.some(row => row.id === relationshipId)) return false;
      try { return (await provider.openRelationship(actorUuid, relationshipId)) !== false; }
      catch { return false; }
    },
    async openProfile(actorUuid) {
      const actor = atGrWorldActor(actorUuid, api);
      return actor ? api.openRef(api.refForDocument(actor)) : false;
    }
  });
});
