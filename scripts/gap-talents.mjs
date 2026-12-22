function referenceId(reference) {
  return typeof reference === "string" ? reference : reference?.talentId ?? reference?.sourceId ?? reference?.id;
}

function publiclyClassified(value) {
  return value === "public" || value === "player-public";
}

export function planGapTalents(actor, catalog, nativeTalents = new Map()) {
  const assignments = new Map();
  const abilities = Array.isArray(actor.abilities) ? actor.abilities : [];
  for (const reference of [...(actor.talentRefs ?? []), ...abilities.flatMap(ability =>
    [ability.talentId, ability.mechanicsRef?.talentId]), ...(actor.talents ?? []), ...(catalog.assignments.get(actor.id) ?? [])]) {
    const id = referenceId(reference);
    if (typeof id !== "string" || !id.trim()) continue;
    assignments.set(id, {...assignments.get(id), ...(typeof reference === "object" ? reference : {})});
  }
  const items = [], references = [], missing = [];
  let protectedTalents = 0;
  for (const [id, assignment] of assignments) {
    const custom = catalog.definitions.get(id);
    const native = nativeTalents.get(id);
    if (!custom && !native) {
      missing.push(id);
      continue;
    }
    const source = custom?.system ?? native ?? {};
    const name = custom?.name ?? custom?.title ?? native?.label ?? native?.name ?? id;
    const narrative = custom?.mechanicalCategory === "GM Reference" ||
      ["encounter-profile", "narrative-guidance", "social-guidance"].includes(custom?.engineContract?.kind);
    const shareable = publiclyClassified(assignment.assignmentVisibility ?? assignment.visibility ?? actor.visibility)
      && (!assignment.visibility || publiclyClassified(assignment.visibility))
      && (!assignment.definitionVisibility || publiclyClassified(assignment.definitionVisibility))
      && assignment.storageIntent !== "tome-private-vault"
      && (!custom || (publiclyClassified(custom.visibility) &&
        (!custom.definitionVisibility || publiclyClassified(custom.definitionVisibility)) &&
        custom.importableAsItem !== false && custom.storageIntent !== "tome-private-vault"));
    const rank = assignment.rank ?? source.rank ?? 1;
    const tier = source.tier ?? 1;
    const item = {name, type: "talent", system: {
      sourceId: id,
      sourceType: custom ? "gap-custom" : source.sourceType || "content-pack",
      tier: Number.isInteger(tier) && tier >= 1 && tier <= 5 ? tier : 1,
      ranked: source.ranked === true || rank > 1,
      rank: Number.isInteger(rank) && rank >= 1 && rank <= 99 ? rank : 1,
      activation: typeof source.activation === "string" ? source.activation : "passive",
      enabled: assignment.enabled ?? source.enabled ?? true,
      tags: (Array.isArray(source.tags) ? source.tags : []).filter(tag => typeof tag === "string"),
      rules: !custom && Array.isArray(source.rules) ? source.rules : [],
      notes: custom ? "" : source.notes ?? source.description ?? ""
    }};
    if (!narrative && shareable) items.push(item);
    else if (!narrative) protectedTalents++;
    if (custom || !shareable) {
      const notes = source.notes || custom?.sourceAbility?.effectBrief || "";
      const ability = Number.isInteger(assignment.sourceAbilityIndex) || abilities.some(row =>
        (row.talentId ?? row.mechanicsRef?.talentId) === id);
      const section = narrative ? "gmInstructions" : ability ? "abilities" : "talents";
      references.push({id, name, notes: typeof notes === "string" ? notes : "",
        ...(!shareable || narrative ? {
          assignmentId: assignment.id ?? actor.id + ":" + id, section, rank: item.system.rank, enabled: item.system.enabled
        } : {}),
        ...(narrative ? {} : {item}), eventRules: custom?.mechanicalSpecification?.eventRules ?? []});
    }
  }
  for (const ability of abilities) {
    const id = ability.talentId ?? ability.mechanicsRef?.talentId;
    if (catalog.definitions.has(id)) continue;
    const notes = ability.effect ?? ability.description;
    if (!ability.name || !notes) continue;
    const sourceId = ability.id ?? actor.id + ":" + ability.name;
    references.push({id: sourceId, assignmentId: sourceId, section: "abilities", name: ability.name,
      notes: typeof notes === "string" ? notes : JSON.stringify(notes)});
  }
  return {items, references, missing, protectedTalents};
}

export async function embedGapTalents(actor, plan, env) {
  if (!plan.items.length) return {created:0, blocked:false};
  if (!env.canWrite() || !env.isPrivateDocument?.(actor)) return {created:0, blocked:true};
  const owned = new Set((actor.items?.contents ?? actor.items ?? [])
    .filter(item => item.type === "talent").map(item => item.system.sourceId));
  const additions = await Promise.all(plan.items.filter(item => !owned.has(item.system.sourceId)).map(async item => ({
    ...item, _id: (await env.digest(new TextEncoder().encode(JSON.stringify(["gap-talent", item.system.sourceId])))).slice(0, 16)
  })));
  if (!additions.length) return {created:0, blocked:false};
  if (!env.canWrite() || !env.isPrivateDocument?.(actor)) return {created:0, blocked:true};
  const created = await actor.createEmbeddedDocuments("Item", additions, {keepId: true});
  return {created:created.length, blocked:false};
}

export async function saveGapTalentReferences(source, references, env) {
  if (!references.length) return;
  if (!env.canWrite() || !env.writeTalentReferences) throw Error("GAP talent references require the Private Vault.");
  await env.writeTalentReferences(source, await gapTalentReferenceNotes(references, env.digest));
}

export async function gapTalentReferenceNotes(references, digest) {
  return Promise.all(references.map(async reference => ({
    id: "gap-talent-" + (await digest(new TextEncoder().encode(reference.id))).slice(0, 24),
    title: reference.name, body: reference.notes, type: "reminder", status: "open",
    gapTalent: JSON.stringify({sourceId: reference.id, assignmentId: reference.assignmentId, section: reference.section,
      rank: reference.rank, enabled: reference.enabled, item: reference.item, eventRules: reference.eventRules ?? []})
  })));
}
