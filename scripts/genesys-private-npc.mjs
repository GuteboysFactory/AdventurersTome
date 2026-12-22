import {viewGapCharacterProfile} from "./gap-character-profiles.mjs";

const sections = new Set(["talents", "abilities", "gmInstructions", "characterProfile"]);
const unavailable = () => ({status: "unavailable"});

export function createGenesysPrivateNpc({vault, session, resolveActor, watch}) {
  let suspended = false;
  const allowed = () => !suspended && session() !== null && vault()?.allowed() === true;

  return Object.freeze({
    version: 1,
    async read(ref, section) {
      try {
        if (!allowed() || !sections.has(section)) return unavailable();
        const owner = session();
        const store = vault();
        const actor = await resolveActor(ref);
        if (!allowed() || session() !== owner || vault() !== store) return unavailable();
        if (!actor) return {status: "not-found"};
        if (section === "characterProfile") {
          const entries = viewGapCharacterProfile(store, actor).filter(row => !row.isCandidate)
            .map(({fieldKey, title, text}) => ({fieldKey, title, text}));
          if (!allowed() || session() !== owner || vault() !== store) return unavailable();
          return {status: "ok", actorUuid: actor.uuid, entries};
        }
        const entries = [];
        for (const note of store.notes(actor)) {
          if (section === "gmInstructions" && note.gapTrueblood?.kind === "reference" && typeof note.gapTrueblood.sourceId === "string") {
            entries.push({assignmentId:note.id, definitionId:note.gapTrueblood.sourceId,
              title:note.title, text:note.body, use:"gm-reference"});
            continue;
          }
          const attack = section === "gmInstructions" && typeof note.gapAttack === "string";
          if (!attack && typeof note.gapTalent !== "string") continue;
          let metadata;
          try { metadata = JSON.parse(attack ? note.gapAttack : note.gapTalent); }
          catch { continue; }
          if (attack && typeof metadata?.sourceId === "string") {
            entries.push({assignmentId: metadata.referenceOnly ? note.id : metadata.sourceId, definitionId: metadata.sourceId,
              title: note.title, text: note.body, use: "gm-reference"});
            continue;
          }
          if (metadata?.section !== section || typeof metadata.assignmentId !== "string" ||
            typeof metadata.sourceId !== "string" || !metadata.assignmentId || !metadata.sourceId) continue;
          entries.push({
            assignmentId: metadata.assignmentId,
            definitionId: metadata.sourceId,
            title: note.title,
            text: note.body,
            ...(Number.isInteger(metadata.rank) ? {rank: metadata.rank} : {}),
            ...(typeof metadata.enabled === "boolean" ? {enabled: metadata.enabled} : {}),
            use: section === "gmInstructions" ? "gm-reference" : "manual-review"
          });
        }
        if (!allowed() || session() !== owner || vault() !== store) return unavailable();
        return {status: "ok", actorUuid: actor.uuid, entries};
      } catch {
        return unavailable();
      }
    },
    subscribe(onInvalidate) {
      let owner = session();
      if (typeof onInvalidate !== "function" || owner === null) return () => {};
      return watch((event) => {
        if (event === "pagehide") suspended = true;
        if (event === "pageshow") suspended = false;
        const current = session();
        if (owner === null && current === null) return;
        owner = current;
        onInvalidate();
      });
    }
  });
}
