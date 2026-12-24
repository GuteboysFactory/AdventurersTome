globalThis.ATTestAI.assertEnabled();
const MODULE_ID = "adventurers-tome";
const DOCK_ID = "adventurers-tome-gm-dock";
const POSITION_SETTING = "gmDockPosition";
const PIN_SETTING = "gmDockPinnedContext";
const GENESYS_FOLD_SETTING = "genesysDockFolded";
const GENESYS_ACTIONS_ID = "at-gmd-genesys-actions";

let dock = null;
let genesysDock = null;
let genesysDockObserver;
let genesysDockResize;
let genesysDockFrame;
let panel = "";
let lastFoundryUuid = "";
let refreshTimer = null;
let hostedProviderRegistered = false;
let hostedProviderHostId = "";
let hostedProviderHost = null;
let hostedCaptureExpanded = false;
let hostedCaptureDraft = { title:"", body:"", type:"reminder", target:"" };
let adapterDockSyncTimer = null;
let adapterDockSignature = "";
const adapterDockActionIds = new Set();
const extraActions = new Map();

const api = () => globalThis.ATTestAI.modules.get(MODULE_ID)?.api || {};
const esc = (v) => String(v ?? "").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;");
const parse = (v, fallback=null) => { try { return JSON.parse(String(v || "")); } catch (_e) { return fallback; } };
const clamp = (n,min,max) => Math.min(Math.max(Number(n)||0,min),Math.max(min,max));

function resolveUuid(uuid) {
  const key = String(uuid || "").trim();
  if (!key) return null;
  const fromRegistry = api().universalDocuments?.resolve?.(key);
  if (fromRegistry) return fromRegistry;
  try { return typeof fromUuidSync === "function" ? fromUuidSync(key) : null; }
  catch (_e) { return null; }
}

function refContext(document, source="foundry") {
  if (!document?.uuid) return null;
  return {
    uuid: String(document.uuid),
    refKey: String(api().refForDocument?.(document) || ""),
    name: String(document.name || document.parent?.name || "Untitled"),
    documentName: String(document.documentName || "Document"),
    source,
    document
  };
}

function currentContext() {
  const pinnedUuid = String(globalThis.ATTestAI.settings.get(MODULE_ID, PIN_SETTING) || "");
  const pinned = resolveUuid(pinnedUuid);
  if (pinned) return refContext(pinned, "pinned");

  const tome = api().currentContext?.();
  if (tome?.uuid) {
    const document = resolveUuid(tome.uuid);
    if (document) return refContext(document, "tome");
  }

  const foundryDocument = resolveUuid(lastFoundryUuid);
  if (foundryDocument) return refContext(foundryDocument, "foundry");

  const scene = canvas?.scene || game.scenes?.current;
  if (scene) return refContext(scene, "scene");

  return { uuid:"", refKey:"", name:String(game.world?.title || "Campaign"), documentName:"Campaign", source:"campaign", document:null };
}

function iconFor(type) {
  return ({Actor:"fa-user",Item:"fa-sack",JournalEntry:"fa-book-open",JournalEntryPage:"fa-file-lines",Scene:"fa-map",Folder:"fa-folder"})[type] || "fa-earth-europe";
}

function labelFor(type) {
  return ({Actor:"Actor",Item:"Item",JournalEntry:"Journal",JournalEntryPage:"Journal Page",Scene:"Scene",Folder:"Folder",Campaign:"Campaign"})[type] || "Context";
}

function queueCount() {
  try { return Number(api().getRevealQueue?.()?.queuedCount || 0); } catch (_e) { return 0; }
}

function nextSession() {
  try { return Number(api().getGmNextSession?.() || 0); } catch (_e) { return 0; }
}

function vaultCount(ctx) {
  if (!ctx.document?.uuid) return 0;
  try { return Number(api().contextualPrivateVault?.getSummary?.(ctx.document)?.noteCount || 0); } catch (_e) { return 0; }
}

function recentRows() {
  const refs = Array.isArray(api().getRecentItems?.()) ? api().getRecentItems() : [];
  return refs.slice(0,8).map((ref) => api().getRefMeta?.(ref)).filter(Boolean);
}

function visibleExtraActions(ctx) {
  return [...extraActions.values()]
    .filter((config) => {
      try { return typeof config.visible === "function" ? config.visible(ctx) !== false : true; }
      catch (_error) { return false; }
    })
    .sort((a, b) => Number(a.order ?? 100) - Number(b.order ?? 100) || String(a.title || a.id).localeCompare(String(b.title || b.id)))
    .map(row => typeof row.pressed === "function" ? {...row,pressed:row.pressed()} : row);
}

function clearAdapterDockActions() {
  let changed = false;
  for (const id of adapterDockActionIds) changed = extraActions.delete(id) || changed;
  adapterDockActionIds.clear();
  if (adapterDockSignature) changed = true;
  adapterDockSignature = "";
  return changed;
}

async function syncAdapterDockActions() {
  if (!game.user?.isGM) return false;
  const adapters = api().adapters;
  if (typeof adapters?.actions !== "function" || typeof adapters?.invokeAction !== "function") {
    const changed = clearAdapterDockActions();
    if (changed) scheduleRefresh(false);
    return changed;
  }

  const ctx = currentContext();
  let descriptors = [];
  try {
    descriptors = await adapters.actions(ctx.document || null, {
      surface:"gm-dock",
      context:{ uuid:ctx.uuid, refKey:ctx.refKey, name:ctx.name, documentName:ctx.documentName, source:ctx.source }
    });
  } catch (error) {
    console.warn("Adventurer's Tome | Adapter Dock action discovery failed safely", error);
    return false;
  }

  const normalized = (Array.isArray(descriptors) ? descriptors : [])
    .filter((row) => row?.key && row?.label)
    .map((row) => ({
      key:String(row.key),
      id:`adapter:${String(row.key)}`,
      title:String(row.label),
      detail:String(row.detail || ""),
      icon:String(row.icon || "fa-wand-magic-sparkles"),
      order:Number.isFinite(Number(row.order)) ? Number(row.order) : 100,
      disabled:row.disabled === true,
      group:String(row.group || "system")
    }));

  const signature = JSON.stringify(normalized.map(({key,title,detail,icon,order,disabled,group}) => ({key,title,detail,icon,order,disabled,group})));
  if (signature === adapterDockSignature) return false;

  clearAdapterDockActions();
  adapterDockSignature = signature;

  for (const row of normalized) {
    const id = row.id;
    adapterDockActionIds.add(id);
    extraActions.set(id, {
      id,
      title:row.title,
      detail:row.detail,
      icon:row.icon,
      order:row.order,
      disabled:row.disabled,
      group:row.group,
      adapterActionKey:row.key,
      handler:async ({ context }) => {
        const live = currentContext();
        return adapters.invokeAction(row.key, {
          source:live.document || context?.document || null,
          surface:"gm-dock",
          context:{
            uuid:live.uuid,
            refKey:live.refKey,
            name:live.name,
            documentName:live.documentName,
            source:live.source
          }
        });
      }
    });
  }

  scheduleRefresh(false);
  return true;
}

function scheduleAdapterDockSync() {
  clearTimeout(adapterDockSyncTimer);
  adapterDockSyncTimer = setTimeout(() => {
    adapterDockSyncTimer = null;
    syncAdapterDockActions().catch((error) => console.warn("Adventurer's Tome | Adapter Dock sync failed safely", error));
  }, 90);
}

function activeDockHost() {
  const host = globalThis.GuteboysFactory?.gmDockHost;
  if (!host || host.id === MODULE_ID) return null;
  if (host.contract !== "gbf-gm-dock-host" || Number(host.version || 0) < 1) return null;
  if (typeof host.registerProvider !== "function") return null;
  return host;
}

function richDockHost() {
  const host = activeDockHost();
  return host && Number(host.version || 0) >= 2 ? host : null;
}

function normalizedCaptureType(value) {
  const allowed = new Set(["reminder","prep","secret","clue","reveal","consequence","question","idea","scene"]);
  const type = String(value || "reminder").toLowerCase();
  return allowed.has(type) ? type : "reminder";
}

function resetHostedCaptureDraft() {
  hostedCaptureDraft = { title:"", body:"", type:"reminder", target:"" };
}

function captureTargetForContext(ctx) {
  return ctx.document?.uuid ? `uuid:${ctx.document.uuid}` : "inbox";
}

function resolveCaptureTarget(value) {
  const raw = String(value || "").trim();
  if (!raw.startsWith("uuid:")) return null;
  return resolveUuid(raw.slice(5));
}

async function healPinnedContext() {
  if (!game.user?.isGM) return false;
  const pinnedUuid = String(globalThis.ATTestAI.settings.get(MODULE_ID, PIN_SETTING) || "").trim();
  if (!pinnedUuid || resolveUuid(pinnedUuid)) return false;
  await globalThis.ATTestAI.settings.set(MODULE_ID, PIN_SETTING, "");
  return true;
}

async function handleDeletedContext(document) {
  if (!game.user?.isGM || !document?.uuid) return;
  const uuid = String(document.uuid);
  if (lastFoundryUuid === uuid) lastFoundryUuid = "";
  if (String(globalThis.ATTestAI.settings.get(MODULE_ID, PIN_SETTING) || "") === uuid) {
    await globalThis.ATTestAI.settings.set(MODULE_ID, PIN_SETTING, "");
  }
  if (String(hostedCaptureDraft.target || "") === `uuid:${uuid}`) {
    hostedCaptureDraft = { ...hostedCaptureDraft, target:"inbox" };
  }
  scheduleRefresh();
}

function removeStandaloneDock() {
  observeGenesysDock(null);
  document.getElementById(DOCK_ID)?.remove();
  dock = null;
  panel = "";
}

function clearHostedRegistration() {
  if (hostedProviderHost && hostedProviderRegistered) {
    try { hostedProviderHost.unregisterProvider?.(MODULE_ID); }
    catch (error) { console.warn("Adventurer's Tome | Could not unregister previous GM Dock host safely", error); }
  }
  hostedProviderRegistered = false;
  hostedProviderHostId = "";
  hostedProviderHost = null;
}

function hostedCaptureHtml(ctx) {
  const currentTarget = captureTargetForContext(ctx);
  let selectedTarget = String(hostedCaptureDraft.target || currentTarget);
  let selectedDocument = resolveCaptureTarget(selectedTarget);

  if (selectedTarget.startsWith("uuid:") && !selectedDocument) {
    selectedTarget = currentTarget;
    selectedDocument = resolveCaptureTarget(selectedTarget);
    hostedCaptureDraft = { ...hostedCaptureDraft, target:selectedTarget };
  }

  const targetOptions = [];
  if (ctx.document?.uuid) {
    targetOptions.push({
      value:currentTarget,
      label:`Current context · ${ctx.name}`
    });
  }
  if (selectedDocument?.uuid && selectedTarget !== currentTarget) {
    targetOptions.push({
      value:selectedTarget,
      label:`Captured context · ${selectedDocument.name || selectedDocument.documentName || "Document"}`
    });
  }
  targetOptions.push({ value:"inbox", label:"GM Quick Capture Inbox" });

  const type = normalizedCaptureType(hostedCaptureDraft.type);
  const typeOptions = [
    ["reminder","Reminder"],["prep","Prep"],["secret","Secret"],["clue","Clue"],["reveal","Reveal"],
    ["consequence","Consequence"],["question","Question"],["idea","Idea"],["scene","Scene"]
  ].map(([value,label]) => `<option value="${value}"${type === value ? " selected" : ""}>${label}</option>`).join("");

  return `<section class="at-gmd-hosted-capture${hostedCaptureExpanded ? " is-expanded" : ""}" data-at-hosted-capture-wrap>
    <button type="button" class="at-gmd-hosted-capture-toggle" data-at-hosted-capture-toggle aria-expanded="${hostedCaptureExpanded ? "true" : "false"}">
      <i class="fa-solid fa-bolt"></i>
      <span><strong>Quick Capture</strong><small>Capture now. Organize later.</small></span>
      <i class="fa-solid ${hostedCaptureExpanded ? "fa-minus" : "fa-plus"}" data-at-hosted-capture-toggle-icon></i>
    </button>
    <form data-at-hosted-capture${hostedCaptureExpanded ? "" : " hidden"}>
      <label>Title<input type="text" name="title" value="${esc(hostedCaptureDraft.title)}" placeholder="Reminder, clue, idea..."></label>
      <label>Private GM note<textarea name="body" rows="3" placeholder="Capture it now; sort it later.">${esc(hostedCaptureDraft.body)}</textarea></label>
      <div class="at-gmd-hosted-capture-fields">
        <label>Type
          <select name="type" aria-label="Capture type">${typeOptions}</select>
        </label>
        <label>Save to
          <select name="target" aria-label="Capture target">
            ${targetOptions.map(option => `<option value="${esc(option.value)}"${selectedTarget === option.value ? " selected" : ""}>${esc(option.label)}</option>`).join("")}
          </select>
        </label>
      </div>
      <div class="at-gmd-hosted-capture-actions">
        <button type="submit" class="at-gmd-hosted-capture-save"><i class="fa-solid fa-floppy-disk"></i><span>Save Capture</span></button>
      </div>
    </form>
  </section>`;
}
function wireHostedCapture(root) {
  const wrap = root?.querySelector?.("[data-at-hosted-capture-wrap]");
  const toggle = wrap?.querySelector?.("[data-at-hosted-capture-toggle]");
  const form = wrap?.querySelector?.("[data-at-hosted-capture]");
  if (!wrap || !toggle || !form) return;

  const syncDraft = () => {
    const data = new FormData(form);
    hostedCaptureDraft = {
      title:String(data.get("title") || ""),
      body:String(data.get("body") || ""),
      type:normalizedCaptureType(data.get("type")),
      target:String(data.get("target") || "inbox")
    };
  };

  for (const control of form.querySelectorAll("input, textarea, select")) {
    control.addEventListener(control.tagName === "SELECT" ? "change" : "input", syncDraft);
  }

  toggle.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    hostedCaptureExpanded = !hostedCaptureExpanded;
    wrap.classList.toggle("is-expanded", hostedCaptureExpanded);
    form.hidden = !hostedCaptureExpanded;
    toggle.setAttribute("aria-expanded", hostedCaptureExpanded ? "true" : "false");
    const icon = toggle.querySelector("[data-at-hosted-capture-toggle-icon]");
    icon?.classList.toggle("fa-plus", !hostedCaptureExpanded);
    icon?.classList.toggle("fa-minus", hostedCaptureExpanded);
    if (hostedCaptureExpanded) requestAnimationFrame(() => form.querySelector('input[name="title"]')?.focus?.());
  });

  form.addEventListener("submit", async event => {
    event.preventDefault();
    event.stopPropagation();
    syncDraft();

    const title = String(hostedCaptureDraft.title || "").trim();
    const body = String(hostedCaptureDraft.body || "").trim();
    if (!title && !body) return ui.notifications.warn("Adventurer's Tome: Add a title or note before saving.");

    const type = normalizedCaptureType(hostedCaptureDraft.type);
    const target = String(hostedCaptureDraft.target || "inbox");
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;

    try {
      const targetDocument = resolveCaptureTarget(target);
      if (target.startsWith("uuid:")) {
        if (!targetDocument?.uuid) {
          ui.notifications.warn("Adventurer's Tome: The selected capture context no longer exists. Choose another target.");
          return;
        }
        const addNote = api().contextualPrivateVault?.addNote;
        if (typeof addNote !== "function") throw new Error("Contextual Private Vault capture API is unavailable.");
        await addNote(targetDocument, { title:title || "Quick Capture", body, type, status:"open" });
        ui.notifications.info(`Adventurer's Tome: Captured to ${targetDocument.name || "current context"}.`);
      } else {
        const result = await api().quickCapture?.({ title, body, type });
        ui.notifications.info(`Adventurer's Tome: Captured to ${result?.documentName || "GM Quick Capture Inbox"}.`);
      }
      resetHostedCaptureDraft();
      hostedCaptureExpanded = false;
      activeDockHost()?.refresh?.();
    } catch (error) {
      console.error("Adventurer's Tome | Hosted Quick Capture failed", error);
      ui.notifications.error("Adventurer's Tome: Quick Capture failed. See console.");
    } finally {
      if (button?.isConnected) button.disabled = false;
    }
  });
}
function hostedMenu() {
  const ctx = currentContext();
  const pinned = Boolean(ctx.uuid && String(globalThis.ATTestAI.settings.get(MODULE_ID,PIN_SETTING)||"") === ctx.uuid);
  const recents = recentRows().slice(0,3);
  const richHost = Boolean(richDockHost());
  const items = [
    {
      id:"context",
      label:ctx.name || "Current Context",
      detail:ctx.refKey ? `${labelFor(ctx.documentName)} · Open current Tome context` : `${labelFor(ctx.documentName)} · Foundry context`,
      icon:`fa-solid ${iconFor(ctx.documentName)}`,
      disabled:!ctx.refKey && !ctx.document,
      onClick:()=>handleAction("context")
    },
    {
      id:"pin",
      label:pinned ? "Unpin Context" : "Pin Context",
      detail:pinned ? "Return Dock context to normal navigation." : "Keep this context active while you work elsewhere.",
      icon:"fa-solid fa-thumbtack",
      disabled:!ctx.uuid,
      onClick:()=>handleAction("pin")
    },
    { separator:true, label:"Campaign tools" },
    {
      id:"vault",
      label:"Private Vault",
      detail:ctx.document?.uuid ? `Private GM context for ${ctx.name}` : "Open a canonical Foundry context first.",
      icon:"fa-solid fa-lock",
      badge:vaultCount(ctx),
      disabled:!ctx.document?.uuid,
      onClick:()=>handleAction("vault")
    },
    ...(!richHost ? [{
      id:"capture",
      label:"Quick Capture",
      detail:"Capture a private GM note without creating a parallel data model.",
      icon:"fa-solid fa-bolt",
      onClick:()=>api().openQuickCapture?.()
    }] : []),
    {
      id:"reveal",
      label:"Reveal Queue",
      detail:"Review queued campaign reveals and Show to Players.",
      icon:"fa-solid fa-eye",
      badge:queueCount(),
      onClick:()=>handleAction("reveal")
    },
    {
      id:"next",
      label:`Next Session${nextSession() ? ` · ${nextSession()}` : ""}`,
      detail:"Open the existing Tome GM Dashboard and session-prep workflow.",
      icon:"fa-solid fa-calendar-day",
      onClick:()=>handleAction("next")
    },
    ...(visibleExtraActions(ctx).length ? [
      { separator:true, label:"System actions" },
      ...visibleExtraActions(ctx).map((row) => ({
        id:row.id,
        label:row.pressed === true ? (row.title || row.id) + " (on)" : row.title || row.id,
        detail:row.detail || "Provided by the active system adapter.",
        icon:`fa-solid ${row.icon || "fa-wand-magic-sparkles"}`,
        disabled:row.disabled === true,
        onClick:()=>handleAction(row.id)
      }))
    ] : []),
    { separator:true, label:"Recent Tome context" },
    ...recents.map((row,index)=>({
      id:`recent-${index}`,
      label:row.name,
      detail:row.category || row.type || "Tome",
      icon:`fa-solid ${row.icon || "fa-book"}`,
      onClick:()=>api().openRef?.(row.refKey)
    })),
    ...(recentRows().length > 3 ? [{
      id:"recent-more",
      label:"More recent entries",
      detail:"Open Adventurer's Tome to continue browsing.",
      icon:"fa-solid fa-clock-rotate-left",
      onClick:()=>handleAction("tome")
    }] : [])
  ];

  return {
    title:"Adventurer's Tome",
    subtitle:"Campaign workspace",
    context:ctx?.name ? `Current: ${ctx.name}` : "",
    bodyHtml:richHost ? hostedCaptureHtml(ctx) : "",
    onRender:richHost ? (root)=>wireHostedCapture(root) : null,
    items,
    footer:richHost ? {
      id:"open-tome",
      label:"Open Adventurer's Tome",
      detail:"Full campaign workspace",
      icon:"fa-solid fa-book-open",
      onClick:()=>handleAction("tome")
    } : null
  };
}

function registerWithDockHost() {
  if (!game.user?.isGM) return false;
  const host = activeDockHost();

  if (!host) {
    clearHostedRegistration();
    return false;
  }

  if (hostedProviderHost && hostedProviderHost !== host) clearHostedRegistration();

  let hostReportsRegistered = null;
  if (typeof host.hasProvider === "function") {
    try { hostReportsRegistered = host.hasProvider(MODULE_ID) === true; }
    catch (error) { console.warn("Adventurer's Tome | GM Dock host hasProvider failed safely", error); }
  }

  const locallyRegistered = hostedProviderRegistered && hostedProviderHost === host;
  if (hostReportsRegistered !== true && !locallyRegistered) {
    host.registerProvider({
      id:MODULE_ID,
      label:"Adventurer's Tome",
      icon:"fa-solid fa-book-open",
      tooltip:"Adventurer's Tome · Campaign Workspace",
      order:50,
      visible:()=>game.user?.isGM === true,
      badge:()=>queueCount(),
      menu:()=>hostedMenu()
    });
  }

  hostedProviderRegistered = true;
  hostedProviderHostId = String(host.id || "");
  hostedProviderHost = host;
  removeStandaloneDock();
  return true;
}

function badge(n) {
  const value = Number(n || 0);
  return `<span class="at-gmd-badge"${value > 0 ? "" : " hidden"}>${value > 0 ? value : ""}</span>`;
}

function action(id, icon, title, count=0, disabled=false, pressed) {
  const state = typeof pressed === "boolean" ? ` aria-pressed="${pressed}"` : "";
  return `<button type="button" class="at-gmd-action" data-gmd-action="${esc(id)}" title="${esc(title)}"${disabled ? " disabled" : ""}${state}><i class="fa-solid ${esc(icon)}"></i>${badge(count)}</button>`;
}

function barHtml(ctx) {
  const pinned = Boolean(ctx.uuid && String(globalThis.ATTestAI.settings.get(MODULE_ID,PIN_SETTING)||"") === ctx.uuid);
  const custom = visibleExtraActions(ctx)
    .map((x) => action(x.id, x.icon || "fa-wand-magic-sparkles", x.title || x.id, 0, x.disabled === true, x.pressed))
    .join("");

  const buttons = `
    <button type="button" class="at-gmd-context" data-gmd-action="context" title="${esc(labelFor(ctx.documentName) + ": " + ctx.name)}">
      <i class="fa-solid ${iconFor(ctx.documentName)}"></i>
      <span><small>${esc(labelFor(ctx.documentName))}</small><strong>${esc(ctx.name)}</strong></span>
    </button>
    <button type="button" class="at-gmd-pin ${pinned ? "is-pinned" : ""}" data-gmd-action="pin" title="${pinned ? "Unpin context" : "Pin context"}"${ctx.uuid ? "" : " disabled"}><i class="fa-solid fa-thumbtack"></i></button>
    <i class="at-gmd-divider"></i>
    ${action("vault","fa-lock","Contextual Private Vault",vaultCount(ctx),!ctx.document?.uuid)}
    ${action("capture","fa-bolt","Quick Capture")}
    ${action("reveal","fa-eye","Reveal Queue",queueCount())}
    ${action("next","fa-calendar-day","Next Session",nextSession())}
    ${action("recent","fa-clock-rotate-left","Recent GM navigation",recentRows().length)}
    ${custom}
    <i class="at-gmd-spacer"></i>
    ${action("tome","fa-book-open","Open Adventurer's Tome")}`;

  const controls = genesysDock
    ? `<button type="button" class="at-gmd-fold" data-gmd-fold aria-controls="${GENESYS_ACTIONS_ID}"><i class="fa-solid" aria-hidden="true"></i></button>
       <div id="${GENESYS_ACTIONS_ID}" class="at-gmd-genesys-actions">${buttons}</div>`
    : `<button type="button" class="at-gmd-grip" data-gmd-drag title="Drag GM Dock. Right-click to reset."><i class="fa-solid fa-grip-lines"></i></button>${buttons}`;
  return `<div class="at-gmd-bar">${controls}</div><div class="at-gmd-panel-host" data-gmd-panel-host></div>`;
}

function quickCaptureHtml(ctx) {
  const contextOption = ctx.document?.uuid ? `<option value="context">Current context - ${esc(ctx.name)}</option>` : "";
  return `<section class="at-gmd-panel">
    <header><div><small>GM WORKFLOW</small><h3>Quick Capture</h3></div><button type="button" data-gmd-close><i class="fa-solid fa-xmark"></i></button></header>
    <form data-gmd-capture>
      <label>Title<input name="title" type="text" placeholder="Reminder, clue, idea..."></label>
      <label>Private note<textarea name="body" rows="4" placeholder="Capture it now; sort it later."></textarea></label>
      <div class="at-gmd-row">
        <label>Type<select name="type"><option value="reminder">Reminder</option><option value="prep">Prep</option><option value="secret">Secret</option><option value="clue">Clue</option><option value="reveal">Reveal</option><option value="consequence">Consequence</option><option value="question">Question</option><option value="idea">Idea</option><option value="scene">Scene</option></select></label>
        <label>Save to<select name="target">${contextOption}<option value="inbox">GM Quick Capture Inbox</option></select></label>
      </div>
      <label class="at-gmd-check"><input type="checkbox" name="pinned"> Pin note</label>
      <footer><button type="button" class="at-gmd-secondary" data-gmd-close>Cancel</button><button type="submit" class="at-gmd-primary"><i class="fa-solid fa-floppy-disk"></i> Save Capture</button></footer>
    </form>
  </section>`;
}

function recentHtml() {
  const rows = recentRows();
  return `<section class="at-gmd-panel">
    <header><div><small>GM NAVIGATION</small><h3>Recent Tome Context</h3></div><button type="button" data-gmd-close><i class="fa-solid fa-xmark"></i></button></header>
    <div class="at-gmd-recents">${rows.length ? rows.map((r) => `<button type="button" data-gmd-recent="${esc(r.refKey)}"><i class="fa-solid ${esc(r.icon || "fa-book")}"></i><span><strong>${esc(r.name)}</strong><small>${esc(r.category || r.type || "Tome")}</small></span><i class="fa-solid fa-chevron-right"></i></button>`).join("") : '<div class="at-gmd-empty"><i class="fa-regular fa-clock"></i>No recent Tome entries yet.</div>'}</div>
  </section>`;
}

function defaultPosition() {
  return { left: Math.max(8, Math.round((window.innerWidth - 650) / 2)), top: Math.max(8, window.innerHeight - 112) };
}

function savedPosition() {
  const value = parse(globalThis.ATTestAI.settings.get(MODULE_ID,POSITION_SETTING),null);
  return value && Number.isFinite(Number(value.left)) && Number.isFinite(Number(value.top)) ? value : defaultPosition();
}

function currentGenesysDock() {
  if (game.system?.id !== "genesys-vtt") return null;
  const element = game.genesysGmDock?.get?.();
  // The earlier Genesys launcher returns an application instead of the floating toolbar.
  return element?.isConnected && element.classList?.contains("dock20") ? element : null;
}

function observeGenesysDock(element) {
  if (genesysDock === element) return;
  genesysDockObserver?.disconnect();
  genesysDockResize?.disconnect();
  if (genesysDockFrame) cancelAnimationFrame(genesysDockFrame);
  genesysDockFrame = null;
  genesysDock = element;
  if (!element) return;

  const place = () => {
    if (genesysDockFrame) return;
    genesysDockFrame = requestAnimationFrame(() => {
      genesysDockFrame = null;
      positionDock();
    });
  };
  genesysDockObserver = new MutationObserver(changes => {
    if (changes.some(change => change.target !== element || change.attributeName === "class")) syncGenesysTheme();
    place();
  });
  genesysDockObserver.observe(element, {attributes:true, attributeFilter:["style","class"]});
  const themeAttributes = ["class","style","data-theme","data-genesys-actor-theme"];
  for (const root of [document.documentElement, document.body]) {
    genesysDockObserver.observe(root, {attributes:true, attributeFilter:themeAttributes});
  }
  genesysDockResize = new ResizeObserver(place);
  genesysDockResize.observe(element);
}

function syncGenesysTheme() {
  const button = genesysDock?.querySelector("button:not(:hover)");
  if (!dock || !button) return;
  const barStyle = getComputedStyle(genesysDock);
  const buttonStyle = getComputedStyle(button);
  const icon = button.querySelector("i");
  const palette = {
    "bar-color":barStyle.backgroundColor, "bar-image":barStyle.backgroundImage,
    "bar-border":barStyle.borderTopColor, "button-color":buttonStyle.backgroundColor,
    "button-image":buttonStyle.backgroundImage, "button-border":buttonStyle.borderTopColor,
    text:buttonStyle.color, icon:icon ? getComputedStyle(icon).color : buttonStyle.color
  };
  for (const [key,value] of Object.entries(palette)) dock.style.setProperty(`--at-gmd-theme-${key}`,value);
}

function syncGenesysFold() {
  const folded = globalThis.ATTestAI.settings.get(MODULE_ID,GENESYS_FOLD_SETTING);
  const toggle = dock.querySelector("[data-gmd-fold]");
  const actions = dock.querySelector(".at-gmd-genesys-actions");
  const label = folded ? "Expand Tome tools" : "Collapse Tome tools";
  toggle.title = label;
  toggle.setAttribute("aria-label",label);
  toggle.setAttribute("aria-expanded",String(!folded));
  toggle.firstElementChild.className = `fa-solid fa-angles-${folded ? "right" : "left"}`;
  actions.inert = folded;
  dock.classList.toggle("at-gmd-folded",folded);
}

function positionGenesysDock() {
  const host = genesysDock.getBoundingClientRect();
  const tools = dock.querySelector(".at-gmd-genesys-actions");
  const toggle = dock.querySelector("[data-gmd-fold]");
  if (!tools || !toggle) return;
  const expandedWidth = tools.scrollWidth + toggle.offsetWidth + 18;
  const side = host.right + 4 + expandedWidth <= window.innerWidth - 8;
  const height = dock.offsetHeight;
  const left = clamp(side ? host.right + 4 : host.left,8,window.innerWidth - Math.min(expandedWidth,window.innerWidth - 16) - 8);
  const alternateTop = host.bottom + height + 12 <= window.innerHeight ? host.bottom + 4 : host.top - height - 4;
  const top = clamp(side ? host.top + (host.height - height) / 2 : alternateTop,8,window.innerHeight - height - 8);
  dock.style.left = `${Math.round(left)}px`;
  dock.style.top = `${Math.round(top)}px`;
  dock.style.setProperty("--at-gmd-panel-offset",`${Math.min(0,window.innerWidth - 8 - Math.min(430,window.innerWidth - 20) - left)}px`);
  const above = top >= window.innerHeight - top - height;
  dock.classList.toggle("at-gmd-panel-below",!above);
  dock.style.setProperty("--at-gmd-panel-height",`${Math.max(0,(above ? top : window.innerHeight - top - height) - 16)}px`);
}

function positionDock(pos=savedPosition()) {
  if (!dock) return;
  if (genesysDock) {
    positionGenesysDock();
    return;
  }
  const rect = dock.getBoundingClientRect();
  const next = {
    left: clamp(pos.left,8,window.innerWidth-Math.max(rect.width,320)-8),
    top: clamp(pos.top,8,window.innerHeight-Math.max(rect.height,42)-8)
  };
  dock.style.left = `${Math.round(next.left)}px`;
  dock.style.top = `${Math.round(next.top)}px`;
  dock.dataset.left = next.left;
  dock.dataset.top = next.top;
  return next;
}

function renderPanel(ctx=currentContext()) {
  const host = dock?.querySelector("[data-gmd-panel-host]");
  if (!host) return;
  host.innerHTML = panel === "capture" ? quickCaptureHtml(ctx) : panel === "recent" ? recentHtml() : "";
  dock.classList.toggle("has-panel",Boolean(panel));
  host.querySelectorAll("[data-gmd-close]").forEach((b) => b.addEventListener("click",()=>{ panel=""; renderPanel(ctx); }));

  host.querySelector("[data-gmd-capture]")?.addEventListener("submit",async(event)=>{
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = String(data.get("title")||"").trim();
    const body = String(data.get("body")||"").trim();
    if (!title && !body) return ui.notifications.warn("Adventurer's Tome: Add a title or note before saving.");
    const latest = currentContext();
    try {
      let result = null;
      if (String(data.get("target")) === "context" && latest.document?.uuid) {
        result = await api().contextualPrivateVault?.addNote?.(latest.document, {
          title:title || "Quick Capture",
          body,
          type:String(data.get("type")||"reminder"),
          pinned:data.get("pinned")==="on",
          status:"open"
        });
        ui.notifications.info(`Adventurer's Tome: Captured to ${latest.name}.`);
      } else {
        result = await api().quickCapture?.({
          title, body,
          type:String(data.get("type")||"reminder"),
          pinned:data.get("pinned")==="on"
        });
        ui.notifications.info(`Adventurer's Tome: Captured to ${result?.documentName || "GM Quick Capture Inbox"}.`);
      }
      panel="";
      scheduleRefresh();
    } catch(error) {
      console.error("Adventurer's Tome | GM Dock Quick Capture failed",error);
      ui.notifications.error("Adventurer's Tome: Quick Capture failed. See console.");
    }
  });

  host.querySelectorAll("[data-gmd-recent]").forEach((b)=>b.addEventListener("click",async()=>{
    panel="";
    await api().openRef?.(String(b.dataset.gmdRecent||""));
    scheduleRefresh();
  }));
}

async function handleAction(id) {
  const ctx = currentContext();
  if (id === "context") {
    if (ctx.refKey) await api().openRef?.(ctx.refKey);
    else ctx.document?.sheet?.render?.(true);
  } else if (id === "pin") {
    await globalThis.ATTestAI.settings.set(MODULE_ID,PIN_SETTING,String(globalThis.ATTestAI.settings.get(MODULE_ID,PIN_SETTING)||"")===ctx.uuid ? "" : ctx.uuid);
  } else if (id === "vault") {
    if (!ctx.document?.uuid) return ui.notifications.info("Adventurer's Tome: Private Vault needs a canonical Foundry context.");
    await api().contextualPrivateVault?.open?.(ctx.document);
  } else if (id === "capture" || id === "recent") {
    panel = panel === id ? "" : id;
    return renderPanel(ctx);
  } else if (id === "reveal") {
    panel=""; await api().openRevealQueue?.();
  } else if (id === "next") {
    panel=""; await api().openGmDashboard?.();
  } else if (id === "tome") {
    panel=""; await api().open?.();
  } else {
    const custom = extraActions.get(id);
    if (custom?.handler) await custom.handler({context:ctx,api:api(),dock:gmDockApi()});
  }
  scheduleRefresh();
}

function bindGrip() {
  const grip = dock?.querySelector("[data-gmd-drag]");
  if (!grip) return;
  let drag = null;
  grip.addEventListener("pointerdown",(event)=>{
    if (event.button !== 0) return;
    const rect = dock.getBoundingClientRect();
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,left:rect.left,top:rect.top,moved:false};
    grip.setPointerCapture?.(event.pointerId);
    dock.classList.add("is-dragging");
  });
  grip.addEventListener("pointermove",(event)=>{
    if (!drag || drag.id !== event.pointerId) return;
    const dx=event.clientX-drag.x, dy=event.clientY-drag.y;
    if (!drag.moved && Math.hypot(dx,dy)<3) return;
    drag.moved=true;
    event.preventDefault();
    positionDock({left:drag.left+dx,top:drag.top+dy});
  });
  const finish=async(event)=>{
    if (!drag || drag.id !== event.pointerId) return;
    const moved=drag.moved; drag=null; dock.classList.remove("is-dragging");
    if (moved) await globalThis.ATTestAI.settings.set(MODULE_ID,POSITION_SETTING,JSON.stringify(positionDock({left:Number(dock.dataset.left),top:Number(dock.dataset.top)})));
  };
  grip.addEventListener("pointerup",finish);
  grip.addEventListener("pointercancel",finish);
  grip.addEventListener("contextmenu",async(event)=>{event.preventDefault();await globalThis.ATTestAI.settings.set(MODULE_ID,POSITION_SETTING,"");positionDock(defaultPosition());});
}

function refreshDock() {
  if (!game.user?.isGM) {
    removeStandaloneDock();
    return;
  }

  if (registerWithDockHost()) {
    activeDockHost()?.refresh?.();
    return;
  }

  observeGenesysDock(currentGenesysDock());
  dock = document.getElementById(DOCK_ID);
  if (!dock) {
    dock=document.createElement("aside");
    dock.id=DOCK_ID;
    dock.className="at-gm-dock";
    dock.setAttribute("aria-label","Adventurer's Tome GM Dock");
    document.body.appendChild(dock);
    dock.addEventListener("click",(event)=>{
      if (event.target.closest("[data-gmd-fold]") && game.user?.isGM && genesysDock) {
        const folded = !globalThis.ATTestAI.settings.get(MODULE_ID,GENESYS_FOLD_SETTING);
        globalThis.ATTestAI.settings.set(MODULE_ID,GENESYS_FOLD_SETTING,folded).then(()=>{
          if (!dock || !genesysDock) return;
          if (folded) {
            panel = "";
            renderPanel();
          }
          syncGenesysFold();
          positionDock();
        }).catch((error)=>ui.notifications.error(error.message));
        return;
      }
      const button=event.target.closest("[data-gmd-action]");
      if (!button || button.disabled) return;
      event.preventDefault();
      handleAction(String(button.dataset.gmdAction||"")).catch((error)=>console.error("Adventurer's Tome | GM Dock action failed",error));
    });
  }
  const ctx=currentContext();
  dock.classList.toggle("at-gmd-genesys",Boolean(genesysDock));
  dock.innerHTML=barHtml(ctx);
  if (genesysDock) {
    syncGenesysTheme();
    syncGenesysFold();
  }
  else bindGrip();
  positionDock(savedPosition());
  renderPanel(ctx);
}

function scheduleRefresh(syncAdapters = true) {
  clearTimeout(refreshTimer);
  refreshTimer=setTimeout(()=>{refreshTimer=null;refreshDock();},70);
  if (syncAdapters) scheduleAdapterDockSync();
}

function captureFoundryContext(app) {
  if (!game.user?.isGM) return;
  const document=[app?.document,app?.object,app?.actor,app?.item,app?.scene].find((d)=>d?.uuid);
  if (!document || document.documentName === "User") return;
  lastFoundryUuid=String(document.uuid);
  scheduleRefresh();
}

function releaseGate() {
  const module = globalThis.ATTestAI.modules.get(MODULE_ID);
  const moduleApi = module?.api || {};
  const host = activeDockHost();
  const ctx = currentContext();
  const pinnedUuid = String(globalThis.ATTestAI.settings.get(MODULE_ID, PIN_SETTING) || "").trim();
  const captureTarget = String(hostedCaptureDraft.target || "").trim();
  const captureTargetDocument = resolveCaptureTarget(captureTarget);
  const convergenceAudit = moduleApi.universalDocuments?.convergenceAudit;
  let convergence = null;

  try {
    convergence = typeof convergenceAudit === "function" ? convergenceAudit() : null;
  } catch (error) {
    convergence = { healthy:false, error:String(error?.message || error) };
  }

  const generation = Number(game.release?.generation || 0);
  const build = Number(game.release?.build || 0);
  const checks = {
    gmContext: game.user?.isGM === true,
    moduleActive: module?.active === true,
    supportedFoundryGeneration: generation >= 13 && generation <= 14,
    contextResolvable: !ctx.uuid || Boolean(resolveUuid(ctx.uuid)),
    pinHealthy: !pinnedUuid || Boolean(resolveUuid(pinnedUuid)),
    captureTargetHealthy: !captureTarget.startsWith("uuid:") || Boolean(captureTargetDocument),
    privateVaultApi: typeof moduleApi.contextualPrivateVault?.open === "function"
      && typeof moduleApi.contextualPrivateVault?.addNote === "function",
    quickCaptureApi: typeof moduleApi.quickCapture === "function",
    revealQueueApi: typeof moduleApi.openRevealQueue === "function"
      && typeof moduleApi.getRevealQueue === "function",
    nextSessionApi: typeof moduleApi.openGmDashboard === "function"
      && typeof moduleApi.getGmNotebook === "function",
    universalConvergence: Boolean(convergence?.healthy),
    hostCompatible: !host || (
      host.contract === "gbf-gm-dock-host"
      && Number(host.version || 0) >= 1
      && typeof host.registerProvider === "function"
    ),
    dockModeCoherent: host
      ? hostedProviderRegistered && !document.getElementById(DOCK_ID)
      : Boolean(document.getElementById(DOCK_ID))
  };

  const healthy = Object.values(checks).every(Boolean);

  return {
    phase:"v1.4-release-hardening-rc-gate",
    version:String(module?.version || ""),
    healthy,
    checks,
    platform:{
      generation,
      build,
      version:String(game.version || game.release?.version || ""),
      verifiedBaseline:generation === 13 && build === 351
    },
    integration:{
      systemId:String(game.system?.id || ""),
      mode:host ? "hosted-provider" : "standalone-fallback",
      hostContract:host ? String(host.contract || "") : "",
      hostVersion:host ? Number(host.version || 0) : 0,
      richMenu:Boolean(host && Number(host.version || 0) >= 2)
    },
    context:{
      uuid:String(ctx.uuid || ""),
      name:String(ctx.name || ""),
      documentName:String(ctx.documentName || ""),
      source:String(ctx.source || ""),
      pinned:Boolean(pinnedUuid && pinnedUuid === ctx.uuid)
    },
    convergence:convergence ? {
      healthy:Boolean(convergence.healthy),
      structuralHealthy:Boolean(convergence.structuralHealthy),
      takeoverMisses:Number(convergence?.takeover?.misses || 0),
      runtimeEvidenceComplete:Boolean(convergence.qaComplete),
      runtimeEvidenceRequiredForRelease:false,
      phase:String(convergence.phase || "")
    } : null
  };
}

function gmDockApi() {
  return Object.freeze({
    version:2,
    hostContract:"gbf-gm-dock-host",
    refresh:refreshDock,
    mode:()=>activeDockHost() ? "hosted-provider" : "standalone-fallback",
    host:()=>activeDockHost() ? {
      id:String(activeDockHost().id || ""),
      label:String(activeDockHost().label || ""),
      contract:String(activeDockHost().contract || ""),
      version:Number(activeDockHost().version || 0)
    } : null,
    compatibility:()=>{
      const host=activeDockHost();
      return {
        systemId:String(game.system?.id || ""),
        mode:host ? "hosted-provider" : "standalone-fallback",
        hostContract:host ? String(host.contract || "") : "",
        hostVersion:host ? Number(host.version || 0) : 0,
        richMenu:Boolean(host && Number(host.version || 0) >= 2)
      };
    },
    releaseGate:()=>releaseGate(),
    context:()=>{
      const c=currentContext();
      return {uuid:c.uuid,refKey:c.refKey,name:c.name,documentName:c.documentName,source:c.source,pinned:String(globalThis.ATTestAI.settings.get(MODULE_ID,PIN_SETTING)||"")===c.uuid};
    },
    registerAction(id,config={}){
      const key=String(id||"").trim();
      if (!key) throw new Error("GM Dock action id is required.");
      if (key.startsWith("adapter:")) throw new Error("GM Dock adapter: namespace is reserved for the Adapter API bridge.");
      if (extraActions.has(key)) throw new Error(`GM Dock action already registered: ${key}`);
      extraActions.set(key,{...config,id:key});
      scheduleRefresh();
      return key;
    },
    unregisterAction(id){ const removed=extraActions.delete(String(id||"")); if(removed)scheduleRefresh(); return removed; }
  });
}

Hooks.once("init",()=>{
  globalThis.ATTestAI.settings.register(MODULE_ID,POSITION_SETTING,{scope:"user",config:false,type:String,default:""});
  globalThis.ATTestAI.settings.register(MODULE_ID,PIN_SETTING,{scope:"user",config:false,type:String,default:""});
  globalThis.ATTestAI.settings.register(MODULE_ID,GENESYS_FOLD_SETTING,{scope:"user",config:false,type:Boolean,default:false});
});

Hooks.once("ready",()=>{
  if (!game.user?.isGM) return;
  const module=globalThis.ATTestAI.modules.get(MODULE_ID);
  if (module) {
    if (!module.api || typeof module.api !== "object") module.api = {};
    module.api.gmDock = gmDockApi();
  }
  healPinnedContext().catch((error)=>console.warn("Adventurer's Tome | Could not heal stale pinned context",error)).finally(()=>{
    refreshDock();
    scheduleAdapterDockSync();
  });
  window.addEventListener("resize",()=>{
    if (activeDockHost()) return activeDockHost()?.refresh?.();
    positionDock({left:Number(dock?.dataset.left||savedPosition().left),top:Number(dock?.dataset.top||savedPosition().top)});
  });
  console.info(`Adventurer's Tome | v1.4 GM Dock ready in ${activeDockHost() ? "hosted provider" : "standalone fallback"} mode.`);
});

Hooks.on("guteboysFactoryGmDockHostReady",()=>{
  if (!game.user?.isGM) return;
  clearHostedRegistration();
  refreshDock();
});

Hooks.on("adventurersTomeAdapterRegistered",scheduleAdapterDockSync);
Hooks.on("adventurersTomeAdapterUnregistered",scheduleAdapterDockSync);
Hooks.on("genesysGmDockResync",()=>{ if (game.system?.id === "genesys-vtt") scheduleRefresh(false); });
Hooks.on("updateUser",user=>{ if (game.system?.id === "genesys-vtt" && user.id === game.user?.id) scheduleRefresh(false); });

Hooks.on("renderApplicationV2",(app)=>captureFoundryContext(app));
Hooks.on("renderActorSheet",(app)=>captureFoundryContext(app));
Hooks.on("renderItemSheet",(app)=>captureFoundryContext(app));
Hooks.on("renderJournalSheet",(app)=>captureFoundryContext(app));
Hooks.on("canvasReady",scheduleRefresh);
Hooks.on("adventurersTomeUniversalRegistryRebuilt",()=>{
  healPinnedContext().catch((error)=>console.warn("Adventurer's Tome | Could not heal pinned context after registry rebuild",error)).finally(scheduleRefresh);
});
Hooks.on("adventurersTomeQuickCaptureSaved",scheduleRefresh);
for (const hook of ["createActor","updateActor","createItem","updateItem","createJournalEntry","updateJournalEntry","createJournalEntryPage","updateJournalEntryPage","createScene","updateScene","createFolder","updateFolder"]) Hooks.on(hook,scheduleRefresh);
for (const hook of ["deleteActor","deleteItem","deleteJournalEntry","deleteJournalEntryPage","deleteScene","deleteFolder"]) {
  Hooks.on(hook,(document)=>{ handleDeletedContext(document).catch((error)=>console.warn("Adventurer's Tome | Deleted context cleanup failed safely",error)); });
}
