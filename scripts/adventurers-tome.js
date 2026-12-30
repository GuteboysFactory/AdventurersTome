import {viewGapCharacterProfile} from './gap-character-profiles.mjs';
import {loadManual,manualLanguage,manualMatches,saveManualLanguage} from './tome-manual.mjs';
import {canReadPartyProfile} from './party-access-core.mjs';
import {playerPresentationUpdate, presentationAuthorityUuid} from './player-visibility.mjs';
import {linkedPeople} from './known-people-core.mjs';
import {isPlayerCharacter,isWorldPlayerCharacter,presentationActorUuid} from './player-character-core.mjs';
import {readableRelationTarget} from './group-relation-target.mjs';
import {actorFullArtwork,actorHomeArtwork,actorPortraitArtwork,savedActorDisplayArtwork} from './token-art.mjs';
globalThis.ATTestAI.assertEnabled();
const MODULE_ID = "adventurers-tome";
const DEFAULT_BACKGROUND = `modules/adventurers-tome/assets/default-hero.webp`;
const FALLBACK_ACTOR_IMAGE = "icons/svg/mystery-man.svg";
const FALLBACK_GENERIC_IMAGE = "icons/svg/book.svg";

function privateGapProfile(actor) {
  if (game.system?.id !== "genesys-vtt" || !game.user?.isGM || !actor) return [];
  try {
    return viewGapCharacterProfile(globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault, actor);
  } catch {
    return [];
  }
}

function homePartyLocationSettings() {
  const location = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.partyTravel?.location();
  const legacyCurrentLocation = globalThis.ATTestAI.settings.get(MODULE_ID, "currentLocation");
  const currentLocation = location?.configured ? location.status || "Unmarked" : legacyCurrentLocation || "Unmarked";
  return {
    legacyCurrentLocation,
    currentLocation,
    partyLocationStatus: location?.status || currentLocation,
    partyLocationCanFocus: Boolean(location?.canFocus)
  };
}

function refreshHomePartyLocation(root) {
  if (!root?.querySelector("[data-party-home-status], [data-party-home-summary]")) return;
  const location = homePartyLocationSettings();
  const updateText = (selector, value) => {
    for (const node of root.querySelectorAll(selector)) {
      if (node.textContent !== value) node.textContent = value;
    }
  };
  updateText("[data-party-home-status]", location.partyLocationStatus);
  updateText("[data-party-home-summary]", location.currentLocation);
  const button = root.querySelector("button[data-party-location]");
  if (button) button.disabled = !location.partyLocationCanFocus;
}

// Session-local only: never replace an Actor's stored portrait after a failed request.
const failedTomeImages = new Set();
function tomeImageKey(path) {
  try { return new URL(resolveFoundryAssetUrl(path), document.baseURI).href; }
  catch { return String(path || ''); }
}
function tomeImageSource(path) {
  return failedTomeImages.has(tomeImageKey(path)) ? resolveFoundryAssetUrl(FALLBACK_ACTOR_IMAGE) : resolveFoundryAssetUrl(path || FALLBACK_GENERIC_IMAGE);
}
function rememberTomeImageFailure(image) {
  if (!image?.hasAttribute?.('data-at-tome-image')) return;
  const source = image.getAttribute('src');
  if (source) failedTomeImages.add(tomeImageKey(source));
}
const MAX_IMPORT_FILE_BYTES = 4 * 1024 * 1024;
const MAX_IMPORT_CHARS = 2_000_000;
const EXPORT_SCHEMA = "adventurers-tome.export";
const BACKUP_SCHEMA = "adventurers-tome.backup";
const PRIVATE_VAULT_SETTING = "gmPrivateVault";
const PRIVATE_REVEAL_SETTING = "gmRevealQueue";
const PRIVATE_IMPORT_HISTORY_SETTING = "gmImportHistory";
const PRIVATE_IMPORT_UNDO_SETTING = "gmLastImportUndo";
const PRIVATE_GM_WORKSPACE_SETTING = "gmWorkspace";
// Exists only while the synchronous context builder runs, after its initial
// await. Writers and later renders always read the current values afresh.
let tomeContextReads = null;
function tomeContextRead(key, build) {
  if (!tomeContextReads) return build();
  if (!tomeContextReads.reads.has(key)) tomeContextReads.reads.set(key, build());
  return tomeContextReads.reads.get(key);
}

const GM_NOTE_TYPES = Object.freeze({
  prep: { label: "Prep", icon: "fa-list-check" },
  secret: { label: "Secret", icon: "fa-user-secret" },
  reminder: { label: "Reminder", icon: "fa-bell" },
  clue: { label: "Clue", icon: "fa-magnifying-glass" },
  reveal: { label: "Reveal", icon: "fa-eye" },
  consequence: { label: "Consequence", icon: "fa-bolt" },
  question: { label: "Question", icon: "fa-circle-question" },
  idea: { label: "Idea", icon: "fa-lightbulb" },
  scene: { label: "Scene", icon: "fa-clapperboard" }
});

const GM_NOTE_STATUSES = Object.freeze({
  open: { label: "Open" },
  resolved: { label: "Resolved" }
});

/**
 * Resolve a Foundry Data path into a browser-safe URL.
 *
 * Foundry may be hosted below a route prefix (for example /game). Relative
 * CSS URLs from an ApplicationV2 template can then resolve against the wrong
 * browser location. getRoute() adds the active Foundry route prefix while
 * absolute/external URLs are left untouched.
 */
function resolveFoundryAssetUrl(path) {
  const value = (String(path || "").trim() || DEFAULT_BACKGROUND).replace(/^modules\/adventurers-tome-testai\/assets\//, "modules/adventurers-tome/assets/");
  if (/^(?:https?:|data:|blob:)/i.test(value)) return value;
  if (value.startsWith("/")) return value;
  try {
    return foundry.utils.getRoute(value);
  } catch (_err) {
    return value;
  }
}

function cssUrl(value) {
  return `url(${JSON.stringify(String(value || ""))})`;
}

const FLAGS = Object.freeze({
  GROUP_MEMBER: "groupMember",
  GROUP_ORDER: "groupOrder",
  PROFILE: "profile",
  WORLD_PROFILE: "worldProfile",
  DEMO: "demo",
  IMPORT_META: "importMeta",
  LINKS: "links",
  ACCESS: "access",
  QUICK_CAPTURE_INBOX: "quickCaptureInbox",
  WORLD_SYNC_PAGE: "worldSyncPage",
  RULE_LINK: "ruleLink"
});

const THEME_DEFS = Object.freeze({
  tome: { label: "Tome", className: "at-theme-tome", description: "Classic dark leather, warm gold, and parchment accents." },
  dark: { label: "Dark", className: "at-theme-dark", description: "Deeper neutral blacks with restrained bronze highlights." },
  parchment: { label: "Parchment", className: "at-theme-parchment", description: "Warmer parchment panels and brighter reading surfaces." },
  minimal: { label: "Minimal", className: "at-theme-minimal", description: "Cleaner flat panels with reduced ornamentation." }
});

const NAV_SECTION_DEFS = Object.freeze([
  ["sessions", "Sessions", "fa-book-open"],
  ["quests", "Quests", "fa-diamond"],
  ["group", "Group", "fa-users"],
  ["world", "World", "fa-earth-europe"],
  ["rules", "Rules", "fa-scroll"],
  ["search", "Search", "fa-magnifying-glass"]
]);

const HOME_BLOCK_DEFS = Object.freeze([
  ["latestSession", "Latest Session", "fa-book-open", true, "normal"],
  ["activeQuests", "Active Quests", "fa-diamond", true, "normal"],
  ["group", "The Group", "fa-users", true, "normal"],
  ["recentWorld", "Recent Discoveries", "fa-map-pin", true, "normal"],
  ["campaignSnapshot", "Campaign Snapshot", "fa-chart-simple", false, "compact"],
  ["favorites", "My Favorites", "fa-star", false, "normal"],
  ["gmTools", "GM Tools", "fa-wand-magic-sparkles", false, "normal"]
]);

const HOME_MODES = Object.freeze({
  dashboard: { label: "Dashboard", description: "Classic Tome landing page with hero, sidebar, and campaign widgets." },
  minimal: { label: "Minimal", description: "A clean, cinematic landing page focused on the campaign artwork." },
  custom: { label: "Custom", description: "Full Home Builder control with widget sizes, hero composition, and optional sidebar." }
});

const NOTEBOOK_WIDGET_DEFS = Object.freeze([
  ["scratchpad", "Campaign Scratchpad", "fa-pen-to-square", true, "half", "A freeform private pad for rough prep and temporary thoughts."],
  ["quickCapture", "Quick Capture", "fa-bolt", true, "half", "Create structured private notes without leaving the Notebook."],
  ["customPads", "Custom Notepads", "fa-book-open", true, "full", "Create as many named private pads as your GM workflow needs."],
  ["sessionTools", "Session Tools", "fa-wand-magic-sparkles", true, "full", "Jump to Next Session, Reveal Queue, Quick Capture, and Post-Session tools."],
  ["briefing", "Notebook Overview", "fa-chart-simple", true, "full", "Stats, search, and filters for the campaign-wide GM note feed."],
  ["notes", "Notes Feed", "fa-note-sticky", true, "full", "All standalone and source-linked GM Notes in one searchable feed."]
]);

const NOTEBOOK_WIDGET_SIZES = Object.freeze({
  quarter: "Quarter width",
  half: "Half width",
  threeQuarter: "Three-quarter width",
  full: "Full width"
});

const NOTEBOOK_PRESETS = Object.freeze({
  standard: { label: "Standard", description: "Balanced scratchpad, capture, tools, and full campaign briefing.", layout: [
    ["scratchpad", true, "half"], ["quickCapture", true, "half"], ["customPads", true, "full"], ["sessionTools", true, "full"], ["briefing", true, "full"], ["notes", true, "full"]
  ]},
  prep: { label: "Session Prep", description: "Live-session tools first, then writing space and the note feed.", layout: [
    ["sessionTools", true, "full"], ["briefing", true, "full"], ["scratchpad", true, "half"], ["quickCapture", true, "half"], ["customPads", true, "full"], ["notes", true, "full"]
  ]},
  writer: { label: "Writer's Desk", description: "Writing surfaces first, with command tools kept secondary.", layout: [
    ["scratchpad", true, "full"], ["customPads", true, "full"], ["quickCapture", true, "half"], ["sessionTools", true, "half"], ["briefing", true, "full"], ["notes", true, "full"]
  ]},
  minimal: { label: "Minimal", description: "Just the essentials: scratchpad, quick capture, and notes.", layout: [
    ["scratchpad", true, "full"], ["quickCapture", true, "full"], ["notes", true, "full"], ["customPads", false, "full"], ["sessionTools", false, "full"], ["briefing", false, "full"]
  ]}
});

const HOME_WIDGET_SIZES = Object.freeze({
  compact: "Compact",
  normal: "Normal",
  wide: "Wide"
});

const SECTION_BACKGROUND_KEYS = Object.freeze(["sessions", "quests", "group", "world", "rules", "search", "settings", "import", "export"]);

function defaultNavConfig() {
  return Object.fromEntries(NAV_SECTION_DEFS.map(([id]) => [id, true]));
}

function defaultHomeLayout() {
  return HOME_BLOCK_DEFS.map(([id, _label, _icon, defaultVisible = true, defaultSize = "normal"]) => ({ id, visible: defaultVisible, size: defaultSize }));
}

function defaultNotebookLayout(preset = "standard") {
  const presetDef = NOTEBOOK_PRESETS[preset] || NOTEBOOK_PRESETS.standard;
  const base = new Map(NOTEBOOK_WIDGET_DEFS.map(([id, _label, _icon, defaultVisible = true, defaultSize = "full"]) => [id, { id, visible: defaultVisible, size: defaultSize }]));
  const ordered = [];
  for (const [id, visible, size] of presetDef.layout) {
    const row = base.get(id);
    if (!row) continue;
    ordered.push({ ...row, visible: visible !== false, size: NOTEBOOK_WIDGET_SIZES[size] ? size : row.size });
    base.delete(id);
  }
  return [...ordered, ...base.values()];
}

function normalizeNotebookLayout(raw = []) {
  const source = Array.isArray(raw) ? raw : [];
  const byId = new Map(source.map((item) => [String(item?.id || ""), item]));
  const defaults = defaultNotebookLayout("standard");
  const rows = defaults.map((row) => {
    const saved = byId.get(row.id);
    const size = NOTEBOOK_WIDGET_SIZES[String(saved?.size || "")] ? String(saved.size) : row.size;
    return { id: row.id, visible: saved ? saved.visible !== false : row.visible, size };
  });
  rows.sort((a, b) => {
    const ai = source.findIndex((item) => item?.id === a.id);
    const bi = source.findIndex((item) => item?.id === b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
  return rows;
}

function normalizeNotebookPad(raw = {}) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const now = Date.now();
  const size = NOTEBOOK_WIDGET_SIZES[String(source.size || "")] ? String(source.size) : "half";
  return {
    id: String(source.id || foundry.utils.randomID?.() || `pad-${now}`),
    title: String(source.title || "Notepad").trim().slice(0, 120) || "Notepad",
    body: String(source.body || ""),
    size,
    createdAt: Number(source.createdAt || now) || now,
    updatedAt: Number(source.updatedAt || now) || now
  };
}

function getNavConfig() {
  const parsed = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, "navConfig"), {});
  return { ...defaultNavConfig(), ...(parsed && typeof parsed === "object" ? parsed : {}) };
}

function getHomeLayout() {
  const parsed = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, "homeLayout"), []);
  const list = Array.isArray(parsed) ? parsed : [];
  const byId = new Map(list.map((item) => [String(item?.id || ""), item]));
  return HOME_BLOCK_DEFS.map(([id, _label, _icon, defaultVisible = true, defaultSize = "normal"]) => {
    const saved = byId.get(id);
    const size = HOME_WIDGET_SIZES[String(saved?.size || "")] ? String(saved.size) : defaultSize;
    return { id, visible: saved ? saved.visible !== false : defaultVisible, size };
  }).sort((a, b) => {
    const ai = list.findIndex((item) => item?.id === a.id);
    const bi = list.findIndex((item) => item?.id === b.id);
    return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
  });
}

function getSectionBackgrounds() {
  const parsed = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, "sectionBackgrounds"), {});
  const result = {};
  for (const key of SECTION_BACKGROUND_KEYS) result[key] = String(parsed?.[key] || "").trim();
  return result;
}

function configuredDefaultLanding() {
  const configured = String(globalThis.ATTestAI.settings.get(MODULE_ID, "defaultLanding") || "home").trim().toLowerCase();
  if (configured === "home") return "home";
  const nav = getNavConfig();
  return nav[configured] ? configured : "home";
}

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const FilePicker = foundry.applications.apps.FilePicker;

/**
 * Adventurer's Tome Core Rule
 * ---------------------------
 * The module may use Foundry's system-agnostic Document API, but it must not
 * depend on game-system data paths. In particular, do not read actor.system.*
 * in core code. Optional system integrations can be added separately later.
 */

function registerSetting(key, data) {
  const { scope = "world", ...settingData } = data;
  globalThis.ATTestAI.settings.register(MODULE_ID, key, {
    scope,
    config: false,
    ...settingData
  });
}

function safeJSONParse(value, fallback = []) {
  try {
    const parsed = JSON.parse(value || "");
    return parsed ?? fallback;
  } catch (_err) {
    return fallback;
  }
}

function normalizeRefList(value) {
  return [...new Set((Array.isArray(value) ? value : []).map((ref) => String(ref || "").trim()).filter(Boolean))];
}

function getClientRefList(settingKey) {
  try {
    return normalizeRefList(safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, settingKey), []));
  } catch (_err) {
    return [];
  }
}

function getFavoriteRefs() {
  return getClientRefList("favorites");
}

function getRecentRefs() {
  return getClientRefList("recentItems");
}

async function setFavoriteRefs(refs = []) {
  const normalized = normalizeRefList(refs).slice(0, 120);
  await globalThis.ATTestAI.settings.set(MODULE_ID, "favorites", JSON.stringify(normalized));
  return normalized;
}

async function recordRecentRef(refKey) {
  const key = String(refKey || "").trim();
  if (!key) return getRecentRefs();
  const next = [key, ...getRecentRefs().filter((ref) => ref !== key)].slice(0, 18);
  await globalThis.ATTestAI.settings.set(MODULE_ID, "recentItems", JSON.stringify(next));
  return next;
}

function inferJournalRefKey(journal) {
  if (!journal?.id) return "";
  const flagged = String(globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, "type") ?? "").toLowerCase();
  const lineage = folderLineageNames(journal.folder).join(" ");
  if (flagged === "sessions" || /(?:^|\s)sessions?(?:\s|$)/.test(lineage)) return `session:${journal.id}`;
  if (flagged === "quests" || /(?:^|\s)quests?(?:\s|$)/.test(lineage)) return `quest:${journal.id}`;
  if (flagged === "world" || /(?:^|\s)world(?:\s|$)/.test(lineage)) return `world:${journal.id}`;
  if (flagged === "rules" || /(?:^|\s)rules?(?:\s|$)/.test(lineage)) return `rule:${journal.id}`;
  return "";
}

function tomeRefForDocument(document) {
  if (!document) return "";
  if (document.documentName === "Actor" && document.id) return `actor:${document.id}`;
  if (document.documentName === "JournalEntry") return inferJournalRefKey(document);
  if (document.documentName === "JournalEntryPage") return inferJournalRefKey(document.parent);
  return "";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getViewportSize() {
  const root = document.documentElement;
  return {
    width: Math.max(640, window.innerWidth || root?.clientWidth || 1280),
    height: Math.max(560, window.innerHeight || root?.clientHeight || 800)
  };
}

/**
 * Return a per-client starting position which fits the user's current viewport.
 * Saved sizes are respected, but always constrained so a layout saved on a
 * larger monitor cannot open off-screen on a smaller display.
 */
function getAdaptiveWindowPosition(savedValue = "") {
  const viewport = getViewportSize();
  const maxWidth = Math.max(620, viewport.width - 32);
  const maxHeight = Math.max(520, viewport.height - 72);
  const defaultWidth = Math.min(1680, Math.max(780, viewport.width - Math.max(48, Math.round(viewport.width * 0.08))));
  const defaultHeight = Math.min(980, Math.max(560, viewport.height - Math.max(78, Math.round(viewport.height * 0.10))));

  const saved = safeJSONParse(savedValue, {});
  const hasSavedSize = saved && typeof saved === "object" && Number.isFinite(Number(saved.width)) && Number.isFinite(Number(saved.height));

  const width = clamp(hasSavedSize ? Number(saved.width) : defaultWidth, Math.min(680, maxWidth), maxWidth);
  const height = clamp(hasSavedSize ? Number(saved.height) : defaultHeight, Math.min(540, maxHeight), maxHeight);
  const centeredLeft = Math.round((viewport.width - width) / 2);
  const centeredTop = Math.max(24, Math.round((viewport.height - height) / 2));
  const left = clamp(Number.isFinite(Number(saved?.left)) ? Number(saved.left) : centeredLeft, 0, Math.max(0, viewport.width - width));
  const top = clamp(Number.isFinite(Number(saved?.top)) ? Number(saved.top) : centeredTop, 0, Math.max(0, viewport.height - height));

  return { width, height, left, top };
}

function getSavedWindowState() {
  try {
    return globalThis.ATTestAI.settings.get(MODULE_ID, "windowState") || "";
  } catch (_err) {
    return "";
  }
}

function stripMarkup(value = "") {
  const input = String(value);
  if(tomeContextReads?.markup.has(input))return tomeContextReads.markup.get(input);
  const result = input
    // Plain previews need the reference's label, before Markdown brackets are
    // removed. Never resolve UUIDs here: that could expose a hidden target name.
    .replace(/@UUID\[[^\]\r\n]+\](?:\{([^}\r\n]*)\})?/g, (_match, label) => label?.trim() || "Linked entry")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_>`~\[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if(tomeContextReads && tomeContextReads.markupBytes + 2*(input.length+result.length) <= 4*1024*1024){tomeContextReads.markup.set(input,result);tomeContextReads.markupBytes+=2*(input.length+result.length);}
  return result;
}

function truncate(value = "", max = 170) {
  const text = stripMarkup(value);
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trim()}…`;
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function plainTextToJournalHtml(value = "") {
  const text = String(value || "").trim();
  if (!text) return "<p></p>";
  return text.split(/\n{2,}/).map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`).join("\n");
}

function getWorldSyncPage(entry, profile = null) {
  if (!entry) return null;
  const pages = entry.pages?.contents || [];
  const configuredId = String(profile?.syncPageId || "").trim();
  return (configuredId ? pages.find((page) => page.id === configuredId) : null)
    || pages.find((page) => globalThis.ATTestAI.flags(page).getFlag?.(MODULE_ID, FLAGS.WORLD_SYNC_PAGE) === true)
    || null;
}

function worldSyncedBody(entry, profile = null) {
  const page = getWorldSyncPage(entry, profile);
  if (page) return stripMarkup(stripFoundrySecretBlocks(page.text?.content || ""));
  const journalBody = stripMarkup(journalText(entry));
  const legacy = String(profile?.body || "").trim();
  return journalBody || legacy;
}

async function ensureWorldSyncPage(entry, body = "", profile = {}) {
  if (!entry || !game.user?.isGM) return { profile, page: null };
  let page = getWorldSyncPage(entry, profile);
  const content = plainTextToJournalHtml(body);
  if (!page) page = entry.pages?.contents?.find((candidate) => candidate.type === "text") || null;
  if (!page) {
    const created = await entry.createEmbeddedDocuments("JournalEntryPage", [{
      name: "Known Information",
      type: "text",
      text: { format: CONST.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1, content },
      flags: { [MODULE_ID]: { [FLAGS.WORLD_SYNC_PAGE]: true } }
    }]);
    page = created?.[0] || null;
  } else {
    await page.update({ "text.format": CONST.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1, "text.content": content });
    if (globalThis.ATTestAI.flags(page).getFlag?.(MODULE_ID, FLAGS.WORLD_SYNC_PAGE) !== true) await globalThis.ATTestAI.flags(page).setFlag(MODULE_ID, FLAGS.WORLD_SYNC_PAGE, true);
  }
  return { profile: { ...profile, syncPageId: page?.id || String(profile?.syncPageId || "") }, page };
}

function normalizeCustomLink(link = {}) {
  return {
    label: String(link?.label || "").trim(),
    icon: String(link?.icon || "fa-link").trim() || "fa-link",
    target: String(link?.target || "").trim()
  };
}

function stripFoundrySecretBlocks(value = "") {
  const html = String(value || "");
  if (!html || game.user?.isGM) return html;

  // Foundry secret blocks are a presentation/security boundary for normal
  // Journal rendering. Tome must not flatten those hidden blocks into plain
  // summaries/search text for non-GM users. Remove them conservatively before
  // any stripMarkup/truncate/cross-link inference is performed.
  try {
    const host = globalThis.document?.createElement?.("div");
    if (host) {
      host.innerHTML = html;
      host.querySelectorAll?.(".secret, [data-secret='true']")?.forEach((node) => node.remove());
      return host.innerHTML;
    }
  } catch (_err) {
    // Fall through to a conservative string fallback.
  }

  return html
    .replace(/<(section|div|p|span)\b[^>]*class=["'][^"']*\bsecret\b[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(section|div|p|span)\b[^>]*data-secret=["']true["'][^>]*>[\s\S]*?<\/\1>/gi, " ");
}

function journalText(entry) {
  const pages = entry?.pages?.contents ?? [];
  return pages
    .map((page) => stripFoundrySecretBlocks(page?.text?.content ?? ""))
    .filter(Boolean)
    .join(" ");
}

function folderLineageNames(folder) {
  const names = [];
  let current = folder;
  const seen = new Set();

  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.push(String(current.name ?? "").toLowerCase());
    current = current.folder;
  }

  return names;
}

function journalInSection(entry,section) {
  const flagged = String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "type") ?? "").toLowerCase();
  return flagged === section || folderLineageNames(entry.folder).some((name) => name.includes(section));
}

function journalVisibleInSection(entry, section) {
  return journalInSection(entry, section) && canViewInTome(entry) &&
    (section !== "world" || !isWorldPlayerCharacter(entry, [], game.users.contents, actorFromWorldUuid));
}

function sectionEntries(section) {
  const normalized = section.toLowerCase();
  return game.journal.contents
    .filter(entry => journalVisibleInSection(entry, normalized))
    .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true }));
}

function sessionDisplayMeta(name = "") {
  const value = String(name || "").trim();
  const match = value.match(/^\s*session\s*0*(\d{1,4})\s*(?:[—–:-]\s*)?(.*)$/i);
  if (!match) return { number: null, title: value };
  return {
    number: Number(match[1]),
    title: String(match[2] || "").trim() || `Session ${Number(match[1])}`
  };
}

const QUEST_STATUSES = ["active", "dormant", "completed", "failed"];

function normalizeQuestStatus(status = "") {
  const normalized = String(status || "active").trim().toLowerCase();
  return QUEST_STATUSES.includes(normalized) ? normalized : "active";
}


const TOME_VISIBILITY = Object.freeze({
  inherit: { label: "Foundry access", description: "Respect Foundry ownership and show the entry when the user can normally see it." },
  gm: { label: "GM only in Tome", description: "Hide the entry from non-GM users inside Adventurer's Tome." }
});

function defaultTomeVisibility() {
  try {
    const value = String(tomeContextRead('default-visibility',()=>globalThis.ATTestAI.settings.get(MODULE_ID, "defaultTomeVisibility")) || "inherit").toLowerCase();
    return TOME_VISIBILITY[value] ? value : "inherit";
  } catch (_err) {
    return "inherit";
  }
}

function defaultTomeDiscovered() {
  try { return tomeContextRead('default-discovered',()=>globalThis.ATTestAI.settings.get(MODULE_ID, "defaultTomeDiscovered")) !== false; }
  catch (_err) { return true; }
}

function makeGmNoteId() {
  try { return foundry.utils.randomID(12); }
  catch (_err) { return `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`; }
}

function normalizeGmNote(note = {}) {
  const type = GM_NOTE_TYPES[String(note?.type || "reminder").toLowerCase()] ? String(note?.type || "reminder").toLowerCase() : "reminder";
  const status = GM_NOTE_STATUSES[String(note?.status || "open").toLowerCase()] ? String(note?.status || "open").toLowerCase() : "open";
  const sessionTarget = Number(note?.sessionTarget || 0);
  return {
    id: String(note?.id || makeGmNoteId()),
    title: String(note?.title || "GM Note").trim() || "GM Note",
    body: String(note?.body || note?.text || "").trim(),
    type,
    status,
    pinned: note?.pinned === true,
    trigger: String(note?.trigger || "").trim(),
    sessionTarget: Number.isFinite(sessionTarget) && sessionTarget > 0 ? Math.floor(sessionTarget) : null,
    createdAt: Number(note?.createdAt || Date.now()) || Date.now(),
    updatedAt: Number(note?.updatedAt || Date.now()) || Date.now()
  };
}

function normalizeGmNotes(access = {}) {
  const notes = Array.isArray(access?.notes) ? access.notes.map(normalizeGmNote).filter((note) => note.body || note.title !== "GM Note") : [];
  const legacy = String(access?.gmNotes || "").trim();
  if (!notes.length && legacy) {
    notes.push(normalizeGmNote({ id: "legacy-note", title: "GM Note", body: legacy, type: "reminder", status: "open" }));
  }
  return notes;
}

function privateVaultKey(document) {
  if (!document?.id) return "";
  const type = String(document.documentName || "document").toLowerCase();
  return `${type}:${document.id}`;
}

function resolvePrivateVaultKey(key = "") {
  const match = String(key || "").match(/^(actor|journalentry):(.+)$/i);
  if (!match) return null;
  return match[1].toLowerCase() === "actor" ? (game.actors.get(match[2]) || null) : (game.journal.get(match[2]) || null);
}

function getPrivateVault() {
  if (!game.user?.isGM) return {};
  try {
    const parsed = tomeContextRead('private-vault',()=>safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, PRIVATE_VAULT_SETTING), {}));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_err) {
    return {};
  }
}

function normalizeGmWorkspace(raw = {}) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const presetRaw = String(source.preset || "");
  const preset = NOTEBOOK_PRESETS[presetRaw] ? presetRaw : (presetRaw === "custom" ? "custom" : "standard");
  return {
    scratchpad: String(source.scratchpad || ""),
    notes: Array.isArray(source.notes) ? source.notes.map(normalizeGmNote) : [],
    pads: Array.isArray(source.pads) ? source.pads.map(normalizeNotebookPad).slice(0, 24) : [],
    layout: normalizeNotebookLayout(source.layout),
    preset
  };
}

function emptyGmWorkspace() {
  return { scratchpad: "", notes: [], pads: [], layout: defaultNotebookLayout("standard"), preset: "standard" };
}

function getGmWorkspace() {
  if (!game.user?.isGM) return emptyGmWorkspace();
  try {
    return normalizeGmWorkspace(safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, PRIVATE_GM_WORKSPACE_SETTING), {}));
  } catch (_err) {
    return emptyGmWorkspace();
  }
}

async function setGmWorkspace(patch = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can change the private GM workspace.");
  const current = getGmWorkspace();
  const next = normalizeGmWorkspace({
    scratchpad: Object.hasOwn(patch, "scratchpad") ? patch.scratchpad : current.scratchpad,
    notes: Array.isArray(patch.notes) ? patch.notes : current.notes,
    pads: Array.isArray(patch.pads) ? patch.pads : current.pads,
    layout: Array.isArray(patch.layout) ? patch.layout : current.layout,
    preset: Object.hasOwn(patch, "preset") ? patch.preset : current.preset
  });
  await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_GM_WORKSPACE_SETTING, JSON.stringify(next));
  return next;
}

function getPrivateOverlay(document) {
  if (!game.user?.isGM || !document?.id) return { notes: [], facts: [], relations: [] };
  const raw = getPrivateVault()[privateVaultKey(document)];
  const overlay = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    notes: globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault?.notes(document) ?? (Array.isArray(overlay.notes) ? overlay.notes.map(normalizeGmNote) : []),
    facts: Array.isArray(overlay.facts) ? foundry.utils.deepClone(overlay.facts) : [],
    relations: Array.isArray(overlay.relations) ? foundry.utils.deepClone(overlay.relations) : []
  };
}

async function setPrivateOverlay(document, patch = {}) {
  const shared=globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault;
  if(shared&&Array.isArray(patch.notes)){
    const saved=await shared.saveNotes(document,patch.notes);
    if(!saved.legacySynced)ui.notifications.warn("GM notes saved. GM Notebook synchronization is pending.");
    if(!Object.hasOwn(patch,"facts")&&!Object.hasOwn(patch,"relations"))return getPrivateOverlay(document);
  }
  if (!game.user?.isGM) throw new Error("Only a GM can change private Adventurer's Tome data.");
  if (!document?.id) throw new Error("A Foundry Document is required.");
  const vault = getPrivateVault();
  const key = privateVaultKey(document);
  const current = getPrivateOverlay(document);
  const next = {
    notes: Array.isArray(patch.notes) ? patch.notes.map(normalizeGmNote) : current.notes,
    facts: Array.isArray(patch.facts) ? foundry.utils.deepClone(patch.facts) : current.facts,
    relations: Array.isArray(patch.relations) ? foundry.utils.deepClone(patch.relations) : current.relations
  };
  if (!next.notes.length && !next.facts.length && !next.relations.length) delete vault[key];
  else vault[key] = next;
  await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_VAULT_SETTING, JSON.stringify(vault));
  return next;
}

function publicAccessData(document) {
  const raw = globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, FLAGS.ACCESS);
  const access = raw && typeof raw === "object" ? raw : {};
  const visibilityRaw = String(access.visibility ?? defaultTomeVisibility()).toLowerCase();
  return {
    visibility: TOME_VISIBILITY[visibilityRaw] ? visibilityRaw : "inherit",
    discovered: access.discovered == null ? defaultTomeDiscovered() : access.discovered !== false
  };
}

function getTomeAccess(document) {
  const publicAccess = publicAccessData(document);
  let notes = [];
  if (game.user?.isGM) {
    const overlay = getPrivateOverlay(document);
    notes = globalThis.AdventurersTomeVaultSecurity ? overlay.notes : (overlay.notes.length ? overlay.notes : normalizeGmNotes(globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, FLAGS.ACCESS) || {}));
  }
  return {
    ...publicAccess,
    gmNotes: game.user?.isGM ? String(notes[0]?.body || "").trim() : "",
    notes
  };
}

async function saveTomeAccess(document, { visibility = "inherit", discovered = true, notes = null } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can change Adventurer's Tome access metadata.");
  const normalizedVisibility = TOME_VISIBILITY[String(visibility || "inherit")] ? String(visibility) : "inherit";
  await globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.ACCESS, { visibility: normalizedVisibility, discovered: discovered !== false });
  if (Array.isArray(notes)) await setPrivateOverlay(document, { notes });
  return getTomeAccess(document);
}

function semanticProjectionOf(document) {
  const raw = globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, "semanticProjection");
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
}

function actorFromWorldUuid(uuid) {
  const value = String(uuid || "").trim();
  if (!value.startsWith("Actor.")) return null;
  return game.actors?.get(value.slice(6)) || null;
}

function userCanObserveDocument(document, user = game.user) {
  if (!document || !user) return false;
  if (user.isGM) return true;
  const observer = CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2;
  try {
    return document.testUserPermission?.(user, observer) === true;
  } catch (_error) {
    return false;
  }
}

function semanticContactEvidenceVisible(document, user = game.user) {
  const projection = semanticProjectionOf(document);
  if (!projection || projection.kind !== "contact") return true;
  if (!user || user.isGM) return true;

  // Explicit GM sharing authorizes the Contact itself. Its relationship owner
  // need not become visible; automatic Contacts still follow live evidence.
  if (projection.permissionOverride === true) return userCanObserveDocument(document, user);
  const evidenceUuids = Array.from(new Set([
    String(projection.sourceUuid || "").trim(),
    String(projection.linkedUuid || "").trim(),
    ...(Array.isArray(projection.permissionSourceUuids) ? projection.permissionSourceUuids.map((value) => String(value || "").trim()) : [])
  ].filter(Boolean)));

  // Automatic semantic Contacts should always retain at least their source
  // Actor UUID. Fail closed if older/corrupt managed projection metadata does
  // not provide permission evidence.
  if (!evidenceUuids.length) return false;

  for (const uuid of evidenceUuids) {
    if (!uuid.startsWith("Actor.")) continue;
    const actor = actorFromWorldUuid(uuid);
    if (!actor || !userCanObserveDocument(actor, user)) return false;
  }

  return true;
}

function canViewInTome(document, user = game.user) {
  if (!document) return false;
  if(globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID,'vaultInboxV1'))return false;
  if (globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID,'chronicleV1') || globalThis.ATTestAI.flags(document.parent)?.getFlag?.(MODULE_ID,'chronicleV1')) return false;
  if (user?.isGM) return true;
  if (globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, "gapWorld") || globalThis.ATTestAI.flags(document.parent)?.getFlag?.(MODULE_ID, "gapWorld")) return false;
  // Group membership shares the public Tome profile using native LIMITED access.
  if(canReadPartyProfile(document,user,{actors:game.actors.contents,users:game.users.contents,legacyIds:getLegacyGroupActorIds()}))return true;
  // Tome renders full campaign content, so require Foundry OBSERVER or better.
  // LIMITED visibility is intentionally not enough, which prevents Tome from
  // exposing more content than the underlying Foundry document permission.
  if (!userCanObserveDocument(document, user)) return false;

  // Defense in depth for automatic semantic Contact projections: even if a
  // Journal's persisted ownership is stale, every Tome surface re-checks the
  // live source/target Actor evidence for the current viewer.
  if (!semanticContactEvidenceVisible(document, user)) return false;

  const access = getTomeAccess(document);
  if (access.visibility === "gm") return false;
  if (!access.discovered) return false;
  return true;
}

function foundryOwnershipLabel(document) {
  const level = Number(document?.ownership?.default ?? CONST.DOCUMENT_OWNERSHIP_LEVELS?.NONE ?? 0);
  const levels = CONST.DOCUMENT_OWNERSHIP_LEVELS || {};
  if (level >= Number(levels.OWNER ?? 3)) return "Owner";
  if (level >= Number(levels.OBSERVER ?? 2)) return "Observer";
  if (level >= Number(levels.LIMITED ?? 1)) return "Limited";
  return "None";
}

function gmNoteView(note, includeOptions = true) {
  const view = {
    ...note,
    typeLabel: GM_NOTE_TYPES[note.type]?.label || "Note",
    typeIcon: GM_NOTE_TYPES[note.type]?.icon || "fa-note-sticky",
    statusLabel: GM_NOTE_STATUSES[note.status]?.label || "Open"
  };
  if (!includeOptions) return view;
  return {...view,
    typeOptions: Object.entries(GM_NOTE_TYPES).map(([id, meta]) => ({ id, ...meta, selected: note.type === id })),
    statusOptions: Object.entries(GM_NOTE_STATUSES).map(([id, meta]) => ({ id, ...meta, selected: note.status === id }))
  };
}

function accessView(document) {
  const access = getTomeAccess(document);
  const notes = access.notes.map(note => gmNoteView(note));
  return {
    ...access,
    notes,
    openNotes: notes.filter((note) => note.status !== "resolved"),
    resolvedNotes: notes.filter((note) => note.status === "resolved"),
    noteCount: notes.length,
    gmOnly: access.visibility === "gm",
    undiscovered: access.discovered === false,
    restricted: access.visibility === "gm" || access.discovered === false,
    foundryDefault: foundryOwnershipLabel(document),
    foundryVisibleToCurrentUser: Boolean(document?.visible),
    visibilityOptions: Object.entries(TOME_VISIBILITY).map(([id, meta]) => ({ id, ...meta, selected: access.visibility === id }))
  };
}

function factVisibility(value) {
  return String(value || "players").toLowerCase() === "gm" ? "gm" : "players";
}

function entryView(entry, extra = {}, {includeAccess = true} = {}) {
  const raw = journalText(entry);
  const session = sessionDisplayMeta(entry.name);
  const flaggedSummary = String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "summary") ?? "").trim();
  const sessionSummary = session.number != null
    ? extractMarkdownSection(raw, ["Summary", "Sammanfattning", "Session summary", "Sessionssammanfattning"])
    : "";
  const summarySource = flaggedSummary || sessionSummary || raw || entry.name;
  const summary = truncate(summarySource, 220);
  const configuredQuestStatus = (() => { try { return globalThis.ATTestAI.settings.get(MODULE_ID, "defaultQuestStatus") || "active"; } catch (_err) { return "active"; } })();
  const status = normalizeQuestStatus(String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "status") ?? configuredQuestStatus));

  return {
    id: entry.id,
    name: entry.name,
    img: entry.img || null,
    summary,
    homeSummary: truncate(summarySource, 112),
    listSummary: truncate(summarySource, 150),
    sessionNumber: session.number,
    displayTitle: session.title,
    status,
    statusLabel: displayQuestStatus(status),
    featured: Boolean(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "featured")),
    ...(includeAccess ? {access: accessView(entry)} : {}),
    ...extra
  };
}


function sessionListItems(value = "") {
  const items = [];
  for (const rawLine of String(value || "").replace(/\r\n?/g, "\n").split("\n")) {
    const match = rawLine.match(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/);
    if (!match) continue;
    const clean = stripInlineMarkdown(match[1])
      .replace(/^\s*[@#]/, "")
      .replace(/\s*(?:\||—|–)\s*.*$/, "")
      .trim();
    if (clean) items.push(clean);
  }
  return items;
}

function sessionSectionItems(raw = "", labels = []) {
  const section = extractMarkdownSection(raw, labels);
  return sessionListItems(section);
}

function matchesReferenceName(value = "", candidate = "") {
  const a = normalizeImportName(value);
  const b = normalizeImportName(candidate);
  if (!a || !b) return false;
  if (a === b) return true;
  return a.includes(b) || b.includes(a);
}

function sessionReferenceCandidates(raw = "", candidates = [], labels = [], limit = 8) {
  const explicit = sessionSectionItems(raw, labels);
  const rawNormalized = normalizeImportName(raw);
  const selected = [];
  const seen = new Set();

  const add = (candidate) => {
    if (!candidate || seen.has(candidate.id)) return;
    seen.add(candidate.id);
    selected.push(candidate);
  };

  for (const item of explicit) {
    const match = candidates.find((candidate) => matchesReferenceName(item, candidate.name));
    if (match) add(match);
    if (selected.length >= limit) return selected;
  }

  // Fallback for ordinary prose and older sessions: link only full document names
  // that are actually mentioned. This deliberately avoids fuzzy token matching,
  // keeping cross-links conservative instead of inventing associations.
  for (const candidate of candidates) {
    const name = normalizeImportName(candidate.name);
    if (name.length < 4) continue;
    if (rawNormalized.includes(name)) add(candidate);
    if (selected.length >= limit) break;
  }
  return selected;
}

function uniqueById(items = []) {
  const seen = new Set();
  return items.filter((item) => {
    if (!item?.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function campaignWorldProjectionIdForAuthorityUuid(authorityUuid = "") {
  const wanted = String(authorityUuid || "").trim();
  if (!wanted) return "";

  for (const journal of game.journal?.contents || []) {
    if(isWorldPlayerCharacter(journal,game.actors.contents,game.users.contents))continue;
    const backend = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, "backendProjectionV1");
    if (backend?.managed === true && String(backend?.sourceUuid || "").trim() === wanted) return journal.id;

    const semantic = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, "semanticProjection");
    if (String(semantic?.linkedUuid || "").trim() === wanted) return journal.id;

    const profile = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, "worldProfile");
    if (String(profile?.sourceUuid || "").trim() === wanted) return journal.id;
    if (wanted.startsWith("Actor.") && String(profile?.actorId || "").trim() === wanted.slice(6)) return journal.id;
    if (wanted.startsWith("Item.") && String(profile?.itemId || "").trim() === wanted.slice(5)) return journal.id;
  }

  return "";
}

function getTomeLinks(document) {
  const raw = globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, FLAGS.LINKS);
  const links = raw && typeof raw === "object" ? raw : {};
  const canonicalRaw = globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, "campaignEntityLinksV1");
  const canonical = canonicalRaw && typeof canonicalRaw === "object" && !Array.isArray(canonicalRaw) ? canonicalRaw : {};
  const normalize = (value) => Array.isArray(value) ? [...new Set(value.map((id) => String(id || "").trim()).filter(Boolean))] : [];

  const actorIds = new Set(normalize(links.actors));
  for (const uuid of normalize(canonical.actorUuids)) {
    const match = /^Actor\.([^.]+)$/.exec(uuid);
    if (match) actorIds.add(match[1]);
  }

  const worldIds = new Set(normalize(links.world));
  for (const uuid of normalize(canonical.entityUuids)) {
    const actor = /^Actor\.([^.]+)$/.exec(uuid);
    const actorDocument = actor ? game.actors?.get(actor[1]) : null;
    if (actorDocument && (game.user?.isGM || userCanObserveDocument(actorDocument, game.user))) {
      actorIds.add(actor[1]);
      continue;
    }
    const match = /^JournalEntry\.([^.]+)$/.exec(uuid);
    if (match) {
      worldIds.add(match[1]);
      continue;
    }

    const projectionId = campaignWorldProjectionIdForAuthorityUuid(uuid);
    if (projectionId) worldIds.add(projectionId);
  }

  // Present a proven Actor identity once, regardless of which legacy/category
  // track stored the link. Never collapse independent documents by name.
  const identityApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignIdentityReconciliation;
  for (const id of worldIds) {
    const identity = identityApi?.identityFor?.({ canonicalUuid:`JournalEntry.${id}` });
    const actor = /^Actor\.([^.]+)$/.exec(String(identity?.authorityUuid || ""));
    const actorDocument = actor ? game.actors?.get(actor[1]) : null;
    if (actorDocument && (game.user?.isGM || userCanObserveDocument(actorDocument, game.user))) {
      actorIds.add(actor[1]);
      worldIds.delete(id);
    }
  }

  return {
    sessions: normalize(links.sessions),
    quests: normalize(links.quests),
    world:[...worldIds],
    actors:[...actorIds]
  };
}

function textMentionsName(text = "", name = "") {
  const needle = normalizeImportName(name);
  if (!needle || needle.length < 4) return false;
  return normalizeImportName(text).includes(needle);
}

function actorProfileText(actor) {
  const profile = getActorProfile(actor);
  if (!profile) return "";
  const relationText = profile.relations.map((relation) => {
    const target = game.actors.get(relation.actorId);
    return [relation.label, relation.note, target?.name].filter(Boolean).join(" ");
  }).join(" ");
  return [
    actor.name, profile.title, profile.subtitle, profile.summary, profile.biography, profile.motto,
    ...profile.facts.flatMap((fact) => [fact.label, fact.value]), relationText
  ].filter(Boolean).join(" ");
}

function worldProfileText(entry) {
  const profile = getWorldProfile(entry);
  return [entry?.name, profile?.subtitle, profile?.summary, profile?.body, journalText(entry), ...(profile?.facts || []).flatMap((fact) => [fact.label, fact.value])].filter(Boolean).join(" ");
}

function campaignMemoryTargetMeta(targetUuid = "", targetKind = "", targetName = "") {
  const uuid = String(targetUuid || "").trim();
  const rawKind = String(targetKind || "unknown").trim().toLowerCase();
  const normalizedKind = rawKind === "actor" || rawKind === "character" || rawKind === "npc" || rawKind === "adventurer"
    ? "character"
    : rawKind === "place" ? "location"
      : rawKind || "unknown";

  const icon = normalizedKind === "character" ? "fa-user"
    : normalizedKind === "faction" ? "fa-flag"
      : normalizedKind === "location" ? "fa-location-dot"
        : normalizedKind === "item" ? "fa-gem"
          : normalizedKind === "lore" ? "fa-book"
            : "fa-circle-nodes";

  const label = normalizedKind === "character" ? "Character"
    : normalizedKind === "faction" ? "Faction"
      : normalizedKind === "location" ? "Location"
        : normalizedKind === "item" ? "Item"
          : normalizedKind === "lore" ? "Lore"
            : normalizedKind === "world" ? "World"
              : "Entity";

  return {
    targetUuid:uuid,
    targetKind:normalizedKind,
    targetKindLabel:label,
    targetIcon:icon,
    targetName:String(targetName || "").trim() || "Unresolved entity",
    hasTarget:Boolean(uuid)
  };
}

function campaignMemoryRelationMeta(row = {}) {
  const relationState = String(row.relationState || "").trim().toLowerCase();
  const resolutionState = String(row.resolutionState || "").trim().toLowerCase();
  const historical = row.active === false;


  if (relationState === "ambiguous" || resolutionState === "ambiguous") {
    return { relationGroup:"unresolved", relationLabel:"Ambiguous", relationIcon:"fa-triangle-exclamation" };
  }
  if (!row.targetUuid || relationState === "unresolved" || resolutionState === "unresolved") {
    return { relationGroup:"unresolved", relationLabel:"Unresolved", relationIcon:"fa-circle-question" };
  }
  if (relationState.includes("review")) {
    return { relationGroup:"review", relationLabel:"Mentioned · review", relationIcon:"fa-magnifying-glass" };
  }
  if (row.linkedAtSync === true || relationState.includes("linked")) {
    return { relationGroup:"linked", relationLabel:historical ? "Historical linked mention" : "Linked + Mentioned", relationIcon:"fa-link" };
  }
  return { relationGroup:"mentioned", relationLabel:historical ? "Historical mention" : "Mentioned", relationIcon:"fa-comment-dots" };
}

function campaignQueueDerivedRefresh(reason) {
  try {return globalThis.AdventurersTomeIndex?.request?.(reason) === true;}
  catch(error) {console.warn('Tome: derived work could not be queued; using the direct refresh.',error);return false;}
}

function campaignMemorySearchView() {
  const reviewToken=globalThis.AdventurersTomeReviewDecision?.beginPhase("memory-view");
  try {
  if (!game.user?.isGM) return null;
  const evidenceApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionEvidence || null;
  const snapshot = evidenceApi?.snapshot?.() || null;
  const records = Array.isArray(snapshot?.records) ? snapshot.records : [];

  const rows = records.map((row) => {
    const target = campaignMemoryTargetMeta(row.targetUuid, row.targetKind, row.targetName || row.mentionText);
    const relation = campaignMemoryRelationMeta(row);
    const sourceKind = String(row.sourceKind || "source").trim().toLowerCase();
    const lifecycle = row.active === false ? "historical" : "active";
    const sourceLabel = sourceKind === "session" ? "Session" : sourceKind === "quest" ? "Quest" : "Source";
    const sourceIcon = sourceKind === "session" ? "fa-book-open" : sourceKind === "quest" ? "fa-diamond" : "fa-file-lines";
    const sourceAction = sourceKind === "session" ? "selectSession" : sourceKind === "quest" ? "openQuestDetail" : "openJournal";
    const sourceJournalId = String(row.sourceUuid || "").replace(/^JournalEntry\./, "");
    const pageUuid = String(row.sourcePageUuid || "").trim();

    const searchText = [
      row.targetName,
      row.mentionText,
      row.snippet,
      row.sourceName,
      row.pageName,
      target.targetKindLabel,
      relation.relationLabel,
      sourceLabel,
      lifecycle,
      row.outcome, row.outcomeReason
    ].filter(Boolean).join(" ").toLowerCase();

    return {
      ...row,
      ...target,
      ...relation,
      lifecycle,
      historical:lifecycle === "historical",
      lifecycleLabel:lifecycle === "historical" ? "Historical" : "Active",
      sourceKind,
      sourceLabel,
      sourceIcon,
      sourceAction,
      sourceJournalId,
      sourcePageUuid:pageUuid,
      mentionTypeLabel:row.mentionType === "explicit-reference" ? "Explicit reference" : "Prose mention",
      searchText,
      sortNewest:Number(row.lastSeenAt || row.firstSeenAt || 0),
      sortOldest:Number(row.firstSeenAt || 0),
      sortFirst:Number(row.firstSeenAt || 0),
      sortLast:Number(row.lastSeenAt || 0)
    };
  });

  const targetKinds = [...new Set(rows.map((row) => row.targetKind).filter((kind) => kind && kind !== "unknown"))]
    .sort()
    .map((kind) => {
      const sample = rows.find((row) => row.targetKind === kind);
      return { key:kind, label:sample?.targetKindLabel || kind, count:rows.filter((row) => row.targetKind === kind).length };
    });

  return {
    rows,
    total:rows.length,
    active:rows.filter((row) => row.lifecycle === "active").length,
    historical:rows.filter((row) => row.lifecycle === "historical").length,
    linked:rows.filter((row) => row.relationGroup === "linked").length,
    unresolved:rows.filter((row) => row.relationGroup === "unresolved").length,
    targetKinds
  };
  } finally {globalThis.AdventurersTomeReviewDecision?.endPhase(reviewToken);}
}

function campaignDecisionCandidateMeta(raw = {}, contextText = "") {
  const target = raw?.target || raw || {};
  const uuid = String(target.canonicalUuid || target.uuid || "").trim();
  const name = String(target.name || "Unknown identity").trim();
  const kind = String(target.kind || "entity").trim().toLowerCase();
  const foundryMeta = target.foundry && typeof target.foundry === "object" ? target.foundry : {};
  let detail = "";
  let icon = "fa-circle-nodes";
  let img = "";
  var extraFacts = [];
  var extraRelations = [];
  const briefItems = [];
  let briefSummary = "";
  const contextTerms = [];

  if (uuid.startsWith("Actor.")) {
    icon = "fa-user";
    const actor = game.actors?.get(uuid.slice(6)) || null;
    const profile = actor ? getActorProfile(actor) : null;
    img = String(actor?.img || "").trim();
    const facts = Array.isArray(profile?.facts)
      ? profile.facts.slice(0, 4).map((fact) => ({
          display:[fact.label, fact.value].filter(Boolean).join(": "),
          value:String(fact.value || "").trim()
        }))
      : [];
    detail = [profile?.title, profile?.subtitle, ...facts.slice(0, 2).map((fact) => fact.display)].filter(Boolean).join(" · ");
    contextTerms.push(profile?.title, profile?.subtitle, ...facts.map((fact) => fact.value));
    if (!detail) detail = [actor?.folder?.name, actor?.type || "Actor", `ID ${uuid.split(".").pop()?.slice(-6) || "unknown"}`].filter(Boolean).join(" · ");
    var extraFacts = facts.map((fact) => fact.display).filter(Boolean).slice(0, 8);
    var extraRelations = Array.isArray(profile?.relations)
      ? profile.relations.slice(0, 6).map((relation) => {
          const targetActor = game.actors?.get(relation.actorId) || null;
          return [relation.label, targetActor?.name || relation.actorId, relation.note].filter(Boolean).join(" · ");
        }).filter(Boolean)
      : [];

    const roleLabel = [profile?.title, profile?.subtitle].filter(Boolean).join(" · ") || String(actor?.type || "Actor");
    if (roleLabel) briefItems.push({ label:"Role / type", value:roleLabel, icon:"fa-user-tag" });

    const factRows = Array.isArray(profile?.facts) ? profile.facts : [];
    const pickFact = (patterns = []) => factRows.find((fact) => patterns.some((pattern) => pattern.test(String(fact?.label || ""))))?.value || "";
    const faction = pickFact([/faction/i,/allegiance/i,/group/i,/organisation/i,/organization/i,/company/i,/order/i]);
    const location = pickFact([/location/i,/home/i,/region/i,/base/i,/from/i,/residence/i,/place/i]);
    const occupation = pickFact([/occupation/i,/profession/i,/job/i,/role/i,/title/i]);
    if (occupation && !roleLabel.toLowerCase().includes(String(occupation).toLowerCase())) briefItems.push({ label:"Occupation", value:String(occupation), icon:"fa-briefcase" });
    if (faction) briefItems.push({ label:"Faction / group", value:String(faction), icon:"fa-flag" });
    if (location) briefItems.push({ label:"Location", value:String(location), icon:"fa-location-dot" });

    if (extraRelations.length) briefItems.push({ label:"Relations", value:extraRelations.slice(0, 3).join(" • "), icon:"fa-people-arrows" });

    const linkedContacts = game.journal?.contents?.filter?.((entry) => {
      const worldProfile = getWorldProfile(entry);
      return worldProfile?.category === "contact" && String(worldProfile.actorId || "") === String(actor?.id || "");
    }) || [];
    if (linkedContacts.length) briefItems.push({ label:"Contact entries", value:linkedContacts.slice(0, 3).map((entry) => entry.name).join(" • "), icon:"fa-address-card" });

    briefSummary = String(profile?.summary || "").trim();
  } else if (uuid.startsWith("JournalEntry.")) {
    icon = kind === "location" ? "fa-location-dot" : kind === "faction" ? "fa-flag" : "fa-book";
    const entry = game.journal?.get(uuid.slice("JournalEntry.".length)) || null;
    const profile = entry ? getWorldProfile(entry) : null;
    img = String(profile?.heroImage || "").trim();
    detail = [profile?.subtitle, profile?.category, entry?.folder?.name].filter(Boolean).join(" · ");
    contextTerms.push(profile?.subtitle, profile?.category, profile?.summary);
    var extraFacts = Array.isArray(profile?.facts) ? profile.facts.slice(0, 8).map((fact) => [fact.label, fact.value].filter(Boolean).join(": ")).filter(Boolean) : [];
    var extraRelations = [];

    const categoryLabel = WORLD_CATEGORIES[profile?.category]?.label || profile?.category || kind || "World entry";
    briefItems.push({ label:"Type", value:String(categoryLabel), icon:WORLD_CATEGORIES[profile?.category]?.icon || icon });
    if (profile?.subtitle) briefItems.push({ label:"Known as", value:String(profile.subtitle), icon:"fa-tag" });
    if (entry?.folder?.name) briefItems.push({ label:"Folder / group", value:String(entry.folder.name), icon:"fa-folder" });

    if (profile?.category === "contact") {
      const identity=globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignIdentityReconciliation?.identityFor?.({canonicalUuid:entry.uuid});
      const linkedActor = identity?.authorityUuid?.startsWith("Actor.") ? game.actors?.get(identity.authorityUuid.slice(6)) : null;
      if (linkedActor) {
        const linkedProfile = getActorProfile(linkedActor);
        briefItems.push({
          label:"Linked person",
          value:[linkedActor.name, linkedProfile?.title || linkedProfile?.subtitle].filter(Boolean).join(" · "),
          icon:"fa-user"
        });
      } else {
        briefItems.push({ label:"Linked person", value:"No Actor linked yet", icon:"fa-user-slash" });
      }
    }

    const worldFacts = Array.isArray(profile?.facts) ? profile.facts : [];
    const briefingFacts = [...worldFacts].sort((a, b) => {
      const useful = (fact) => /role|profession|occupation|faction|organization|organisation|location|relation/i.test(String(fact?.label || ""));
      return Number(useful(b)) - Number(useful(a));
    });
    for (const fact of briefingFacts.slice(0, 6)) {
      const label = String(fact?.label || "").trim();
      const value = String(fact?.value || "").trim();
      if (!value || /^foundry link$/i.test(label)) continue;
      briefItems.push({ label:label || "Fact", value, icon:"fa-circle-info" });
    }
    briefSummary = String(profile?.summary || "").trim();
  } else if (uuid.startsWith("Item.")) {
    icon = "fa-gem";
    const item = game.items?.get(uuid.slice(5)) || null;
    img = String(item?.img || "").trim();
    detail = [item?.type, item?.folder?.name].filter(Boolean).join(" · ");
    contextTerms.push(item?.type, item?.folder?.name);
    var extraFacts = [item?.type, item?.folder?.name].filter(Boolean);
    var extraRelations = [];
    briefItems.push({ label:"Type", value:String(item?.type || "Item"), icon:"fa-gem" });
    if (item?.folder?.name) briefItems.push({ label:"Folder / group", value:String(item.folder.name), icon:"fa-folder" });
  }

  if (!detail && Array.isArray(foundryMeta.folderPath)) detail = foundryMeta.folderPath.filter(Boolean).slice(-2).join(" › ");
  if (!detail) detail = kind === "unknown" ? "Existing campaign identity" : kind.replace(/(^|[-_ ])\w/g, (m) => m.toUpperCase());

  const reasons = Array.isArray(raw?.reasons) ? raw.reasons : [];
  const usefulReason = reasons.find((reason) => !["name-exact","name-similar"].includes(String(reason?.type || ""))) || reasons[0] || null;

  const context = normalizeImportName(contextText || "");
  const candidateName = normalizeImportName(name);
  const matchedTerms = [...new Set(contextTerms
    .flatMap((value) => String(value || "").split(/[^\p{L}\p{N}]+/u))
    .map((value) => normalizeImportName(value))
    .filter((value) => value.length >= 4 && value !== candidateName && context.includes(value))
  )].slice(0, 3);
  const contextBoost = Math.min(36, matchedTerms.length * 18);
  const baseScore = Number(raw?.score || 0);

  const evidenceApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionEvidence || null;
  const learningApi=globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning;
  const historyRows=uuid && evidenceApi?.recordsForTarget
    ? (evidenceApi.recordsForTarget(uuid,{includeHistorical:true,sort:'newest'})||[]).filter(row=>!learningApi?.isSourceTargetRemoved?.(row.sourceUuid,uuid)):[];
  const historicalSources=game.user.isGM?[...new Map(historyRows.filter(row=>row.sourceUuid).map(row=>[row.sourceUuid,
    {sourceUuid:row.sourceUuid,sourceName:row.sourceName||'Campaign source',targetUuid:uuid,targetName:name}])).values()]:[];
  const previousMentions = uuid && evidenceApi?.recordsForTarget
    ? historyRows
        .slice(0, 5)
        .map((row) => [row.sourceName, row.pageName].filter(Boolean).join(" · "))
        .filter(Boolean)
    : [];

  if (previousMentions.length) {
    briefItems.push({ label:"Previously seen", value:previousMentions.slice(0, 3).join(" • "), icon:"fa-clock-rotate-left" });
  }
  const visibleBriefItems = briefItems.filter((row) => row?.value);
  const hasUsefulBriefing = Boolean(visibleBriefItems.length || briefSummary);

  return {
    uuid,
    name,
    kind,
    icon,
    img,
    detail:detail || `Existing identity · ${uuid.split(".").pop()?.slice(-6) || "unknown"}`,
    score:baseScore + contextBoost,
    baseScore,
    contextBoost,
    reason:matchedTerms.length
      ? `Source context also matches: ${matchedTerms.join(", ")}`
      : String(usefulReason?.detail || "").trim(),
    recommended:false,
    extraFacts,
    extraRelations,
    previousMentions,
    historicalSources,
    briefItems:visibleBriefItems,
    briefSummary,
    hasUsefulBriefing,
    briefingEmpty:!hasUsefulBriefing,
    canReviewSourceFacts:uuid.startsWith('JournalEntry.') && Boolean(globalThis.ATTestAI.flags(game.journal?.get(uuid.slice(13)))?.getFlag?.(MODULE_ID,'worldProfile')),
    hasMoreInfo:Boolean(extraFacts.length || extraRelations.length || previousMentions.length)
  };
}

function campaignDecisionRawMention(row = {}) {
  const api = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionDiscovery || null;
  const snapshot = api?.snapshot?.() || null;
  const rows = Array.isArray(snapshot?.mentions) ? snapshot.mentions : [];
  const sourceUuid = String(row.sourceUuid || "").trim();
  const pageUuid = String(row.sourcePageUuid || "").trim();
  const mention = normalizeImportName(row.mentionText || row.targetName || "");
  if (!sourceUuid || !mention) return null;

  const matches = rows.filter((candidate) => {
    if (String(candidate?.sourceJournalUuid || "") !== sourceUuid) return false;
    if (pageUuid && String(candidate?.sourcePageUuid || "") !== pageUuid) return false;
    return normalizeImportName(candidate?.text || "") === mention;
  });

  if (!matches.length) return null;
  if (Number.isFinite(Number(row.start))) {
    matches.sort((a, b) => Math.abs(Number(a?.source?.start || 0) - Number(row.start)) - Math.abs(Number(b?.source?.start || 0) - Number(row.start)));
  }
  return matches[0] || null;
}

function campaignDecisionQuestion(row = {}) {
  const name = String(row.mentionText || row.targetName || "this mention").trim();
  if (row.isAmbiguous) return `Which existing identity does “${name}” mean here?`;
  if (row.worldReference) return `Add “${row.worldReference.name}” as a ${row.worldReference.kind} in this campaign?`;
  if (row.isUnresolved) return `What is “${name}” referring to?`;
  if (row.isReview) return `Should “${name}” become a canonical Campaign Link?`;
  return `What should Tome do with “${name}”?`;
}

function campaignAnalysisView(memorySearch = null, sourceUuid = "", {details=true} = {}) {
  const reviewToken=globalThis.AdventurersTomeReviewDecision?.beginPhase("review-queue");
  globalThis.AdventurersTomeReviewDecision?.count("review-queue","reviewRebuilds");
  try {
  if (!game.user?.isGM) return null;
  const memory = memorySearch || campaignMemorySearchView();
  const learning = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning || null;
  let knownAliases;
  const sourceFilter = String(sourceUuid || "").trim();
  const activeRows = Array.isArray(memory?.rows)
    ? memory.rows.filter((row) => {
        if (sourceFilter && String(row.sourceUuid || "") !== sourceFilter && String(row.sourcePageUuid || "") !== sourceFilter) return false;
        if (row.lifecycle !== "active") return false;
        const learned = learning?.decisionFor?.(row.mentionText || row.targetName, { sourceUuid:row.sourceUuid }) || null;
        if(["source-ignored","suppressed"].includes(String(learned?.action || "")))return false;
        // A committed source choice resolves this question immediately. The
        // derived ledger may still show its previous state while work is queued.
        if(['unresolved','review'].includes(row.relationGroup) && learned?.sourceUuid===row.sourceUuid
          && (learned.sourceChoice || learned.action==='created') && learned.targetUuid) {
          const [kind,id]=String(learned.targetUuid).split('.');
          const exists=({Actor:game.actors,Item:game.items,JournalEntry:game.journal,Scene:game.scenes})[kind]?.get(id);
          if(exists && globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignEntityLinks?.hasCanonicalLink?.({sourceUuid:row.sourceUuid,targetUuid:learned.targetUuid}))return false;
        }
        return true;
      })
    : [];

  const priorityFor = (row) => {
    if (row.relationLabel === "Ambiguous") return 0;
    if (row.relationLabel === "Unresolved") return 1;
    if (row.relationGroup === "review") return 2;
    if (row.relationGroup === "mentioned") return 3;
    return 9;
  };

  const groupRows = (rows = []) => {
    const groups = new Map();
    for (const row of rows) {
      const identity = String(row.targetUuid || "").trim()
        || normalizeImportName(row.targetName || row.mentionText || row.snippet || "unresolved");
      const key = `${row.relationGroup || "mentioned"}|${row.relationLabel || ""}|${identity}|${row.sourceUuid || ""}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }

    return [...groups.values()].map((group) => {
      const sorted = [...group].sort((a, b) => Number(b.lastSeenAt || b.firstSeenAt || 0) - Number(a.lastSeenAt || a.firstSeenAt || 0));
      const latest = sorted[0];
      const sourceUuids = new Set(group.map((row) => String(row.sourceUuid || "")).filter(Boolean));
      const evidenceCount = group.reduce((sum, row) => sum + Math.max(1, Number(row.evidenceCount || 1)), 0);
      const lastSeenAt = Math.max(...group.map((row) => Number(row.lastSeenAt || row.firstSeenAt || 0)), 0);
      const firstSeenAt = Math.min(...group.map((row) => Number(row.firstSeenAt || row.lastSeenAt || Date.now())).filter((value) => value > 0), Date.now());
      const base = {
        ...latest,
        evidenceCount,
        sourceCount:sourceUuids.size || group.length,
        firstSeenAt,
        lastSeenAt,
        priority:priorityFor(latest),
        needsDecision:latest.relationGroup === "unresolved" || latest.relationGroup === "review",
        isAmbiguous:latest.relationLabel === "Ambiguous",
        isUnresolved:latest.relationLabel === "Unresolved",
        isReview:latest.relationGroup === "review",
        isMentioned:latest.relationGroup === "mentioned",
        attentionLabel:latest.relationLabel === "Ambiguous"
          ? "Ambiguous identity"
          : latest.relationLabel === "Unresolved"
            ? "Unresolved identity"
            : latest.relationGroup === "review"
              ? "Needs review"
              : "Tome noticed",
        attentionIcon:latest.relationLabel === "Ambiguous"
          ? "fa-triangle-exclamation"
          : latest.relationLabel === "Unresolved"
            ? "fa-circle-question"
            : latest.relationGroup === "review"
              ? "fa-magnifying-glass"
              : "fa-wand-magic-sparkles"
      };

      if(!details)return {...base,question:campaignDecisionQuestion(base),decisionText:String(base.mentionText||base.targetName||"").trim()};
      const rawMention = campaignDecisionRawMention(base);
      const rawCandidates = [
        ...(Array.isArray(rawMention?.resolution?.candidates) ? rawMention.resolution.candidates : []),
        ...(base.identityCandidates || []).map((target) => ({ target }))
      ];
      const candidateMap = new Map();
      const assessMatch = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignEntityCreation?.assessExistingMatch;
      const sourceChoice = learning?.decisionFor?.(base.mentionText,{sourceUuid:base.sourceUuid});
      const explicitUuid = base.mentionType === "explicit-reference" || base.authority === "source-inline"
        ? base.targetUuid : sourceChoice?.sourceChoice && sourceChoice.sourceUuid === base.sourceUuid ? sourceChoice.targetUuid : "";
      for (const raw of rawCandidates) {
        const target = raw.target || raw.entity || raw;
        const precision = assessMatch?.({text:base.mentionText,kind:base.targetKind,sourceUuid:base.sourceUuid,target,explicitUuid});
        if (precision && !precision.eligible && !target.reviewOnly) continue;
        const candidate = campaignDecisionCandidateMeta(raw, base.snippet);
        candidate.safeExistingMatch = !target.reviewOnly && precision?.safe === true;
        candidate.matchRank = Number(precision?.rank || 0);
        if (precision?.authorityUuid) candidate.uuid = precision.authorityUuid;
        if (!candidate.uuid || candidateMap.has(candidate.uuid)) continue;
        candidateMap.set(candidate.uuid, candidate);
      }
      if (base.targetUuid && !candidateMap.has(base.targetUuid)) {
        const fallback = campaignDecisionCandidateMeta({ target:{
          canonicalUuid:base.targetUuid,
          name:base.targetName,
          kind:base.targetKind
        }, score:Number(base.identityConfidence || base.confidence || 0) * 100 }, base.snippet);
        const precision = assessMatch?.({text:base.mentionText,kind:base.targetKind,sourceUuid:base.sourceUuid,target:{canonicalUuid:base.targetUuid,name:base.targetName,kind:base.targetKind},explicitUuid});
        fallback.safeExistingMatch = precision?.safe === true;
        fallback.matchRank = Number(precision?.rank || 0);
        if (precision?.authorityUuid) fallback.uuid = precision.authorityUuid;
        if (fallback.uuid && !candidateMap.has(fallback.uuid) && (!precision || precision.eligible)) candidateMap.set(fallback.uuid, fallback);
      }

      const availableCandidates = [...candidateMap.values()];
      const language = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.testAILanguage;
      const candidates = (language?.preferredReviewTargets?.(availableCandidates) || availableCandidates)
        .sort((a, b) => b.matchRank - a.matchRank || b.score - a.score);
      const safeCandidates = candidates.filter((candidate)=>candidate.safeExistingMatch);
      const recommendationUuid = !base.isAmbiguous && safeCandidates.length === 1 ? safeCandidates[0].uuid : "";
      for (const candidate of candidates) {
        candidate.recommended = Boolean(recommendationUuid && candidate.uuid === recommendationUuid);
        candidate.canReviewSourceFacts = candidate.canReviewSourceFacts && candidate.uuid.startsWith('JournalEntry.');
        candidate.previousChoiceCount = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning?.choiceCount?.(base.decisionText || base.mentionText,candidate.uuid) || 0;
        candidate.suggestCampaignDefault = candidate.previousChoiceCount >= 3;
      }
      const recommended = candidates.find((candidate) => candidate.recommended) || null;
      const creationTypes = {character:"contact",person:"contact",npc:"contact",contact:"contact",actor:"contact",adventurer:"contact",
        location:"location",place:"location",faction:"faction",organization:"faction",organisation:"faction",item:"item",gear:"item",lore:"lore"};
      const creationType = creationTypes[String(base.discoveryKind || "").toLowerCase()]
        || creationTypes[String(base.targetKind || "").toLowerCase()] || "contact";
      let aliasConflict = '';
      if (base.outcomeReason === 'confirmed-alias-conflict') {
        knownAliases ??= learning?.identityAliases?.() || new Map();
        const mention = normalizeImportName(base.mentionText);
        const prior = candidates.filter(candidate=>knownAliases.get(candidate.uuid)?.some(name=>{
          const normalized=normalizeImportName(name);
          return mention===normalized||mention===`${normalized}s`;
        })).map(candidate=>candidate.name);
        aliasConflict = prior.length ? `Saved alternative name for ${[...new Set(prior)].join(' · ')}. Another campaign identity also matches. Check which one this source means.`
          : 'A saved alternative name and another campaign identity both match. Check which one this source means.';
      }

      return {
        ...base,
        question:campaignDecisionQuestion(base),
        candidates:candidates.slice(0, 4),
        hasCandidates:candidates.length > 0,
        hasMultipleCandidates:candidates.length > 1,
        recommended,
        hasRecommendation:Boolean(recommended),
        recommendationText:recommended
          ? (recommended.reason || `Tome's current evidence favors ${recommended.name}.`)
          : "Tome has no safe existing match to suggest",
        decisionText:String(base.mentionText || base.targetName || "").trim(),
        identityBriefItems:base.identityBriefing?.briefItems || [],
        worldReferenceHint:base.worldReference ? `${base.worldReference.packName}: ${base.worldReference.name} · ${base.worldReference.subtype}. Recognized background ${base.worldReference.kind}; not yet a campaign identity.` : '',
        creationTypeOptions:[
          {value:"contact",label:"Contact / person"},{value:"location",label:"Location"},
          {value:"faction",label:"Faction / organization"},{value:"item",label:"Item"},{value:"lore",label:"Lore"}
        ].map((option)=>({...option,selected:option.value === creationType})),
        outcomeReason:({
          "insufficient-identity-evidence":"Identity or type needs a GM decision.",
          "no-safe-existing-match":"Tome has no safe existing match to suggest",
          "confirmed-alias-conflict":aliasConflict,
          "multiple-visible-identities":"Several campaign identities match this name. Choose which one this source refers to.",
          "source-identity-type-conflict":"The text uses the name for a different kind of entity than the saved match. Check the source before linking.",
          "library-entity-type-conflict":"Campaign records and the background library disagree on the identity or its type. Check the source before linking.",
          "source-supported-new-identity":"The text uses this as a name, but Tome found no confirmed identity for it.",
          "world-reference-not-in-campaign":"Recognized background place. Create or link it only if it belongs in this campaign.",
          "possible-duplicate-or-ambiguous-identity":"Possible duplicate or several existing identities. Choose the intended identity.",
          "gm-unlink-suppression":"This identity was deliberately unlinked for this source.",
          "clear-new-identity":"New identity identified.",
          "creation-cancelled":"Creation was cancelled. This identity remains in review."
        })[base.outcomeReason] || base.outcomeReason || base.resolutionReason,
        canCreate:!base.targetUuid || !candidates.some((candidate)=>candidate.uuid === base.targetUuid)
      };
    }).sort((a, b) => a.priority - b.priority || b.lastSeenAt - a.lastSeenAt || String(a.targetName || "").localeCompare(String(b.targetName || ""), game.i18n.lang));
  };

  const attention = groupRows(activeRows.filter((row) => row.relationGroup === "unresolved" || row.relationGroup === "review"));
  const noticed = groupRows(activeRows.filter((row) => row.relationGroup === "mentioned"));

  return {
    attention,
    noticed,
    firstAttention:attention[0] || null,
    attentionCount:attention.length,
    noticedCount:noticed.length,
    ambiguousCount:attention.filter((row) => row.isAmbiguous).length,
    unresolvedCount:attention.filter((row) => row.isUnresolved).length,
    reviewCount:attention.filter((row) => row.isReview).length,
    clean:attention.length === 0,
    hasNoticed:noticed.length > 0,
    sourceFilter
  };
  } finally {globalThis.AdventurersTomeReviewDecision?.endPhase(reviewToken);}
}

function campaignRelationshipProfile(uuid) {
  return globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignRelationshipEvidence?.relationshipsFor?.(uuid) || [];
}

function campaignMentionHistoryForWorld(entry, profile = null) {
  const empty = {
    targetUuid:"",
    rows:[],
    recentRows:[],
    olderRows:[],
    count:0,
    activeCount:0,
    historicalCount:0,
    first:null,
    last:null,
    hasExtended:false
  };

  if (!game.user?.isGM || !entry) return empty;

  const evidenceApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionEvidence || null;
  if (!evidenceApi?.recordsForTarget) return empty;

  const category = String(profile?.category || getWorldProfile(entry)?.category || "world");
  const targetUuid = typeof evidenceApi.authorityUuid === "function"
    ? String(evidenceApi.authorityUuid({ canonicalUuid:entry.uuid, uuid:entry.uuid, name:entry.name, kind:category }) || entry.uuid)
    : entry.uuid;

  const rawRows = evidenceApi.recordsForTarget(targetUuid, { includeHistorical:true, sort:"newest" }) || [];
  const toViewRow = (row) => {
    const active = row.active !== false;
    const linked = row.linkedAtSync === true;
    const review = row.relationState === "mentioned-review";
    const historical = !active;
    const sourceKind = String(row.sourceKind || "source").toLowerCase();
    const sourcePageUuid = String(row.sourcePageUuid || "").trim();
    const pageMatch = /\.JournalEntryPage\.([^.]+)$/.exec(sourcePageUuid);

    return {
      ...row,
      active,
      linked,
      review,
      historical,
      relationLabel:historical
        ? "Historical mention"
        : linked
          ? "Linked + Mentioned"
          : review
            ? "Mentioned · review"
            : "Mentioned",
      sourceLabel:sourceKind === "session" ? "Session" : sourceKind === "quest" ? "Quest" : "Source",
      sourceIcon:sourceKind === "session" ? "fa-book-open" : sourceKind === "quest" ? "fa-diamond" : "fa-file-lines",
      sourceAction:sourceKind === "session" ? "selectSession" : sourceKind === "quest" ? "openQuestDetail" : "openJournal",
      sourceJournalId:String(row.sourceUuid || "").replace(/^JournalEntry\./, ""),
      sourcePageUuid,
      sourcePageId:pageMatch?.[1] || "",
      sourceJumpLabel:sourcePageUuid ? "Open source page" : "Open source Journal",
      mentionTypeLabel:row.mentionType === "explicit-reference" ? "Explicit reference" : "Prose mention"
    };
  };

  const rows = rawRows.map(toViewRow);
  const activeRows = rows.filter((row) => row.active);
  const chronological = [...activeRows].sort((a, b) => {
    const ao = Number.isFinite(Number(a.sourceOrdinal)) ? Number(a.sourceOrdinal) : null;
    const bo = Number.isFinite(Number(b.sourceOrdinal)) ? Number(b.sourceOrdinal) : null;
    if (ao != null && bo != null && ao !== bo) return ao - bo;
    if (Number(a.sourceSort || 0) !== Number(b.sourceSort || 0)) return Number(a.sourceSort || 0) - Number(b.sourceSort || 0);
    return Number(a.firstSeenAt || 0) - Number(b.firstSeenAt || 0);
  });

  const recentRows = activeRows.slice(0, 5);
  const recentIds = new Set(recentRows.map((row) => row.id));
  const olderRows = rows.filter((row) => !recentIds.has(row.id));

  return {
    targetUuid,
    rows,
    recentRows,
    olderRows,
    count:rows.length,
    activeCount:activeRows.length,
    historicalCount:rows.length - activeRows.length,
    first:chronological[0] || null,
    last:chronological.length ? chronological[chronological.length - 1] : null,
    hasExtended:olderRows.length > 0
  };
}

function candidatesFromExplicit(document, key, candidates = []) {
  const ids = new Set(getTomeLinks(document)[key] || []);
  return candidates.filter((candidate) => ids.has(candidate.id));
}

function actorReferenceTerms(candidate, actors = []) {
  const actor = game.actors.get(candidate?.id);
  if (!actor) return [];
  const profile = getActorProfile(actor);
  const terms = [actor.name];
  const first = String(actor.name || "").trim().split(/\s+/)[0];
  if (first.length >= 4) {
    const collisions = actors.filter((other) => String(other?.name || "").trim().split(/\s+/)[0].toLowerCase() === first.toLowerCase());
    if (collisions.length === 1) terms.push(first);
  }
  if (profile?.title && profile.title.length >= 5) terms.push(profile.title);
  for (const fact of profile?.facts || []) {
    if (/^(?:alias|nickname|known as|called|smeknamn|känd som)$/i.test(fact.label) && fact.value) terms.push(fact.value);
  }
  return [...new Set(terms.map((term) => String(term || "").trim()).filter(Boolean))];
}

function textMentionsActor(text = "", candidate, actors = []) {
  return actorReferenceTerms(candidate, actors).some((term) => textMentionsName(text, term));
}

function actorReferenceCandidates(raw = "", actors = [], labels = [], limit = 10) {
  const selected = [...sessionReferenceCandidates(raw, actors, labels, limit)];
  const seen = new Set(selected.map((actor) => actor.id));
  for (const actor of actors) {
    if (seen.has(actor.id)) continue;
    if (textMentionsActor(raw, actor, actors)) { selected.push(actor); seen.add(actor.id); }
    if (selected.length >= limit) break;
  }
  return selected;
}

function explicitSessionsForTarget(targetDocument, targetView, sessions = [], targetKey) {
  if (!targetDocument || !targetView?.id) return [];
  const targetExplicit = new Set(getTomeLinks(targetDocument).sessions);
  return sessions.filter((session) => {
    if (targetExplicit.has(session.id)) return true;
    const source = game.journal.get(session?.id);
    if (!source) return false;
    return (getTomeLinks(source)[targetKey] || []).includes(targetView.id);
  });
}

function explicitQuestsForWorldTarget(targetDocument, targetView, quests = []) {
  if (!targetDocument || !targetView?.id) return [];
  const targetExplicit = new Set(getTomeLinks(targetDocument).quests);
  return quests.filter((quest) => {
    if (targetExplicit.has(quest.id)) return true;
    const source = game.journal.get(quest?.id);
    if (!source) return false;
    return getTomeLinks(source).world.includes(targetView.id);
  });
}

function explicitActorsForWorldTarget(targetDocument, targetView, actors = []) {
  if (!targetDocument || !targetView?.id) return [];
  const targetExplicit = new Set(getTomeLinks(targetDocument).actors);
  return actors.filter((actorViewItem) => {
    if (targetExplicit.has(actorViewItem.id)) return true;
    const actor = game.actors.get(actorViewItem.id);
    if (!actor) return false;
    return getTomeLinks(actor).world.includes(targetView.id);
  });
}

function suggestedSessionsForWorldTarget(targetDocument, targetView, sessions = [], canonicalSessions = [], labels = []) {
  const canonicalIds = new Set(canonicalSessions.map((session) => session.id));
  const targetText = targetDocument?.documentName === "Actor"
    ? actorProfileText(targetDocument)
    : journalText(targetDocument);

  return linkedSessionsForTarget(targetDocument, targetView, sessions, "world", labels)
    .filter((session) => !canonicalIds.has(session.id))
    .map((session) => {
      const source = game.journal.get(session?.id);
      const sourceText = source ? journalText(source) : "";
      const targetMentionedInSource = textMentionsName(sourceText, targetView.name);
      const sessionMentionedInTarget = sessionMentionedInText(targetText, session);
      return {
        ...session,
        suggestionKind:"session",
        suggestionReason:targetMentionedInSource
          ? "World entry name mentioned in Session text"
          : sessionMentionedInTarget
            ? "Session referenced in World entry text"
            : "Session/World reference inferred from source text",
        suggestionMatchedTerm:String(session.displayTitle || session.name || "")
      };
    });
}

function suggestedQuestsForWorldTarget(targetDocument, targetView, quests = [], canonicalQuests = []) {
  const canonicalIds = new Set(canonicalQuests.map((quest) => quest.id));
  return quests
    .filter((quest) => !canonicalIds.has(quest.id))
    .filter((quest) => {
      const source = game.journal.get(quest?.id);
      return source && textMentionsName(journalText(source), targetView.name);
    })
    .map((quest) => ({
      ...quest,
      suggestionKind:"quest",
      suggestionReason:"World entry name mentioned in Quest text",
      suggestionMatchedTerm:String(quest.name || "")
    }));
}

function suggestedActorsForWorldTarget(targetDocument, targetView, actors = [], canonicalActors = []) {
  const canonicalIds = new Set(canonicalActors.map((actor) => actor.id));
  return actors
    .filter((actorViewItem) => !canonicalIds.has(actorViewItem.id))
    .filter((actorViewItem) => {
      const actor = game.actors.get(actorViewItem.id);
      return actor && textMentionsName(actorProfileText(actor), targetView.name);
    })
    .map((actorViewItem) => ({
      ...actorViewItem,
      suggestionKind:"actor",
      suggestionReason:"World entry name mentioned in Actor profile",
      suggestionMatchedTerm:String(actorViewItem.name || "")
    }));
}

function collapseSuggestedMentions(rows = [], kind = "entity") {
  const identityApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignIdentityReconciliation || null;
  const sourceScopedApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignSourceScopedIdentity || null;
  if (identityApi?.reconcile) {
    const reconciled = identityApi.reconcile(rows.map((row) => {
      const candidate = row?.candidate || {};
      const canonicalUuid = kind === "actor"
        ? `Actor.${candidate.id || ""}`
        : ["world","quest","session"].includes(kind)
          ? `JournalEntry.${candidate.id || ""}`
          : "";
      return {
        ...candidate,
        id:candidate.id,
        name:candidate.name,
        kind,
        canonicalUuid,
        reason:String(row?.reason || "Mentioned in source text"),
        matchedTerm:String(row?.matchedTerm || candidate.name || "")
      };
    })) || [];

    return reconciled.map((row) => {
      const ambiguous = row.identityAmbiguous === true;
      const projectionCollapsed = row.identityProjectionCollapsed === true;
      const candidateCount = Number(row.identityCount || 0);
      const reason = ambiguous
        ? `${candidateCount || row.identityMemberCount || 2} unrelated canonical identities share this name`
        : projectionCollapsed
          ? `${row.identityKindLabel || "Canonical identity"} · projected records reconciled`
          : String(row.reason || "Mentioned in source text");
      return {
        ...row,
        suggestionKind:kind,
        suggestionReason:reason,
        suggestionMatchedTerm:String(row.matchedTerm || row.name || ""),
        suggestionAmbiguous:ambiguous,
        suggestionCount:Number(row.identityMemberCount || 1),
        suggestionIdentityLabel:String(row.identityKindLabel || ""),
        suggestionProjectionCollapsed:projectionCollapsed
      };
    });
  }

  const groups = new Map();
  for (const row of rows) {
    const candidate = row?.candidate;
    if (!candidate?.id) continue;
    const key = normalizeImportName(candidate.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  return [...groups.values()].map((group) => {
    const row = group[0];
    const candidate = row.candidate;
    const ambiguous = group.length > 1;
    return {
      ...candidate,
      suggestionKind:kind,
      suggestionReason:ambiguous
        ? `${group.length} canonical ${kind === "actor" ? "Actor" : kind === "world" ? "World" : kind === "quest" ? "Quest" : "Session"} records share this name`
        : String(row.reason || "Mentioned in source text"),
      suggestionMatchedTerm:String(row.matchedTerm || candidate.name || ""),
      suggestionAmbiguous:ambiguous,
      suggestionCount:group.length
    };
  });
}

function reconcileSuggestedCollections(collections = [], sourceUuid = "") {
  const rows = collections.flat().filter(Boolean);
  if (!rows.length) return [];

  const identityApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignIdentityReconciliation || null;
  const sourceScopedApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignSourceScopedIdentity || null;
  const iconFor = (row) => {
    if (row?.suggestionKind === "actor") return "fa-user";
    if (row?.suggestionKind === "quest") return "fa-diamond";
    if (row?.suggestionKind === "session") return "fa-book-open";
    return String(row?.icon || "fa-earth-europe");
  };
  const labelFor = (row) => {
    if (row?.suggestionIdentityLabel) return String(row.suggestionIdentityLabel);
    if (row?.suggestionKind === "actor") return String(row?.displayRole || "Character / NPC");
    if (row?.suggestionKind === "quest") return "Quest";
    if (row?.suggestionKind === "session") return "Session";
    return String(row?.categoryLabel || "World");
  };

  if (!identityApi?.reconcile) {
    return rows.map((row) => ({
      ...row,
      suggestionIcon:iconFor(row),
      suggestionDisplayLabel:labelFor(row)
    }));
  }

  const reconciled = identityApi.reconcile(rows.map((row) => ({
    ...row,
    name:row.name,
    kind:row.suggestionKind || row.kind || "entity",
    canonicalUuid:row.suggestionKind === "actor"
      ? `Actor.${row.id || ""}`
      : ["world","quest","session"].includes(row.suggestionKind)
        ? `JournalEntry.${row.id || ""}`
        : String(row.canonicalUuid || "")
  }))) || [];

  return reconciled.map((row) => {
    const scoped = sourceScopedApi?.resolveMention
      ? sourceScopedApi.resolveMention({
          sourceUuid,
          text:String(row.name || row.suggestionMatchedTerm || ""),
          candidates:Array.isArray(row.identityCandidates)
            ? row.identityCandidates.map((candidate) => ({
                name:candidate.name,
                kind:candidate.kindLabel || row.suggestionKind || "entity",
                canonicalUuid:candidate.authorityUuid
              }))
            : [{
                name:row.name,
                kind:row.suggestionKind || row.kind || "entity",
                canonicalUuid:row.identityAuthorityUuid || row.canonicalUuid || ""
              }],
          resolution:{
            decision:row.identityAmbiguous ? "ambiguous" : row.identityProjectionCollapsed ? "reconciled" : "review",
            confidence:0
          }
        })
      : null;

    const ambiguous = scoped?.identityAmbiguous === true
      ? true
      : scoped?.decision && scoped.decision !== "unavailable"
        ? scoped.decision === "ambiguous"
        : row.identityAmbiguous === true;
    const projectionCollapsed = scoped?.projectionCollapsed === true || row.identityProjectionCollapsed === true;
    const identityLabel = String(scoped?.identityLabel || row.identityKindLabel || labelFor(row));
    const identityCount = Math.max(
      ambiguous ? 2 : 1,
      Number(scoped?.identityCount || row.identityCount || row.identityMemberCount || 1)
    );
    const sourceResolved = Boolean(scoped?.sourceCanonical || scoped?.sourceInline);

    return {
      ...row,
      suggestionAmbiguous:ambiguous,
      suggestionProjectionCollapsed:projectionCollapsed,
      suggestionCount:Number(row.identityMemberCount || row.suggestionCount || 1),
      suggestionIdentityLabel:identityLabel,
      suggestionDisplayLabel:ambiguous ? `${identityCount} possible identities` : identityLabel,
      suggestionReason:ambiguous
        ? `${identityCount} unrelated canonical identities share this name`
        : sourceResolved
          ? scoped?.sourceCanonical
            ? "Mention matches a canonical link on this source"
            : "Mention matches an explicit inline reference on this source"
          : projectionCollapsed
            ? `${identityLabel} · projected records reconciled`
            : String(row.suggestionReason || row.reason || "Mentioned in source text"),
      suggestionSourceResolved:sourceResolved,
      suggestionIcon:iconFor(row)
    };
  });
}

function actorMentionEvidence(text = "", candidate, actors = []) {
  const actor = game.actors.get(candidate?.id);
  if (!actor) return null;
  const profile = getActorProfile(actor);
  const terms = [{ term:String(actor.name || "").trim(), reason:"Exact Actor name mentioned in text" }];

  const first = String(actor.name || "").trim().split(/\s+/)[0];
  if (first.length >= 4) {
    const collisions = actors.filter((other) => String(other?.name || "").trim().split(/\s+/)[0].toLowerCase() === first.toLowerCase());
    if (collisions.length === 1) terms.push({ term:first, reason:"Unique first-name mention in text" });
  }

  if (profile?.title && profile.title.length >= 5) {
    terms.push({ term:profile.title, reason:"Character title mentioned in text" });
  }

  for (const fact of profile?.facts || []) {
    if (/^(?:alias|nickname|known as|called|smeknamn|känd som)$/i.test(fact.label) && fact.value) {
      terms.push({ term:String(fact.value), reason:"Alias / nickname mentioned in text" });
    }
  }

  for (const row of terms) {
    if (row.term && textMentionsName(text, row.term)) return row;
  }
  return null;
}

function suggestedQuestMentions(raw = "", quests = [], explicit = []) {
  const explicitIds = new Set(explicit.map((candidate) => candidate.id));
  const inferred = sessionReferenceCandidates(raw, quests, [
    "Quest Updates", "Quest Update", "Quests", "Quest Log", "Questlogg", "Uppdrag", "Uppdragsuppdateringar"
  ], 12).filter((candidate) => !explicitIds.has(candidate.id));
  return inferred.map((candidate) => ({
    ...candidate,
    suggestionKind:"quest",
    suggestionReason:"Quest name mentioned in Session text",
    suggestionMatchedTerm:String(candidate.name || "")
  }));
}

function suggestedWorldMentions(raw = "", world = [], explicit = []) {
  const explicitIds = new Set(explicit.map((candidate) => candidate.id));
  const inferred = sessionReferenceCandidates(raw, world, [
    "World", "World Updates", "NPC", "NPCs", "Locations", "Places", "Platser", "Factions", "Fraktioner", "Items", "Föremål", "Lore"
  ], 16).filter((candidate) => !explicitIds.has(candidate.id));
  return inferred.map((candidate) => ({
    ...candidate,
    suggestionKind:"world",
    suggestionReason:"World entry name mentioned in source text",
    suggestionMatchedTerm:String(candidate.name || "")
  }));
}

function suggestedActorMentions(raw = "", actors = [], explicit = []) {
  const explicitIds = new Set(explicit.map((candidate) => candidate.id));
  const rows = [];
  for (const candidate of actors) {
    if (explicitIds.has(candidate.id)) continue;
    const evidence = actorMentionEvidence(raw, candidate, actors);
    if (!evidence) continue;
    rows.push({
      ...candidate,
      suggestionKind:"actor",
      suggestionReason:evidence.reason,
      suggestionMatchedTerm:evidence.term
    });
  }
  return rows;
}

function sessionMentionedInText(raw = "", session = {}) {
  if (textMentionsName(raw, session.name)) return true;
  if (session.displayTitle && textMentionsName(raw, session.displayTitle)) return true;
  if (session.sessionNumber != null) {
    const re = new RegExp(`\\bsession\\s*0*${Number(session.sessionNumber)}\\b`, "i");
    if (re.test(String(raw || ""))) return true;
  }
  return false;
}

function sessionLinksToTarget(session, target, targetKey, labels = []) {
  const entry = game.journal.get(session?.id);
  if (!entry || !target?.id) return false;
  const explicit = getTomeLinks(entry)[targetKey] || [];
  if (explicit.includes(target.id)) return true;
  const raw = journalText(entry);
  if (labels.length && sessionReferenceCandidates(raw, [target], labels, 1).length) return true;
  return textMentionsName(raw, target.name);
}

function linkedSessionsForTarget(targetDocument, targetView, sessions = [], targetKey, labels = []) {
  if (!targetDocument || !targetView) return [];
  const targetExplicit = new Set(getTomeLinks(targetDocument).sessions);
  const directText = targetDocument?.documentName === "Actor" ? actorProfileText(targetDocument) : journalText(targetDocument);
  return sessions.filter((session) => {
    if (targetExplicit.has(session.id)) return true;
    if (sessionMentionedInText(directText, session)) return true;
    return sessionLinksToTarget(session, targetView, targetKey, labels);
  });
}

function campaignNarrativeLinks(entry, world = [], actors = []) {
  const legacyIds = new Set(getLegacyGroupActorIds());
  const characters = actors.filter((view) => {
    const actor = game.actors.get(view.id);
    return actor && (isPlayerCharacter(actor,game.users.contents)||actorIsGroupMember(actor, legacyIds));
  });
  const encountered = new Set([...linkedPeople(entry, game.journal.contents),...(globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.knownPeople?.referencesForSession?.(entry)||[])]);
  const basics = game.user.isGM ? [] : world.filter(view => view.knownActorUuid && encountered.has(view.knownActorUuid));
  const basicIds = new Set(basics.map(view => view.knownActorUuid));
  const linkedActors = candidatesFromExplicit(entry, "actors", actors).filter(view => !basicIds.has('Actor.' + view.id));
  const actorLinks = linkedActors.filter((view) => characters.some((character) => character.id === view.id));
  const worldLinks = candidatesFromExplicit(entry, "world", world).filter(view => {
    if(game.user.isGM || view.knownActorUuid)return true;
    return !basicIds.has(presentationAuthorityUuid(game.journal.get(view.id)));
  });
  for(const view of basics)if(!worldLinks.some(row => row.id === view.id))worldLinks.push(view);
  const identityApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignIdentityReconciliation;
  const authorityOf = (view) => identityApi?.identityFor?.({ canonicalUuid:`JournalEntry.${view.id}` })?.authorityUuid || `JournalEntry.${view.id}`;
  for (const view of linkedActors) {
    if (actorLinks.some((character) => character.id === view.id)) continue;
    const uuid = `Actor.${view.id}`;
    // Reuse a readable, proven NPC/Contact presentation. Identity authority
    // remains the Actor; document type does not imply party membership.
    const projection = world.find((candidate) => authorityOf(candidate) === uuid);
    if (projection) {
      if (!worldLinks.some((candidate) => authorityOf(candidate) === uuid)) worldLinks.push(projection);
    } else {
      // NPCs without a Journal still need a visible, working link.
      worldLinks.push({ ...view, actorId:view.id, actorOnly:true, category:"npc", categoryLabel:"NPC", icon:"fa-user" });
    }
  }
  return { worldLinks, actorLinks, characters };
}

function questDetailView(questView, sessions = [], world = [], actors = []) {
  if (!questView?.id) return null;
  const entry = game.journal.get(questView.id);
  if (!entry) return null;
  const raw = journalText(entry);
  const summarySection = extractMarkdownSection(raw, ["Summary", "Sammanfattning", "Quest summary", "Uppdragssammanfattning"]);
  const objectivesSection = extractMarkdownSection(raw, ["Objectives", "Objective", "Goals", "Goal", "Mål", "Delmål"]);
  const updatesSection = extractMarkdownSection(raw, ["Updates", "Quest Updates", "Progress", "Developments", "Utveckling", "Uppdateringar"]);
  const objectives = sessionListItems(objectivesSection).slice(0, 8);
  let updates = sessionListItems(updatesSection).slice(0, 8);
  if (!updates.length && updatesSection) updates = stripMarkup(updatesSection).split(/(?<=[.!?])\s+/).filter(Boolean).slice(0, 5);

  const sessionLinks = explicitSessionsForTarget(entry, questView, sessions, "quests");
  const heuristicSessions = linkedSessionsForTarget(entry, questView, sessions, "quests", [
    "Quest Updates", "Quest Update", "Quests", "Quest Log", "Questlogg", "Uppdrag", "Uppdragsuppdateringar"
  ]);
  const canonicalSessionIds = new Set(sessionLinks.map((session) => session.id));
  const suggestedSessionLinks = heuristicSessions
    .filter((session) => !canonicalSessionIds.has(session.id))
    .map((session) => ({
      ...session,
      suggestionKind:"session",
      suggestionReason:"Session reference inferred from Quest text",
      suggestionMatchedTerm:String(session.displayTitle || session.name || "")
    }));
  const narrativeLinks = campaignNarrativeLinks(entry, world, actors);
  const worldLinks = narrativeLinks.worldLinks;
  const actorLinks = narrativeLinks.actorLinks;
  const suggestedWorldLinks = suggestedWorldMentions(raw, world, worldLinks).slice(0, 12);
  const suggestedActorLinks = suggestedActorMentions(raw, narrativeLinks.characters, actorLinks).slice(0, 12);
  const suggestedMentions = reconcileSuggestedCollections([
    suggestedSessionLinks,
    suggestedWorldLinks,
    suggestedActorLinks
  ], entry.uuid).slice(0, 20);
  const orderedSessions = [...sessionLinks].sort((a, b) => (a.sessionNumber ?? 99999) - (b.sessionNumber ?? 99999));

  return {
    ...questView,
    summary: truncate(summarySection || questView.summary || raw || entry.name, 520),
    bodyPreview: truncate(raw || questView.summary || entry.name, 1600),
    objectives,
    hasObjectives: objectives.length > 0,
    updates,
    hasUpdates: updates.length > 0,
    sessionLinks: orderedSessions,
    hasSessionLinks: orderedSessions.length > 0,
    firstSession: orderedSessions[0] || null,
    lastSession: orderedSessions.length ? orderedSessions[orderedSessions.length - 1] : null,
    worldLinks,
    hasWorldLinks: worldLinks.length > 0,
    actorLinks,
    hasActorLinks: actorLinks.length > 0,
    linkedCount: orderedSessions.length + worldLinks.length + actorLinks.length,
    suggestedSessionLinks,
    suggestedWorldLinks,
    suggestedActorLinks,
    suggestedMentions,
    suggestedCount:suggestedMentions.length,
    hasSuggestedMentions:suggestedMentions.length > 0
  };
}

function sessionDetailView(sessionView, quests = [], world = [], actors = []) {
  if (!sessionView?.id) return null;
  const entry = game.journal.get(sessionView.id);
  if (!entry) return null;
  const raw = journalText(entry);
  const summarySection = extractMarkdownSection(raw, ["Summary", "Sammanfattning", "Session summary", "Sessionssammanfattning"]);
  const highlightsSection = extractMarkdownSection(raw, ["Highlights", "Important events", "Key events", "Viktiga händelser", "Händelser"]);
  let highlights = sessionListItems(highlightsSection).slice(0, 6);
  if (!highlights.length && highlightsSection) {
    highlights = stripMarkup(highlightsSection).split(/(?<=[.!?])\s+/).filter(Boolean).slice(0, 4);
  }

  const questLinks = candidatesFromExplicit(entry, "quests", quests).slice(0, 10);
  const narrativeLinks = campaignNarrativeLinks(entry, world, actors);
  const worldLinks = narrativeLinks.worldLinks;
  const actorLinks = narrativeLinks.actorLinks;
  const suggestedQuestLinks = suggestedQuestMentions(raw, quests, questLinks).slice(0, 10);
  const suggestedWorldLinks = suggestedWorldMentions(raw, world, worldLinks).slice(0, 10);
  const suggestedActorLinks = suggestedActorMentions(raw, narrativeLinks.characters, actorLinks).slice(0, 10);
  const suggestedMentions = reconcileSuggestedCollections([
    suggestedQuestLinks,
    suggestedWorldLinks,
    suggestedActorLinks
  ], entry.uuid).slice(0, 20);

  const summary = truncate(summarySection || sessionView.summary || raw || entry.name, 420);
  const bodyPreview = truncate(raw || summary, 900);
  return {
    ...sessionView,
    summary,
    bodyPreview,
    highlights,
    hasHighlights: highlights.length > 0,
    questLinks,
    hasQuestLinks: questLinks.length > 0,
    worldLinks,
    hasWorldLinks: worldLinks.length > 0,
    actorLinks,
    hasActorLinks: actorLinks.length > 0,
    linkedCount: questLinks.length + worldLinks.length + actorLinks.length,
    suggestedQuestLinks,
    suggestedWorldLinks,
    suggestedActorLinks,
    suggestedMentions,
    suggestedCount:suggestedMentions.length,
    hasSuggestedMentions:suggestedMentions.length > 0
  };
}

function usesGenesysBackground(actor) {
  return game.system?.id === "genesys-vtt" && actor.type === "character"
    && typeof actor.system?.profile?.background === "string";
}

function saveActorProfile(actor, profile) {
  if (!usesGenesysBackground(actor)) {
    return globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.PROFILE, profile);
  }

  const { biography, ...tomeProfile } = profile;
  const changes = { [`flags.${MODULE_ID}.${FLAGS.PROFILE}`]: tomeProfile };
  if (biography !== undefined) changes["system.profile.background"] = String(biography ?? "").trim();
  return actor.update(changes);
}

/** Normalize profile data for Tome's campaign presentation. */
function getActorProfile(actorOrId) {
  const actor = typeof actorOrId === "string" ? game.actors.get(actorOrId) : actorOrId;
  if (!actor) return null;

  const raw = globalThis.ATTestAI.flags(actor).getFlag(MODULE_ID, FLAGS.PROFILE);
  const profile = raw && typeof raw === "object" ? raw : {};
  const overlay = getPrivateOverlay(actor);

  const normalizeFact = (fact, forcedVisibility = null) => ({
    label: String(fact?.label ?? "").trim(),
    value: String(fact?.value ?? "").trim(),
    visibility: forcedVisibility || factVisibility(fact?.visibility),
    gmOnly: (forcedVisibility || factVisibility(fact?.visibility)) === "gm"
  });
  const normalizeRelation = (relation, forcedVisibility = null) => ({
    actorId: String(relation?.actorId ?? "").trim(),
    label: String(relation?.label ?? "").trim(),
    note: String(relation?.note ?? "").trim(),
    visibility: forcedVisibility || factVisibility(relation?.visibility),
    gmOnly: (forcedVisibility || factVisibility(relation?.visibility)) === "gm"
  });

  const sharedFacts = Array.isArray(profile.facts) ? profile.facts.map((fact) => normalizeFact(fact)).filter((fact) => fact.label || fact.value) : [];
  const sharedRelations = Array.isArray(profile.relations) ? profile.relations.map((relation) => normalizeRelation(relation)).filter((relation) => relation.actorId) : [];
  const privateFacts = game.user?.isGM ? overlay.facts.map((fact) => normalizeFact(fact, "gm")).filter((fact) => fact.label || fact.value) : [];
  const privateRelations = game.user?.isGM ? overlay.relations.map((relation) => normalizeRelation(relation, "gm")).filter((relation) => relation.actorId) : [];

  const facts = game.user?.isGM ? [...sharedFacts, ...privateFacts] : sharedFacts.filter((fact) => fact.visibility !== "gm");
  const relations = game.user?.isGM ? [...sharedRelations, ...privateRelations] : sharedRelations.filter((relation) => relation.visibility !== "gm");

  return {
    title: String(profile.title ?? "").trim(),
    subtitle: String(profile.subtitle ?? "").trim(),
    summary: String(profile.summary ?? "").trim(),
    biography: String((usesGenesysBackground(actor) ? actor.system.profile.background : profile.biography) ?? "").trim(),
    heroImage: String(profile.heroImage ?? "").trim(),
    motto: String(profile.motto ?? "").trim(),
    firstSessionId: String(profile.firstSessionId ?? "").trim(),
    customLinks: (Array.isArray(profile.customLinks) ? profile.customLinks : []).map(normalizeCustomLink).filter((link) => link.label && link.target),
    facts,
    relations
  };
}

function actorView(actor) {
  const profile = getActorProfile(actor);
  const fallbackImage = actor.img || "icons/svg/mystery-man.svg";
  const displayRole = profile.title || profile.subtitle || game.i18n.localize("AT.GenericAdventurer") || "Adventurer";

  return {
    id: actor.id,
    name: actor.name,
    img: savedActorDisplayArtwork(actor) || profile.heroImage || fallbackImage,
    fullArtwork: actorFullArtwork(actor,profile.heroImage) || fallbackImage,
    homeArtwork: actorHomeArtwork(actor,profile.heroImage) || fallbackImage,
    homeHasPortrait: Boolean(actorPortraitArtwork(actor)),
    actorImg: fallbackImage,
    owner: actor.isOwner,
    canOpenSheet: userCanObserveDocument(actor,game.user),
    title: profile.title,
    subtitle: profile.subtitle,
    summary: profile.summary,
    displayRole,
    access: accessView(actor),
    hasProfile: Boolean(
      profile.title
      || profile.subtitle
      || profile.summary
      || profile.biography
      || profile.heroImage
      || profile.motto
      || profile.firstSessionId
      || profile.customLinks.length
      || profile.facts.length
      || profile.relations.length
    )
  };
}


const WORLD_CATEGORIES = Object.freeze({
  npc: { label: "NPC", icon: "fa-user" },
  contact: { label: "Contact", icon: "fa-address-card" },
  location: { label: "Location", icon: "fa-location-dot" },
  faction: { label: "Faction", icon: "fa-flag" },
  item: { label: "Item", icon: "fa-gem" },
  lore: { label: "Lore", icon: "fa-book" }
});

function inferWorldCategory(entry) {
  const flagged = String(globalThis.ATTestAI.flags(entry)?.getFlag?.(MODULE_ID, FLAGS.WORLD_PROFILE)?.category ?? "").toLowerCase();
  if (WORLD_CATEGORIES[flagged]) return flagged;
  const names = folderLineageNames(entry?.folder);
  const joined = names.join(" ");
  if (/contact|relationship|relation/.test(joined)) return "contact";
  if (/npc|people|person|character/.test(joined)) return "npc";
  if (/place|location|region|city|town/.test(joined)) return "location";
  if (/faction|group|organization|organisation/.test(joined)) return "faction";
  if (/item|artifact|artefact|object/.test(joined)) return "item";
  try {
    const configured = String(globalThis.ATTestAI.settings.get(MODULE_ID, "defaultWorldCategory") || "lore").toLowerCase();
    return WORLD_CATEGORIES[configured] ? configured : "lore";
  } catch (_err) {
    return "lore";
  }
}

function getWorldProfile(entryOrId, {compact = false} = {}) {
  const entry = typeof entryOrId === "string" ? game.journal.get(entryOrId) : entryOrId;
  if (!entry) return null;
  const raw = globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, FLAGS.WORLD_PROFILE);
  const profile = raw && typeof raw === "object" ? raw : {};
  const header = {
    category: WORLD_CATEGORIES[String(profile.category ?? "").toLowerCase()] ? String(profile.category).toLowerCase() : inferWorldCategory(entry),
    subtitle: String(profile.subtitle ?? "").trim(),
    summary: String(profile.summary ?? "").trim(),
    heroImage: String(profile.heroImage ?? "").trim()
  };
  if (compact) return header;
  const overlay = getPrivateOverlay(entry);
  const normalizeFact = (fact, forcedVisibility = null) => ({
    label: String(fact?.label ?? "").trim(),
    value: String(fact?.value ?? "").trim(),
    visibility: forcedVisibility || factVisibility(fact?.visibility),
    gmOnly: (forcedVisibility || factVisibility(fact?.visibility)) === "gm"
  });
  let sharedFacts = Array.isArray(profile.facts) ? profile.facts.map((fact) => normalizeFact(fact)).filter((fact) => fact.label || fact.value) : [];
  const privateFacts = game.user?.isGM ? overlay.facts.map((fact) => normalizeFact(fact, "gm")).filter((fact) => fact.label || fact.value) : [];

  // Never expose a canonical Actor UUID merely because the Contact Journal is
  // readable. This matters most when a GM has explicitly broadened Contact
  // visibility while the linked Actor itself remains unreadable.
  if (!game.user?.isGM) {
    const projection = semanticProjectionOf(entry);
    const linkedActor = projection?.kind === "contact" ? actorFromWorldUuid(projection.linkedUuid) : null;
    if (projection?.kind === "contact" && linkedActor && !userCanObserveDocument(linkedActor, game.user)) {
      sharedFacts = sharedFacts.filter((fact) => String(fact.label || "").trim().toLowerCase() !== "foundry link");
    }
  }

  const facts = game.user?.isGM ? [...sharedFacts, ...privateFacts] : sharedFacts.filter((fact) => fact.visibility !== "gm");
  const normalized = {
    ...header,
    actorId: String(profile.actorId ?? "").trim(),
    syncPageId: String(profile.syncPageId ?? "").trim(),
    facts
  };
  normalized.body = worldSyncedBody(entry, profile);
  return normalized;
}


/**
 * Resolve the Foundry Actor behind a World entry without touching game-system data.
 * Explicit, type-compatible Tome links win. A name is never an Actor binding.
 */
function resolveWorldActor(entryOrId, profile = null) {
  const entry = typeof entryOrId === "string" ? game.journal.get(entryOrId) : entryOrId;
  if (!entry) return null;
  const known = globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, 'knownPersonV1');
  if(known)return game.user.isGM ? actorFromWorldUuid(known.actorUuid) : null;
  const worldProfile = profile || getWorldProfile(entry);
  if (!["npc","contact","character","pc","npc-group"].includes(worldProfile?.category)) return null;
  if (worldProfile?.actorId) {
    const explicit = game.actors.get(worldProfile.actorId);
    if (explicit) return explicit;
  }
  return null;
}

async function migrateLegacyPrivateData() {
  if(globalThis.AdventurersTomeVaultSecurity&&!globalThis.AdventurersTomeVaultSecurity.unlocked())return {migrated:0,locked:true};
  const atStartupToken = globalThis.AdventurersTomeStartup?.begin("private-vault");
  try {
  if (!game.user?.isGM) return { migrated: 0 };

  // v0.15.1 and earlier stored GM workflow state in world settings. Move it
  // into V13 user-scoped settings so each GM keeps private state in their own
  // account rather than publishing it to every client in the World.
  const settingMigrations = [
    ["revealQueue", PRIVATE_REVEAL_SETTING, "[]"],
    ["importHistory", PRIVATE_IMPORT_HISTORY_SETTING, "[]"],
    ["lastImportUndo", PRIVATE_IMPORT_UNDO_SETTING, ""]
  ];
  for (const [legacyKey, privateKey, emptyValue] of settingMigrations) {
    try {
      const legacy = globalThis.ATTestAI.settings.get(MODULE_ID, legacyKey);
      const current = globalThis.ATTestAI.settings.get(MODULE_ID, privateKey);
      const currentEmpty = current == null || current === emptyValue || (emptyValue === "[]" && String(current).trim() === "[]");
      const legacyHasData = legacy != null && legacy !== emptyValue && !(emptyValue === "[]" && String(legacy).trim() === "[]");
      if (currentEmpty && legacyHasData) {
        await globalThis.ATTestAI.settings.set(MODULE_ID, privateKey, legacy);
        globalThis.AdventurersTomeStartup?.count("private-vault","writes");
      }
      if (legacyHasData) {
        await globalThis.ATTestAI.settings.set(MODULE_ID, legacyKey, emptyValue);
        globalThis.AdventurersTomeStartup?.count("private-vault","writes");
      }
    } catch (error) {
      console.warn(`Adventurer's Tome | Could not migrate private setting ${legacyKey}`, error);
    }
  }

  const vault = getPrivateVault();
  let vaultChanged = false;
  const vaultBefore = JSON.stringify(vault);
  let migrated = 0;
  const cleanups = [];
  const uniqueObjects = (items = []) => {
    const seen = new Set();
    return items.filter((item) => {
      const key = JSON.stringify(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };

  for (const document of [...game.actors.contents, ...game.journal.contents]) {
    globalThis.AdventurersTomeStartup?.count("private-vault","documentsScanned");
    const access = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.ACCESS);
    const profile = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, document.documentName === "Actor" ? FLAGS.PROFILE : FLAGS.WORLD_PROFILE);
    const hasPrivateProfile = [...(Array.isArray(profile?.facts) ? profile.facts : []),...(Array.isArray(profile?.relations) ? profile.relations : [])].some(row=>factVisibility(row?.visibility)==="gm");
    if (!hasPrivateProfile && !Object.hasOwn(access || {},"notes") && !Object.hasOwn(access || {},"gmNotes")) continue;
    const key = privateVaultKey(document);
    const existing = vault[key] && typeof vault[key] === "object" ? vault[key] : { notes: [], facts: [], relations: [] };
    let next = {
      notes: Array.isArray(existing.notes) ? existing.notes.map(normalizeGmNote) : [],
      facts: Array.isArray(existing.facts) ? foundry.utils.deepClone(existing.facts) : [],
      relations: Array.isArray(existing.relations) ? foundry.utils.deepClone(existing.relations) : []
    };
    let documentChanged = false;

    const rawAccess = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.ACCESS);
    if (rawAccess && typeof rawAccess === "object") {
      const stableNotes = (Array.isArray(rawAccess.notes) ? rawAccess.notes : []).map((note,index)=>({ ...note, id:note?.id || `legacy-${document.id}-${index}` }));
      const legacyNotes = normalizeGmNotes({...rawAccess,notes:stableNotes}).map(note=>{
        const prior = next.notes.find(row=>row.id === note.id);
        // Defaults generated during normalization must not create a new record on retry.
        const original = stableNotes.find(row=>row.id === note.id);
        return prior ? {...note,createdAt:original?.createdAt || prior.createdAt,updatedAt:original?.updatedAt || prior.updatedAt} : note;
      });
      if (legacyNotes.length) {
        const before = next.notes.length;
        next.notes = uniqueObjects([...next.notes, ...legacyNotes]);
        vaultChanged = true;
        migrated += next.notes.length - before;
        globalThis.AdventurersTomeStartup?.count("private-vault","recordsScanned",legacyNotes.length);
      }
      if (Object.hasOwn(rawAccess, "notes") || Object.hasOwn(rawAccess, "gmNotes")) {
        const cleanAccess = {
          visibility: TOME_VISIBILITY[String(rawAccess.visibility || "inherit")] ? String(rawAccess.visibility) : "inherit",
          discovered: rawAccess.discovered == null ? defaultTomeDiscovered() : rawAccess.discovered !== false
        };
        // Foundry merges object flags; omission does not remove legacy keys.
        if (Object.hasOwn(rawAccess,"notes")) cleanAccess["-=notes"] = null;
        if (Object.hasOwn(rawAccess,"gmNotes")) cleanAccess["-=gmNotes"] = null;
        // Send deletion keys directly to the database update. An object-flag
        // setter may merge/preprocess its value before constructing the update.
        const accessUpdate = Object.fromEntries(Object.entries(cleanAccess).map(([field,value]) => [`flags.${MODULE_ID}.${FLAGS.ACCESS}.${field}`,value]));
        cleanups.push(async () => {
          await document.update(accessUpdate);
          const remaining = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.ACCESS) || {};
          if (Object.hasOwn(remaining,"notes") || Object.hasOwn(remaining,"gmNotes")) throw new Error("Legacy private fields were not removed; private copy retained.");
        });
        documentChanged = true;
      }
    }

    if (document.documentName === "Actor") {
      const rawProfile = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.PROFILE);
      if (rawProfile && typeof rawProfile === "object") {
        const privateFacts = (Array.isArray(rawProfile.facts) ? rawProfile.facts : []).filter((fact) => factVisibility(fact?.visibility) === "gm");
        const privateRelations = (Array.isArray(rawProfile.relations) ? rawProfile.relations : []).filter((relation) => factVisibility(relation?.visibility) === "gm");
        if (privateFacts.length || privateRelations.length) {
          const before = next.facts.length + next.relations.length;
          next.facts = uniqueObjects([...next.facts, ...privateFacts]);
          next.relations = uniqueObjects([...next.relations, ...privateRelations]);
          vaultChanged = true;
          migrated += next.facts.length + next.relations.length - before;
          globalThis.AdventurersTomeStartup?.count("private-vault","recordsScanned",privateFacts.length + privateRelations.length);
          const cleanProfile = {
            ...rawProfile,
            facts: (Array.isArray(rawProfile.facts) ? rawProfile.facts : []).filter((fact) => factVisibility(fact?.visibility) !== "gm"),
            relations: (Array.isArray(rawProfile.relations) ? rawProfile.relations : []).filter((relation) => factVisibility(relation?.visibility) !== "gm")
          };
          cleanups.push(() => globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.PROFILE, cleanProfile));
          documentChanged = true;
        }
      }
    } else if (document.documentName === "JournalEntry") {
      const rawProfile = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.WORLD_PROFILE);
      if (rawProfile && typeof rawProfile === "object") {
        const privateFacts = (Array.isArray(rawProfile.facts) ? rawProfile.facts : []).filter((fact) => factVisibility(fact?.visibility) === "gm");
        if (privateFacts.length) {
          const before = next.facts.length;
          next.facts = uniqueObjects([...next.facts, ...privateFacts]);
          vaultChanged = true;
          migrated += next.facts.length - before;
          globalThis.AdventurersTomeStartup?.count("private-vault","recordsScanned",privateFacts.length);
          const cleanProfile = {
            ...rawProfile,
            facts: (Array.isArray(rawProfile.facts) ? rawProfile.facts : []).filter((fact) => factVisibility(fact?.visibility) !== "gm")
          };
          cleanups.push(() => globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.WORLD_PROFILE, cleanProfile));
          documentChanged = true;
        }
      }
    }

    if (next.notes.length || next.facts.length || next.relations.length) {
      vault[key] = next;
      if (documentChanged) vaultChanged = true;
    }
  }

  // Write the private copy first; only then remove legacy private fields from
  // shared Documents. This ordering prevents a failed migration from losing GM data.
  globalThis.AdventurersTomeStartup?.count("private-vault","recordsRequiringMigration",migrated);
  if (vaultChanged && JSON.stringify(vault) !== vaultBefore) {
    await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_VAULT_SETTING, JSON.stringify(vault));
    globalThis.AdventurersTomeStartup?.count("private-vault","vaultWrites");
    globalThis.AdventurersTomeStartup?.count("private-vault","writes");
  }
  for (const cleanup of cleanups) {
    await cleanup();
    globalThis.AdventurersTomeStartup?.count("private-vault","cleanupWrites");
    globalThis.AdventurersTomeStartup?.count("private-vault","writes");
  }
  globalThis.AdventurersTomeStartup?.count("private-vault","recordsMigrated",migrated);
  return { migrated };
  } finally { globalThis.AdventurersTomeStartup?.end(atStartupToken); }
}

function worldEntryView(entry, {compact = false} = {}) {
  const base = entryView(entry, {}, {includeAccess: !compact});
  const profile = getWorldProfile(entry, {compact});
  const meta = WORLD_CATEGORIES[profile.category] || WORLD_CATEGORIES.lore;
  const linkedActor=actorFromWorldUuid(presentationActorUuid(entry));
  const actorArtwork=canViewInTome(linkedActor)?savedActorDisplayArtwork(linkedActor):'';
  const card = {...base, category: profile.category, categoryLabel: meta.label, icon: meta.icon,
    subtitle: profile.subtitle, summary: profile.summary || base.summary,
    img: actorArtwork || profile.heroImage || entry.img || null};
  if (compact) return card;
  return {
    ...card,
    knownActorUuid: String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, 'knownPersonV1')?.actorUuid || ''),
    body: profile.body || stripMarkup(journalText(entry)),
    actorId: profile.actorId,
    syncedToJournal: Boolean(getWorldSyncPage(entry, profile)),
    heroImage: profile.heroImage,
    facts: profile.facts,
    hasTomeProfile: Boolean(profile.subtitle || profile.summary || profile.body || profile.heroImage || profile.facts.length)
  };
}

function semanticRelationLabel(value = "") {
  return String(value || "related")
    .trim()
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function semanticRelationNote(edge, targetEntity) {
  const attrs = targetEntity ? edge?.attributes?.contact || targetEntity.attributes || {} : {};
  const parts = [
    edge?.status ? semanticRelationLabel(edge.status) : "",
    edge?.origin ? semanticRelationLabel(edge.origin) : "",
    attrs.profession ? String(attrs.profession).trim() : "",
    attrs.culture ? String(attrs.culture).trim() : "",
    attrs.location ? String(attrs.location).trim() : ""
  ].filter(Boolean);
  return [...new Set(parts)].join(" · ");
}

function contextualSemanticRelationsForActor(actor) {
  if (!actor) return [];

  const moduleApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api;
  const discovery = moduleApi?.discovery;
  if (!discovery?.relationshipsFor || !discovery?.get) return [];

  const contactRows = moduleApi?.contactProjections?.list?.() || [];
  const contactBySemanticKey = new Map(
    contactRows
      .filter((row) => row?.active !== false)
      .map((row) => [String(row.semanticKey || row.key || "").trim(), row])
      .filter(([key]) => Boolean(key))
  );

  const sourceUuid = String(actor.uuid || "").trim();
  const edges = discovery.relationshipsFor(sourceUuid) || [];
  const rows = [];

  for (const edge of edges) {
    if (edge?.kind !== "relationship" || edge?.origin === "foundry-structure") continue;
    const fromUuid = String(edge?.from?.canonicalUuid || "").trim();
    if (fromUuid && fromUuid !== sourceUuid) continue;

    const semanticKey = String(edge?.to?.semanticKey || "").trim();
    const targetEntity = discovery.get(edge?.to?.key)
      || (edge?.to?.canonicalUuid ? discovery.get(edge.to.canonicalUuid) : null);

    const targetEntityKey = String(targetEntity?.key || edge?.to?.key || edge?.to?.entityKey || "").trim();
    const canonicalUuid = String(targetEntity?.canonicalUuid || edge?.to?.canonicalUuid || "").trim();
    let targetActor = null;
    if (canonicalUuid.startsWith("Actor.")) {
      const candidate = game.actors.get(canonicalUuid.slice(6)) || null;
      if (candidate && !readableRelationTarget(candidate,{user:game.user,users:game.users.contents,journals:game.journal.contents,canView:canViewInTome})) continue;
      targetActor = candidate;
    }

    let action = "";
    let actorId = "";
    let journalId = "";
    let target = null;
    let sourceBadge = "Campaign Contact";

    if (targetActor) {
      const destination=readableRelationTarget(targetActor,{user:game.user,users:game.users.contents,journals:game.journal.contents,canView:canViewInTome});
      if(!destination)continue;
      const view = destination.document.documentName==='Actor'?actorView(destination.document):worldEntryView(destination.document);
      const contactName = destination.journalId && !game.user.isGM ? "" : edge?.attributes?.contact?.name;
      target = { ...view, name:contactName || view.name, img:view.img || "icons/svg/mystery-man.svg" };
      action = destination.action;
      actorId = destination.actorId;
      journalId = destination.journalId;
      sourceBadge = journalId?'Known person':'Linked Actor';
    } else {
      // Semantic-only or unresolved relationship targets require a Contact
      // projection that is readable by the current viewer. Do not synthesize
      // a fallback from Discovery when the projection is absent from the
      // viewer-scoped list: that absence may itself be a permission boundary.
      const projected = contactBySemanticKey.get(semanticKey) || null;
      if (!projected) continue;

      const journal = projected?.journalId ? game.journal.get(projected.journalId) : null;
      if (!journal || !canViewInTome(journal)) continue;

      const view = worldEntryView(journal);
      target = {
        id:journal.id,
        name:view.name || targetEntity?.name || "Contact",
        img:view.img || "icons/svg/mystery-man.svg"
      };
      action = "openWorldProfile";
      journalId = journal.id;
      sourceBadge = "Contact";
    }

    if (!target) continue;

    const relationshipKey = String(edge?.key || "").trim();
    const targetUuid = String(targetActor?.uuid || canonicalUuid || "").trim();
    const targetIdentity = targetUuid
      ? `uuid:${targetUuid}`
      : semanticKey
        ? `semantic:${semanticKey}`
        : targetEntityKey
          ? `entity:${targetEntityKey}`
          : relationshipKey
            ? `relationship:${relationshipKey}`
            : "";

    rows.push({
      semantic:true,
      semanticKey,
      targetEntityKey,
      targetUuid,
      targetIdentity,
      relationshipKey,
      provider:String(edge?.provenance?.[0]?.provider || "").trim(),
      authority:String(edge?.authority || targetEntity?.authority || "system").trim(),
      actorId,
      journalId,
      action,
      label:semanticRelationLabel(edge?.role || "related"),
      note:semanticRelationNote(edge, journalId&&!game.user.isGM?null:targetEntity),
      gmOnly:false,
      sourceBadge,
      target
    });
  }

  return rows;
}

function contextualRelationTargetIdentity(relation, fallback = "") {
  const explicit = String(relation?.targetIdentity || "").trim();
  if (explicit) return explicit;

  const targetUuid = String(relation?.targetUuid || "").trim();
  if (targetUuid) return `uuid:${targetUuid}`;

  const actorId = String(relation?.actorId || "").trim();
  if (actorId) {
    const actor = game.actors.get(actorId);
    if (actor?.uuid) return `uuid:${actor.uuid}`;
    return `actor:${actorId}`;
  }

  const semanticKey = String(relation?.semanticKey || "").trim();
  if (semanticKey) return `semantic:${semanticKey}`;

  const entityKey = String(relation?.targetEntityKey || "").trim();
  if (entityKey) return `entity:${entityKey}`;

  const relationshipKey = String(relation?.relationshipKey || "").trim();
  if (relationshipKey) return `relationship:${relationshipKey}`;

  return fallback;
}

function contextualRelationNavigationRank(relation) {
  if (relation?.actorId && relation?.action === "openProfile") return 3;
  if (relation?.journalId && relation?.action === "openWorldProfile") return 2;
  return relation?.action ? 1 : 0;
}

function contextualRelationFacet(relation) {
  return {
    label:String(relation?.label || "Related").trim() || "Related",
    note:String(relation?.note || "").trim(),
    gmOnly:Boolean(relation?.gmOnly),
    semantic:Boolean(relation?.semantic),
    authority:String(relation?.authority || (relation?.semantic ? "system" : "tome-extension")).trim(),
    provider:String(relation?.provider || "").trim(),
    relationshipKey:String(relation?.relationshipKey || "").trim()
  };
}

/**
 * Converge presentation by stable target identity, never by display name.
 *
 * Structured semantic relations are considered first so current system-owned
 * navigation/presentation remains primary. Tome-authored/manual relations are
 * preserved as additional facets/notes on the same person instead of creating
 * a second person card.
 */
function convergeContextualRelations(manualRelations = [], semanticRelations = []) {
  const groups = new Map();
  const order = [];
  const rows = [...semanticRelations, ...manualRelations];

  rows.forEach((relation, index) => {
    const fallback = `row:${relation?.semantic ? "semantic" : "manual"}:${index}`;
    const identity = contextualRelationTargetIdentity(relation, fallback);
    let group = groups.get(identity);

    if (!group) {
      group = {
        ...relation,
        targetIdentity:identity,
        facets:[],
        semantic:false,
        gmOnly:false
      };
      groups.set(identity, group);
      order.push(identity);
    }

    const currentRank = contextualRelationNavigationRank(group);
    const candidateRank = contextualRelationNavigationRank(relation);
    if (candidateRank > currentRank) {
      group.action = relation.action || "";
      group.actorId = relation.actorId || "";
      group.journalId = relation.journalId || "";
      group.target = relation.target || group.target;
      group.sourceBadge = relation.sourceBadge || group.sourceBadge || "";
      group.targetUuid = relation.targetUuid || group.targetUuid || "";
    } else if (!group.sourceBadge && relation?.sourceBadge) {
      group.sourceBadge = relation.sourceBadge;
    }

    const facet = contextualRelationFacet(relation);
    const facetKey = [
      normalizeImportName(facet.label),
      normalizeImportName(facet.note),
      facet.gmOnly ? "gm" : "players",
      facet.semantic ? "semantic" : "manual"
    ].join("|");

    if (!group.facets.some((existing) => existing._key === facetKey)) {
      group.facets.push({ ...facet, _key:facetKey });
    }

    group.semantic = group.semantic || Boolean(relation?.semantic);
  });

  return order.map((identity) => {
    const group = groups.get(identity);
    const labels = [];
    const labelKeys = new Set();
    const details = [];
    const detailKeys = new Set();

    for (const facet of group.facets) {
      const labelKey = normalizeImportName(facet.label);
      if (labelKey && !labelKeys.has(labelKey)) {
        labelKeys.add(labelKey);
        labels.push(facet.label);
      }

      if (facet.note) {
        const detailKey = `${normalizeImportName(facet.note)}|${facet.gmOnly ? "gm" : "players"}`;
        if (!detailKeys.has(detailKey)) {
          detailKeys.add(detailKey);
          details.push({
            text:facet.note,
            gmOnly:facet.gmOnly,
            semantic:facet.semantic
          });
        }
      }
    }

    const facets = group.facets.map(({ _key, ...facet }) => facet);
    return {
      ...group,
      facets,
      label:labels.join(" · ") || "Related",
      note:"",
      details,
      gmOnly:facets.length > 0 && facets.every((facet) => facet.gmOnly),
      semantic:facets.some((facet) => facet.semantic)
    };
  });
}

function isAutomaticSemanticContactProjection(document) {
  const projection = globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, "semanticProjection");
  return Boolean(projection && typeof projection === "object" && projection.kind === "contact");
}

/**
 * v0.1.0 used a world setting containing Actor IDs. Keep reading it as a
 * backwards-compatible fallback while v0.1.1 moves membership onto Actor flags.
 */
function getLegacyGroupActorIds() {
  return safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, "groupActors"), []);
}

function actorIsGroupMember(actor, legacyIds = new Set()) {
  const flagged = globalThis.ATTestAI.flags(actor).getFlag(MODULE_ID, FLAGS.GROUP_MEMBER);
  if (flagged === true) return true;
  if (flagged === false) return false;
  return legacyIds.has(actor.id);
}

function getGroupActors() {
  const legacyIds = new Set(getLegacyGroupActorIds());
  const sortMode = String(globalThis.ATTestAI.settings.get(MODULE_ID, "groupSort") || "manual");

  return game.actors.contents
    .filter((actor) => canViewInTome(actor))
    .filter((actor) => actorIsGroupMember(actor, legacyIds))
    .sort((a, b) => {
      if (sortMode === "name") return a.name.localeCompare(b.name, game.i18n.lang, { numeric: true });
      const aOrder = Number(globalThis.ATTestAI.flags(a).getFlag(MODULE_ID, FLAGS.GROUP_ORDER) ?? 9999);
      const bOrder = Number(globalThis.ATTestAI.flags(b).getFlag(MODULE_ID, FLAGS.GROUP_ORDER) ?? 9999);
      if (aOrder !== bOrder) return aOrder - bOrder;
      return a.name.localeCompare(b.name, game.i18n.lang, { numeric: true });
    })
    .map(actorView);
}


function parseTomeRefKey(refKey = "") {
  const match = String(refKey || "").trim().match(/^(session|quest|world|rule|actor):(.+)$/i);
  if (!match) return null;
  return { type: match[1].toLowerCase(), id: match[2] };
}

function resolveTomeRefKey(refKey = "") {
  const parsed = parseTomeRefKey(refKey);
  if (!parsed) return null;
  if (parsed.type === "actor") return game.actors.get(parsed.id) || null;
  const journal = game.journal.get(parsed.id) || null;
  if (!journal) return null;
  const inferred = inferJournalRefKey(journal);
  if (!inferred) return null;
  const inferredType = inferred.split(":")[0];
  return inferredType === parsed.type ? journal : null;
}

function validExplicitLinkTarget(key, id) {
  const targetId = String(id || "").trim();
  if (!targetId) return false;
  if (key === "actors") return Boolean(game.actors.get(targetId));
  const journal = game.journal.get(targetId);
  if (!journal) return false;
  const type = inferJournalRefKey(journal).split(":")[0];
  return (key === "sessions" && type === "session")
    || (key === "quests" && type === "quest")
    || (key === "world" && type === "world");
}

function healthIssue(code, label, detail, repairable = false, document = null) {
  return {
    code,
    label,
    detail: String(detail || ""),
    repairable: Boolean(repairable),
    documentName: document?.name || "",
    documentId: document?.id || "",
    documentType: document?.documentName || ""
  };
}

function buildTomeHealthReport() {
  const issues = [];
  let checked = 0;

  const favorites = getFavoriteRefs();
  const recent = getRecentRefs();
  for (const [kind, refs] of [["Favorite", favorites], ["Recent", recent]]) {
    for (const ref of refs) {
      checked += 1;
      if (!resolveTomeRefKey(ref)) issues.push(healthIssue("stale-client-ref", `${kind} points to missing content`, ref, true));
    }
  }

  const journalDocs = game.journal?.contents || [];
  const actorDocs = game.actors?.contents || [];
  const allDocs = [...journalDocs, ...actorDocs];
  for (const document of allDocs) {
    checked += 1;
    const rawLinksFlag = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.LINKS);
    if (rawLinksFlag != null && (typeof rawLinksFlag !== "object" || Array.isArray(rawLinksFlag))) {
      issues.push(healthIssue("malformed-links", "Malformed explicit cross-links", "Links flag is not an object.", true, document));
    }
    const links = getTomeLinks(document);
    for (const [key, ids] of Object.entries(links)) {
      for (const id of ids) {
        checked += 1;
        if (!validExplicitLinkTarget(key, id)) issues.push(healthIssue("broken-explicit-link", `Broken or mismatched ${key} cross-link`, id, true, document));
      }
    }

    const rawAccess = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.ACCESS);
    if (rawAccess != null && (typeof rawAccess !== "object" || Array.isArray(rawAccess))) {
      issues.push(healthIssue("malformed-access", "Malformed Tome access metadata", "Access flag is not an object.", true, document));
    } else if (rawAccess && (Object.hasOwn(rawAccess, "notes") || Object.hasOwn(rawAccess, "gmNotes"))) {
      issues.push(healthIssue("legacy-private-access", "Legacy GM Notes are still stored on a shared Document", "Run safe repair to migrate them into the private GM user vault.", true, document));
    }
  }

  if (game.user?.isGM) {
    const vault = getPrivateVault();
    for (const [key, overlay] of Object.entries(vault)) {
      checked += 1;
      const source = resolvePrivateVaultKey(key);
      if (!source) {
        issues.push(healthIssue("stale-private-vault", "Private GM data points to deleted content", key, true));
        continue;
      }
      const relations = Array.isArray(overlay?.relations) ? overlay.relations : [];
      for (const relation of relations) {
        const targetId = String(relation?.actorId || "").trim();
        if (targetId && !game.actors.get(targetId)) issues.push(healthIssue("broken-private-relation", "Private GM relation target is missing", targetId, true, source));
      }
    }
  }

  for (const actor of actorDocs) {
    checked += 1;
    const raw = globalThis.ATTestAI.flags(actor).getFlag?.(MODULE_ID, FLAGS.PROFILE);
    if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) {
      issues.push(healthIssue("malformed-actor-profile", "Malformed character profile", "Profile flag is not an object.", true, actor));
      continue;
    }
    const legacyPrivateFacts = (Array.isArray(raw?.facts) ? raw.facts : []).filter((fact) => factVisibility(fact?.visibility) === "gm");
    const legacyPrivateRelations = (Array.isArray(raw?.relations) ? raw.relations : []).filter((relation) => factVisibility(relation?.visibility) === "gm");
    if (legacyPrivateFacts.length || legacyPrivateRelations.length) issues.push(healthIssue("legacy-private-profile", "Legacy private Character data is still stored on a shared Actor", `${legacyPrivateFacts.length} fact(s), ${legacyPrivateRelations.length} relation(s)`, true, actor));
    const relations = Array.isArray(raw?.relations) ? raw.relations : [];
    for (const relation of relations) {
      const targetId = String(relation?.actorId || "").trim();
      if (targetId && !game.actors.get(targetId)) issues.push(healthIssue("broken-relation", "Character relation target is missing", targetId, true, actor));
    }
    const firstSessionId = String(raw?.firstSessionId || "").trim();
    if (firstSessionId && !game.journal.get(firstSessionId)) issues.push(healthIssue("broken-first-session", "First appeared Session is missing", firstSessionId, true, actor));
  }

  for (const journal of journalDocs) {
    checked += 1;
    const ref = inferJournalRefKey(journal);
    const type = ref ? ref.split(":")[0] : "";
    if (type === "quest") {
      const rawStatus = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, "status");
      if (rawStatus != null && !["active", "completed", "failed", "dormant"].includes(String(rawStatus).toLowerCase())) {
        issues.push(healthIssue("invalid-quest-status", "Unsupported Quest status", String(rawStatus), true, journal));
      }
    }
    if (type === "world") {
      const rawProfile = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, FLAGS.WORLD_PROFILE);
      if (rawProfile != null && (typeof rawProfile !== "object" || Array.isArray(rawProfile))) {
        issues.push(healthIssue("malformed-world-profile", "Malformed World profile", "World profile flag is not an object.", true, journal));
      } else {
        if (rawProfile?.category && !WORLD_CATEGORIES[String(rawProfile.category).toLowerCase()]) issues.push(healthIssue("invalid-world-category", "Unsupported World category", String(rawProfile.category), true, journal));
        const legacyPrivateFacts = (Array.isArray(rawProfile?.facts) ? rawProfile.facts : []).filter((fact) => factVisibility(fact?.visibility) === "gm");
        if (legacyPrivateFacts.length) issues.push(healthIssue("legacy-private-world", "Legacy private World facts are still stored on a shared Journal", `${legacyPrivateFacts.length} fact(s)`, true, journal));
      }
    }
  }

  const sessions = sectionEntries("sessions").map(entryView).filter((entry) => entry.sessionNumber != null);
  const bySessionNumber = new Map();
  for (const session of sessions) {
    const list = bySessionNumber.get(session.sessionNumber) || [];
    list.push(session.name);
    bySessionNumber.set(session.sessionNumber, list);
  }
  for (const [number, names] of bySessionNumber.entries()) {
    if (names.length > 1) issues.push(healthIssue("duplicate-session-number", `Duplicate Session ${number}`, names.join(" · "), false));
  }

  const ambiguitySets = [
    ["Actor", actorDocs],
    ["Quest", sectionEntries("quests")],
    ["World", sectionEntries("world")]
  ];
  for (const [kind, docs] of ambiguitySets) {
    const names = new Map();
    for (const doc of docs) {
      const key = normalizeImportName(doc.name);
      if (!key) continue;
      const list = names.get(key) || [];
      list.push(doc.name);
      names.set(key, list);
    }
    for (const values of names.values()) {
      if (values.length > 1) issues.push(healthIssue("duplicate-name", `Duplicate ${kind} name may make automatic linking ambiguous`, values.join(" · "), false));
    }
  }

  const repairable = issues.filter((issue) => issue.repairable).length;
  return {
    ran: true,
    timestamp: Date.now(),
    checked,
    issues,
    issueCount: issues.length,
    repairable,
    warningCount: issues.length - repairable,
    healthy: issues.length === 0,
    summary: issues.length === 0
      ? `Healthy — ${checked} references and Tome records checked.`
      : `${issues.length} issue${issues.length === 1 ? "" : "s"} found · ${repairable} safe repair${repairable === 1 ? "" : "s"} available.`
  };
}

async function repairTomeHealthIssues() {
  if (!game.user?.isGM) throw new Error("Only a GM can repair Adventurer's Tome data.");
  const before = buildTomeHealthReport();
  let repaired = 0;
  const migration = await migrateLegacyPrivateData();
  if (migration.migrated) repaired += migration.migrated;

  const validFavorites = getFavoriteRefs().filter((ref) => resolveTomeRefKey(ref));
  if (validFavorites.length !== getFavoriteRefs().length) { await setFavoriteRefs(validFavorites); repaired += 1; }
  const validRecent = getRecentRefs().filter((ref) => resolveTomeRefKey(ref));
  if (validRecent.length !== getRecentRefs().length) { await globalThis.ATTestAI.settings.set(MODULE_ID, "recentItems", JSON.stringify(validRecent)); repaired += 1; }

  const vault = getPrivateVault();
  let vaultChanged = false;
  for (const key of Object.keys(vault)) {
    const source = resolvePrivateVaultKey(key);
    if (!source) { delete vault[key]; vaultChanged = true; repaired += 1; continue; }
    if (Array.isArray(vault[key]?.relations)) {
      const cleaned = vault[key].relations.filter((relation) => !relation?.actorId || Boolean(game.actors.get(String(relation.actorId))));
      if (cleaned.length !== vault[key].relations.length) { vault[key].relations = cleaned; vaultChanged = true; repaired += 1; }
    }
  }
  if (vaultChanged) await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_VAULT_SETTING, JSON.stringify(vault));

  for (const document of [...(game.journal?.contents || []), ...(game.actors?.contents || [])]) {
    const rawLinksFlag = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.LINKS);
    const rawLinks = getTomeLinks(document);
    const cleaned = {
      sessions: rawLinks.sessions.filter((id) => validExplicitLinkTarget("sessions", id)),
      quests: rawLinks.quests.filter((id) => validExplicitLinkTarget("quests", id)),
      world: rawLinks.world.filter((id) => validExplicitLinkTarget("world", id)),
      actors: rawLinks.actors.filter((id) => validExplicitLinkTarget("actors", id))
    };
    if ((rawLinksFlag != null && (typeof rawLinksFlag !== "object" || Array.isArray(rawLinksFlag))) || JSON.stringify(rawLinks) !== JSON.stringify(cleaned)) { await globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.LINKS, cleaned); repaired += 1; }

    const rawAccess = globalThis.ATTestAI.flags(document).getFlag?.(MODULE_ID, FLAGS.ACCESS);
    if (rawAccess != null && (typeof rawAccess !== "object" || Array.isArray(rawAccess))) {
      await globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.ACCESS, publicAccessData(document)); repaired += 1;
    }
  }

  for (const actor of game.actors?.contents || []) {
    const raw = globalThis.ATTestAI.flags(actor).getFlag?.(MODULE_ID, FLAGS.PROFILE);
    if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) {
      await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.PROFILE, {}); repaired += 1; continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const next = foundry.utils.deepClone(raw);
    let actorChanged = false;
    if (Array.isArray(next.relations)) {
      const cleaned = next.relations.filter((relation) => !relation?.actorId || Boolean(game.actors.get(String(relation.actorId))));
      if (cleaned.length !== next.relations.length) { next.relations = cleaned; actorChanged = true; repaired += 1; }
    }
    if (next.firstSessionId && !game.journal.get(String(next.firstSessionId))) { next.firstSessionId = ""; actorChanged = true; repaired += 1; }
    if (actorChanged) await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.PROFILE, next);
  }

  for (const journal of game.journal?.contents || []) {
    const ref = inferJournalRefKey(journal);
    const type = ref ? ref.split(":")[0] : "";
    if (type === "quest") {
      const rawStatus = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, "status");
      if (rawStatus != null && !["active", "completed", "failed", "dormant"].includes(String(rawStatus).toLowerCase())) {
        await globalThis.ATTestAI.flags(journal).setFlag(MODULE_ID, "status", normalizeQuestStatus(rawStatus)); repaired += 1;
      }
    }
    if (type === "world") {
      const rawProfile = globalThis.ATTestAI.flags(journal).getFlag?.(MODULE_ID, FLAGS.WORLD_PROFILE);
      if (rawProfile != null && (typeof rawProfile !== "object" || Array.isArray(rawProfile))) {
        await globalThis.ATTestAI.flags(journal).setFlag(MODULE_ID, FLAGS.WORLD_PROFILE, {}); repaired += 1;
      } else if (rawProfile?.category && !WORLD_CATEGORIES[String(rawProfile.category).toLowerCase()]) {
        const next = foundry.utils.deepClone(rawProfile);
        next.category = inferWorldCategory(journal);
        await globalThis.ATTestAI.flags(journal).setFlag(MODULE_ID, FLAGS.WORLD_PROFILE, next); repaired += 1;
      }
    }
  }

  return { before, after: buildTomeHealthReport(), repaired };
}

async function createJournalFolder(name, parent = null) {
  const parentId = parent?.id ?? null;
  const existing = game.folders.find((folder) => (
    folder.type === "JournalEntry"
    && folder.name === name
    && (folder.folder?.id ?? null) === parentId
  ));

  if (existing) return existing;
  return Folder.create({ name, type: "JournalEntry", folder: parentId });
}


const DEMO_ASSETS = Object.freeze({
  hobbit: `modules/adventurers-tome/assets/demo/hobbit.svg`,
  ranger: `modules/adventurers-tome/assets/demo/ranger.svg`,
  wizard: `modules/adventurers-tome/assets/demo/wizard.svg`,
  elf: `modules/adventurers-tome/assets/demo/elf.svg`,
  dwarf: `modules/adventurers-tome/assets/demo/dwarf.svg`,
  warrior: `modules/adventurers-tome/assets/demo/warrior.svg`,
  noble: `modules/adventurers-tome/assets/demo/noble.svg`,
  shadow: `modules/adventurers-tome/assets/demo/shadow.svg`,
  location: `modules/adventurers-tome/assets/demo/location.svg`,
  item: `modules/adventurers-tome/assets/demo/item.svg`,
  faction: `modules/adventurers-tome/assets/demo/faction.svg`,
  lore: `modules/adventurers-tome/assets/demo/lore.svg`
});

const DEMO_PRESENTATION_KEYS = Object.freeze([
  "campaignTitle",
  "campaignSubtitle",
  "background",
  "currentLocation",
  "sessionLabel",
  "welcomeTitle",
  "welcomeText"
]);

function demoFlagData(extra = {}) {
  return { [MODULE_ID]: { [FLAGS.DEMO]: true, ...extra } };
}

function isDemoDocument(document) {
  return Boolean(globalThis.ATTestAI.flags(document)?.getFlag?.(MODULE_ID, FLAGS.DEMO));
}

function getDemoState() {
  return safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, "demoState"), {});
}

function getDemoSummary() {
  const actors = game.actors.contents.filter(isDemoDocument).length;
  const journals = game.journal.contents.filter(isDemoDocument).length;
  const folders = game.folders.filter(isDemoDocument).length;
  const state = getDemoState();
  return {
    active: Boolean(actors || journals || folders || state?.active),
    variant: String(state?.variant || ""),
    variantLabel: state?.campaign === "ashen-road"
      ? (state?.variant === "full" ? "Full Ashen Road Demo" : state?.variant === "small" ? "Small Ashen Road Demo" : "Ashen Road Demo")
      : (state?.variant === "full" ? "Legacy Full Demo" : state?.variant === "small" ? "Legacy Small Demo" : "Demo data"),
    actors,
    journals,
    folders
  };
}

function demoOwnership() {
  return { default: CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2 };
}

function getDemoActorType() {
  const listed = Array.isArray(game.documentTypes?.Actor) ? game.documentTypes.Actor : [];
  const configured = Object.keys(CONFIG.Actor?.typeLabels ?? {});
  const types = [...new Set([...listed, ...configured])].filter(Boolean);
  const preferred = ["character", "pc", "player", "hero", "adventurer"];
  return preferred.find((type) => types.includes(type)) || types[0] || null;
}

async function createDemoFolder(name, type, parent = null) {
  const parentId = parent?.id ?? null;
  const existing = game.folders.find((folder) => (
    folder.type === type
    && folder.name === name
    && (folder.folder?.id ?? null) === parentId
    && isDemoDocument(folder)
  ));
  if (existing) return existing;
  return Folder.create({ name, type, folder: parentId, flags: demoFlagData() });
}

function demoPageData(name, html) {
  return [{
    name,
    type: "text",
    text: {
      format: CONST.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1,
      content: html
    }
  }];
}

function demoParagraphs(...paragraphs) {
  return paragraphs.filter(Boolean).map((text) => `<p>${text}</p>`).join("");
}

function getDemoDefinition(variant = "small") {
  const full = variant === "full";

  const sessions = [
    { key: "s01", name: "Session 01 — The Lantern at Greyhaven", small: true, text: "A rain-soaked arrival in Greyhaven draws the party into the disappearance of a royal cartographer and the first rumours of the Ashen Road." },
    { key: "s02", name: "Session 02 — The Missing Cartographer", small: true, text: "Clues in Greyhaven lead the party toward Blackroot Forest, where abandoned survey markers point to a route no modern map records." },
    { key: "s03", name: "Session 03 — Shadows on the Ashen Road", small: true, text: "On the old road east, the party survives an ambush and finds evidence that someone is reopening sealed waystations along the frontier." },
    { key: "s04", name: "Session 04 — Blackroot Crossing", small: true, text: "The company crosses flooded woodland, bargains with Tovin Ash, and discovers a hidden entrance beneath the roots of an ancient bridge." },
    { key: "s05", name: "Session 05 — The Broken Observatory", small: true, text: "At the Broken Observatory, Mira Vale deciphers a damaged star chart while the Lantern Company searches the ruins for a missing relic." },
    { key: "s06", name: "Session 06 — The Bell Beneath the Hill", text: "A buried bell rings beneath Starfall Marsh, awakening old wards and drawing the Pale Traveller closer to the party." },
    { key: "s07", name: "Session 07 — Guests of House Valmere", text: "House Valmere offers shelter, politics, and carefully measured hospitality while evidence points toward a conspiracy inside Greyhaven." },
    { key: "s08", name: "Session 08 — The Flooded Archive", text: "The party descends into the Flooded Archive, recovers part of the Star Map, and learns why the Ashen Seal was broken generations ago." },
    { key: "s09", name: "Session 09 — The Silent Watchtower", text: "At the Silent Watchtower, Eryn Thorne discovers that the wardens vanished without a fight and left one warning carved into the stone." },
    { key: "s10", name: "Session 10 — Ember Pass", text: "The road through Ember Pass becomes a race against weather, raiders, and a caravan carrying the second fragment of the Star Map." },
    { key: "s11", name: "Session 11 — The Hollow Crown", text: "Beneath the Hollow Crown Ruins, the party confronts the Ashen Choir and learns that the old kings were protecting something rather than hiding treasure." },
    { key: "s12", name: "Session 12 — Siege of Greyhaven", text: "Greyhaven closes its gates as the Ashen Choir moves openly, forcing Captain Orlan and the party to choose what to defend first." },
    { key: "s13", name: "Session 13 — Beneath the Glass Vault", text: "The restored Star Map opens the path to the Glass Vault, where impossible reflections reveal the final purpose of the Ashen Seal." },
    { key: "s14", name: "Session 14 — The Broken Seal", text: "At Cinder Bridge, every unresolved alliance and secret converges as the party decides whether the Ashen Seal should be restored, remade, or destroyed." }
  ].filter((entry) => full || entry.small);

  const quests = [
    { name: "Find the Missing Cartographer", small: true, status: "active", featured: true, text: "Follow the vanished surveyor's trail from Greyhaven into Blackroot Forest and recover the missing expedition records." },
    { name: "Whispers Beneath Greyhaven", small: true, status: "active", featured: true, text: "Investigate reports of voices below the old city and determine who is using the forgotten tunnels." },
    { name: "Secure the Broken Observatory", small: true, status: "completed", text: "Clear the ruined observatory, recover its surviving records, and make the site safe enough for study." },
    { name: "Escort the Ember Caravan", small: true, status: "completed", text: "Guide a supply caravan through Ember Pass before winter closes the eastern road." },
    { name: "Recover the Star Map", status: "active", featured: true, text: "Reassemble the ancient Star Map from fragments scattered between the Flooded Archive, Ember Pass, and the Glass Vault." },
    { name: "Unmask the Lantern Thief", status: "completed", text: "Discover who has been stealing signal lanterns from Greyhaven's walls and why the thefts matter." },
    { name: "Warn House Valmere", status: "completed", text: "Deliver proof of the Ashen Choir's plans before House Valmere commits its riders elsewhere." },
    { name: "Break the Ashen Seal", status: "active", featured: true, text: "Reach the Glass Vault and decide how to deal with the damaged ward that anchors the Ashen Road." },
    { name: "The Bell in the Deep", status: "dormant", text: "Return to the buried bell beneath Starfall Marsh once the party understands what answered its call." },
    { name: "Return to Blackroot", status: "dormant", text: "Tovin Ash claims the forest is changing again and asks the party to return when the eastern road is secure." },
    { name: "Save the North Gate", status: "failed", text: "Hold Greyhaven's North Gate during the first assault. The gate was lost, but the survivors escaped into the inner city." }
  ].filter((entry) => full || entry.small);

  const actors = [
    { key: "kael", name: "Kael Rowan", role: "ranger", group: true, small: true, title: "Roadwarden", subtitle: "Scout of the Lantern Company", first: "s01", motto: "A road is safest when someone remembers where it failed.", summary: "A patient frontier scout who reads roads, weather, and people with the same careful attention.", bio: "Kael Rowan spent years carrying messages between isolated settlements before joining the Lantern Company. He distrusts grand plans but has an instinct for noticing the small failures that become disasters later.", facts: [["Homeland", "Greyhaven March"], ["Calling", "Roadwarden"], ["Known for", "Quiet observation"]], relations: [["mira", "Trusted scholar", "He relies on Mira to explain what the old maps omit."], ["orlan", "Former commander", "Captain Orlan trained him as a young scout."], ["tovin", "Old contact", "They know the same roads for very different reasons."]] },
    { key: "mira", name: "Mira Vale", role: "wizard", group: true, small: true, title: "Star-reader", subtitle: "Scholar of the Glass Archive", first: "s01", motto: "Every mystery leaves a pattern somewhere.", summary: "A disciplined occult scholar whose curiosity is strongest when old records contradict accepted history.", bio: "Mira trained among archivists rather than battle-mages. Her greatest strength is connecting damaged records, half-remembered rituals, and physical evidence into a coherent theory before anyone else sees the pattern.", facts: [["Discipline", "Celestial lore"], ["Former post", "Glass Archive"], ["Weakness", "Cannot leave a contradiction alone"]], relations: [["kael", "Trusted scout", "Kael keeps her theories grounded in what is actually on the road."], ["selene", "Mentor", "Archivist Selene taught her how to read damaged star tables."], ["pale", "Unanswered question", "The Pale Traveller seems to recognise her research."]] },
    { key: "brunna", name: "Brunna Stonehand", role: "dwarf", group: true, small: true, title: "Vaultbreaker", subtitle: "Engineer of the Deep Roads", first: "s01", motto: "If it was built, it can be understood.", summary: "A practical engineer who treats ruins as machines with forgotten purposes rather than tombs.", bio: "Brunna joined the expedition to study the roadworks beneath Greyhaven. She is blunt, methodical, and deeply suspicious of anyone who calls a dangerous mechanism sacred instead of explaining how it works.", facts: [["Trade", "Engineer"], ["Specialty", "Ancient mechanisms"], ["Keepsake", "A brass survey chain"]], relations: [["amara", "Protective friend", "Amara has patched Brunna up more times than either admits."], ["cassian", "Professional distrust", "House Valmere funded projects Brunna considers dangerously rushed."]] },
    { key: "eryn", name: "Eryn Thorne", role: "elf", group: true, small: true, title: "Greenpath Hunter", subtitle: "Warden of Blackroot", first: "s02", motto: "The forest remembers every shortcut.", summary: "A swift hunter from Blackroot Forest whose local knowledge repeatedly saves the party from taking the obvious route.", bio: "Eryn grew up among wardens who treat the forest as a living border rather than empty wilderness. They join the party after the disappearance of the cartographer threatens to draw soldiers into places best left undisturbed.", facts: [["Home", "Blackroot Forest"], ["Role", "Warden"], ["Talent", "Tracking without trail"]], relations: [["tovin", "Complicated ally", "Tovin knows the old poacher paths better than anyone."], ["kael", "Professional respect", "They disagree often but trust each other's field judgement."]] },
    { key: "amara", name: "Sister Amara", role: "noble", group: true, small: true, title: "Lantern Healer", subtitle: "Keeper of the Last Light", first: "s01", motto: "Hope is a duty before it is a feeling.", summary: "A healer and mediator whose calm presence often keeps frightened people from becoming dangerous crowds.", bio: "Amara serves a small charitable order that maintains roadside shelters and signal lamps. She joined the party to investigate why several lamps along the Ashen Road went dark on the same night.", facts: [["Order", "Keepers of the Last Light"], ["Calling", "Healer"], ["Strength", "Calm under pressure"]], relations: [["brunna", "Close friend", "Their arguments are frequent and affectionate."], ["mara", "Trusted contact", "Mara Venn passes messages through the inn network."], ["orlan", "Moral counterweight", "She challenges Orlan when necessity becomes an excuse."]] },
    { key: "corin", name: "Corin Wren", role: "warrior", group: true, title: "Freeblade", subtitle: "Former Greyhaven guardsman", first: "s03", summary: "A former city guard who left after refusing an order and now sells his sword only when he believes the cause is worth it.", bio: "Corin knows Greyhaven's walls, guard rotations, and political grudges better than he likes to admit. His past makes him useful during the siege and uncomfortable around Captain Orlan.", facts: [["Former rank", "Gate Sergeant"], ["Weapon", "Longsword"], ["Debt", "Owes Mara Venn a favour"]], relations: [["orlan", "Estranged commander", "Neither has forgotten the argument that ended Corin's service."], ["mara", "Friend", "Mara helped him disappear after he left the guard."]] },
    { key: "selene", name: "Archivist Selene", role: "noble", npc: true, small: true, title: "Keeper of Star Records", subtitle: "Senior archivist of Greyhaven", first: "s01", summary: "A careful scholar who knows which records were removed from the archive and who had permission to remove them.", bio: "Selene appears conservative and procedural, but she has quietly preserved copies of records the city council ordered destroyed years ago.", facts: [["Office", "Glass Archive"], ["Specialty", "Star charts"], ["Secret", "Keeps forbidden copies"]], relations: [["mira", "Former student", "Mira was one of her most persistent apprentices."], ["cassian", "Political tension", "House Valmere wants access to records Selene refuses to release."]] },
    { key: "orlan", name: "Captain Orlan", role: "warrior", npc: true, small: true, title: "Captain of the North Gate", subtitle: "Commander of the Greyhaven Wardens", first: "s01", summary: "A disciplined officer balancing public safety, political pressure, and a threat he cannot yet explain to his soldiers.", bio: "Orlan is competent, tired, and unwilling to panic the city without evidence. His caution often frustrates the party, but he consistently puts civilians ahead of reputation.", facts: [["Command", "Greyhaven Wardens"], ["Post", "North Gate"], ["Priority", "Civilian safety"]], relations: [["kael", "Former trainee", "He still trusts Kael's judgement in the field."], ["corin", "Estranged subordinate", "Their old dispute remains unresolved."], ["amara", "Respected critic", "He listens when Amara tells him a decision has gone too far."]] },
    { key: "mara", name: "Mara Venn", role: "noble", npc: true, title: "Innkeeper and broker", subtitle: "Owner of the Lantern & Pike", first: "s01", summary: "A well-connected innkeeper who hears news from merchants, guards, smugglers, and pilgrims before official reports catch up.", bio: "Mara claims she only trades in rooms and meals. In practice, half the city's informal messages pass through her common room or kitchen.", facts: [["Business", "The Lantern & Pike"], ["Network", "Merchants and couriers"], ["Rule", "No drawn steel inside"]], relations: [["amara", "Trusted friend", "Amara uses the inn as a safe relay point."], ["corin", "Old friend", "She helped him after he left the guard."]] },
    { key: "pale", name: "The Pale Traveller", role: "shadow", npc: true, title: "Unknown wanderer", subtitle: "A figure seen along the Ashen Road", first: "s03", summary: "A silent traveller who repeatedly appears near broken wards and seems to know the party's route in advance.", bio: "No one agrees on when the Pale Traveller first arrived in the region. Witnesses describe different clothing, different ages, and the same unmistakable voice.", facts: [["Identity", "Unknown"], ["Seen near", "Broken wards"], ["Pattern", "Always ahead of the party"]], relations: [["mira", "Unanswered connection", "The traveller recognises symbols from Mira's research."], ["nix", "Possible accomplice", "Nix claims never to have met the traveller, too quickly."]] },
    { key: "cassian", name: "Lord Cassian Valmere", role: "noble", npc: true, title: "Head of House Valmere", subtitle: "Patron of the eastern road", first: "s07", summary: "A polished noble whose family wealth depends on the Ashen Road remaining open, safe, and under Valmere influence.", bio: "Cassian is neither openly hostile nor fully trustworthy. He genuinely wants the road protected, but his definition of protection includes control over who may use it.", facts: [["House", "Valmere"], ["Seat", "Cinder Hall"], ["Interest", "Eastern trade"]], relations: [["selene", "Political dispute", "He wants records she refuses to release."], ["brunna", "Difficult contractor", "They disagree about whether speed justifies risk."]] },
    { key: "tovin", name: "Tovin Ash", role: "ranger", npc: true, title: "Blackroot guide", subtitle: "Hunter, poacher, and reluctant informant", first: "s04", summary: "A sharp-eyed guide who knows hidden forest paths and sells information when he believes the buyer will survive using it.", bio: "Tovin is tolerated by the wardens because he notices changes others miss. He rarely tells the whole truth at once, but what he does say is usually accurate.", facts: [["Home", "Blackroot edge"], ["Trade", "Guide"], ["Reputation", "Useful nuisance"]], relations: [["eryn", "Complicated ally", "They have arrested and rescued each other more than once."], ["kael", "Old contact", "They exchange road news when interests align."]] },
    { key: "nix", name: "Nix Fen", role: "shadow", npc: true, title: "Locksmith", subtitle: "Specialist in sealed doors", first: "s08", summary: "A quick-handed locksmith whose expertise becomes suspiciously useful once the party reaches the Flooded Archive.", bio: "Nix insists that every lock is only a conversation between metal and patience. The problem is that someone has already paid them to open several doors the party has not reached yet.", facts: [["Trade", "Locksmith"], ["Known for", "Impossible mechanisms"], ["Current problem", "Two employers"]], relations: [["pale", "Denied connection", "Nix refuses to discuss the Pale Traveller."], ["mara", "Occasional client", "Mara has hired Nix for legitimate work before."]] }
  ].filter((entry) => full || entry.small);

  const world = [
    { name: "Archivist Selene", category: "npc", small: true, subtitle: "Keeper of Star Records", summary: "A senior archivist who has preserved records others wanted forgotten.", body: "Selene manages the oldest surviving star tables in Greyhaven and quietly keeps copies of documents removed from official shelves.", facts: [["Office", "Glass Archive"], ["Connection", "Mira Vale"]] },
    { name: "Captain Orlan", category: "npc", small: true, subtitle: "Commander of the Greyhaven Wardens", summary: "A cautious officer trying to protect the city without causing panic.", body: "Orlan commands the North Gate and becomes one of the party's most important official allies once the threat can no longer be dismissed as rumour.", facts: [["Post", "North Gate"], ["Faction", "Greyhaven Wardens"]] },
    { name: "Mara Venn", category: "npc", subtitle: "Owner of the Lantern & Pike", summary: "An innkeeper whose common room doubles as an informal information exchange.", body: "Mara hears trade news before the council does and has a talent for knowing which rumours are frightened nonsense and which deserve attention.", facts: [["Business", "Lantern & Pike"], ["Network", "Couriers"]] },
    { name: "The Pale Traveller", category: "npc", subtitle: "Unknown wanderer", summary: "A recurring figure seen near broken wards along the Ashen Road.", body: "Witness descriptions vary, but the same calm voice and habit of arriving before disasters make the sightings difficult to dismiss.", facts: [["Identity", "Unknown"], ["Pattern", "Appears before ward failures"]] },
    { name: "Lord Cassian Valmere", category: "npc", subtitle: "Head of House Valmere", summary: "A politically skilled noble whose wealth and influence depend on the eastern road.", body: "Cassian Valmere supports the party when their goals align with his family's interests and becomes dangerous when they do not.", facts: [["House", "Valmere"], ["Seat", "Cinder Hall"]] },
    { name: "Tovin Ash", category: "npc", subtitle: "Blackroot guide", summary: "A hunter and occasional poacher who knows paths omitted from every official map.", body: "Tovin's information is reliable, but he treats truth as something best delivered in useful portions.", facts: [["Region", "Blackroot Forest"], ["Trade", "Guide"]] },
    { name: "Nix Fen", category: "npc", subtitle: "Locksmith of uncertain loyalties", summary: "A specialist in sealed mechanisms whose services have been purchased by more than one side.", body: "Nix is charming, evasive, and far too familiar with the old locks beneath Greyhaven.", facts: [["Trade", "Locksmith"], ["Specialty", "Ancient mechanisms"]] },

    { name: "Greyhaven", category: "location", small: true, subtitle: "River city at the western end of the Ashen Road", summary: "A fortified trade city built around bridges, archive towers, and old tunnels beneath the river cliffs.", body: "Greyhaven is prosperous enough to attract every faction with an interest in the Ashen Road and old enough to have forgotten much of what lies beneath its streets.", facts: [["Population", "Large city"], ["Known for", "Bridges and archives"]] },
    { name: "Blackroot Forest", category: "location", small: true, subtitle: "Ancient woodland east of Greyhaven", summary: "A dense forest where old road markers disappear beneath roots and flooded ground.", body: "Blackroot's wardens maintain paths that do not appear on official maps. Parts of the forest have begun changing since the old seals weakened.", facts: [["Region", "Greyhaven March"], ["Warden", "Eryn Thorne"]] },
    { name: "The Ashen Road", category: "location", small: true, subtitle: "The forgotten eastern road", summary: "A broken imperial road connecting Greyhaven to ruined observatories, watchtowers, and sealed vaults.", body: "Most travellers use newer routes, but the Ashen Road still links structures that were once part of a single defensive network.", facts: [["Condition", "Partially ruined"], ["Direction", "East"]] },
    { name: "The Broken Observatory", category: "location", small: true, subtitle: "Ruined star tower", summary: "A collapsed observatory containing damaged star records and the first fragment of the Star Map.", body: "The tower was abandoned after a fire decades ago. Its lower chambers survived better than the official reports suggest.", facts: [["Status", "Ruined"], ["Discovery", "Star Map fragment"]] },
    { name: "Ember Pass", category: "location", small: true, subtitle: "High road through red granite cliffs", summary: "A narrow mountain route where weather and ambushes can close the road within minutes.", body: "Ember Pass is the fastest route east when open and the worst place in the region to be trapped when the wind turns.", facts: [["Terrain", "Mountain pass"], ["Risk", "Rapid storms"]] },
    { name: "The Flooded Archive", category: "location", subtitle: "Submerged record vault beneath Greyhaven", summary: "A forgotten archive partly flooded by the river and protected by locks older than the current city.", body: "The archive preserves records that never entered the public catalogue, including references to the Ashen Seal and the Glass Vault.", facts: [["Access", "Hidden tunnel"], ["Hazard", "Rising water"]] },
    { name: "The Silent Watchtower", category: "location", subtitle: "Abandoned eastern watchpost", summary: "A fortified tower where the entire garrison vanished without signs of battle.", body: "The tower's signal mirror still works, but its final message was carved into the floor rather than sent west.", facts: [["Status", "Abandoned"], ["Clue", "Carved warning"]] },
    { name: "The Glass Vault", category: "location", subtitle: "Hidden chamber beneath the eastern cliffs", summary: "A sealed complex whose mirrored walls react to the restored Star Map.", body: "The Glass Vault appears to be both archive and control chamber for the network of wards along the Ashen Road.", facts: [["Access", "Star Map"], ["Purpose", "Ward control"]] },
    { name: "Moonwell", category: "location", subtitle: "Cold spring beneath a ruined shrine", summary: "A silver-lit spring used by roadwardens to test whether a seal had been disturbed.", body: "Moonwell water reflects certain ward marks even when they are invisible to the naked eye.", facts: [["Feature", "Reflective spring"], ["Use", "Ward testing"]] },
    { name: "Cinder Bridge", category: "location", subtitle: "Stone bridge across the eastern chasm", summary: "The final intact crossing before the Glass Vault and the place where the Ashen Road narrows to a single defensible route.", body: "Cinder Bridge becomes strategically vital once the ward network starts failing.", facts: [["Structure", "Ancient bridge"], ["Importance", "Eastern chokepoint"]] },
    { name: "Valmere Estate", category: "location", subtitle: "Valmere estate above Greyhaven", summary: "A fortified manor used for diplomacy, trade negotiations, and private meetings far from the city council chamber.", body: "The estate is elegant, heavily guarded, and filled with maps showing roads that House Valmere officially claims not to know.", facts: [["Owner", "House Valmere"], ["Type", "Fortified estate"]] },
    { name: "Hollow Crown Ruins", category: "location", subtitle: "Hilltop ruins of a forgotten dynasty", summary: "Broken halls surrounding a circular throne chamber carved directly into the hill.", body: "The ruins were once thought ceremonial. Evidence found beneath the throne suggests the site controlled part of the ward network.", facts: [["Age", "Ancient"], ["Linked faction", "Ashen Choir"]] },
    { name: "North Gate", category: "location", subtitle: "Greyhaven's northern fortification", summary: "A busy gate controlling military and caravan traffic into the city.", body: "The gate becomes a major defensive position during the Siege of Greyhaven and later a symbol of the cost of the conflict.", facts: [["Commander", "Captain Orlan"], ["Status", "Contested"]] },
    { name: "Starfall Marsh", category: "location", subtitle: "Wetlands around a fallen stone", summary: "A marsh where compass needles drift and an ancient bell can sometimes be heard beneath the waterlogged earth.", body: "Locals avoid the deepest pools after sunset. The marsh contains pieces of worked stone far older than Greyhaven.", facts: [["Hazard", "Unstable ground"], ["Mystery", "Buried bell"]] },
    { name: "Old Quarry", category: "location", subtitle: "Abandoned slate quarry", summary: "A cut in the hills now used by smugglers and anyone wishing to avoid the eastern checkpoint.", body: "The quarry's lower tunnel connects to a roadwardens' maintenance passage beneath the Ashen Road.", facts: [["Status", "Abandoned"], ["Current use", "Smuggling route"]] },

    { name: "Lantern Company", category: "faction", small: true, subtitle: "Roadwardens, couriers, and rescue crews", summary: "A loose service order that maintains signals, shelters, and emergency routes between settlements.", body: "The Lantern Company has little formal power but enormous practical value wherever roads become dangerous.", facts: [["Base", "Greyhaven"], ["Role", "Road safety"]] },
    { name: "House Valmere", category: "faction", small: true, subtitle: "Merchant nobility of the eastern road", summary: "A wealthy house whose influence grows wherever trade follows the Ashen Road.", body: "House Valmere funds bridges, guards, and expeditions, rarely without expecting control in return.", facts: [["Head", "Lord Cassian Valmere"], ["Interest", "Eastern trade"]] },
    { name: "Greyhaven Wardens", category: "faction", subtitle: "City guard and frontier patrol", summary: "The professional force responsible for Greyhaven's walls, gates, and nearby patrol roads.", body: "The Wardens are stretched thin between normal civic duties and a threat most citizens cannot yet see.", facts: [["Commander", "Captain Orlan"], ["Base", "Greyhaven"]] },
    { name: "Cartographers' Guild", category: "faction", subtitle: "Surveyors and mapmakers", summary: "A respected guild whose missing expedition triggered the party's first investigation.", body: "The guild's maps shape trade and military planning, making altered survey records more dangerous than they first appear.", facts: [["Trade", "Surveying"], ["Current problem", "Missing expedition"]] },
    { name: "Ashen Choir", category: "faction", subtitle: "Secretive keepers of broken rites", summary: "A hidden order attempting to restore the old ward network according to its own interpretation of forgotten doctrine.", body: "The Ashen Choir believes the current age is unworthy of choosing how the ancient seals should be used.", facts: [["Goal", "Control the ward network"], ["Method", "Ritual and infiltration"]] },

    { name: "The Star Map", category: "item", small: true, subtitle: "Fragmented celestial chart", summary: "An ancient map that aligns roads, observatories, and ward sites rather than ordinary geography.", body: "When complete, the Star Map acts as both map and key to the Glass Vault.", facts: [["Fragments", "Three"], ["Use", "Opens the Glass Vault"]] },
    { name: "Lantern Key", category: "item", small: true, subtitle: "Brass key with five rotating rings", summary: "A maintenance key used on old signal housings and some locks beneath Greyhaven.", body: "The key predates the modern Lantern Company, suggesting the order inherited more than its name.", facts: [["Material", "Brass"], ["Use", "Ward maintenance"]] },
    { name: "Glass Compass", category: "item", subtitle: "Compass that points toward active wards", summary: "A delicate instrument whose needle ignores north and instead turns toward the strongest nearby ward.", body: "The compass becomes unreliable when several wards are active at once, making interpretation as important as direction.", facts: [["Maker", "Unknown"], ["Function", "Ward detection"]] },
    { name: "Ashen Seal", category: "item", subtitle: "Black stone disk carved with interlocking roads", summary: "A damaged control seal linked to the network beneath the Ashen Road.", body: "The seal appears to have been deliberately broken rather than worn down by age.", facts: [["State", "Damaged"], ["Material", "Black stone"]] },
    { name: "Bell Fragment", category: "item", subtitle: "Piece of dark resonant bronze", summary: "A shard from the buried bell beneath Starfall Marsh that vibrates near certain old structures.", body: "Even a tiny fragment produces a tone too low to hear when brought close to a damaged ward.", facts: [["Origin", "Starfall Marsh"], ["Property", "Resonance"]] },
    { name: "Moonsteel Knife", category: "item", subtitle: "Silver-grey utility blade", summary: "A roadwarden's tool designed for cutting ward-cord and marking stone without damaging inscriptions.", body: "Moonsteel is rare and impractical for weapons, but exceptionally useful around old ward materials.", facts: [["Material", "Moonsteel"], ["Use", "Ward maintenance"]] },

    { name: "The First Lantern", category: "lore", small: true, subtitle: "Origin story of the roadwardens", summary: "A foundational tale describing the first signal lit after the old eastern kingdom collapsed.", body: "Whether literal history or later myth, the story explains why roadwardens treat keeping a light burning as a civic duty rather than a religious ritual.", facts: [["Era", "After the Eastern Collapse"], ["Legacy", "Lantern Company"]] },
    { name: "The Ashen Kings", category: "lore", small: true, subtitle: "Rulers remembered mostly through ruins", summary: "A dynasty associated with the construction of the Ashen Road and its hidden ward network.", body: "Modern histories portray the Ashen Kings as conquerors, while older records suggest they spent their final years trying to contain something beneath the eastern hills.", facts: [["Legacy", "Ashen Road"], ["Seat", "Hollow Crown"]] },
    { name: "Starfall", category: "lore", subtitle: "A celestial event recorded in damaged archives", summary: "An ancient night when several bright objects crossed the sky and one struck the marsh east of Greyhaven.", body: "The event appears in weather records, songs, and engineering notes, but each source describes a different consequence.", facts: [["Region", "Starfall Marsh"], ["Linked object", "Buried bell"]] },
    { name: "The Hollow Crown", category: "lore", subtitle: "Title used by the last Ashen monarch", summary: "A ceremonial title that may refer to a place, office, or mechanism rather than a literal crown.", body: "The phrase appears repeatedly near descriptions of ward control and succession disputes.", facts: [["Linked site", "Hollow Crown Ruins"], ["Meaning", "Uncertain"]] },
    { name: "The Flood Below", category: "lore", subtitle: "Old Greyhaven warning", summary: "A civic phrase about tunnels, forgotten watercourses, and the danger of building over older foundations.", body: "Most citizens treat it as a proverb. Archivist Selene believes it refers to a deliberate emergency system beneath the city.", facts: [["Region", "Greyhaven"], ["Linked site", "Flooded Archive"]] },
    { name: "The Old Road", category: "lore", subtitle: "Before the Ashen Road had a name", summary: "Fragments of older maps imply the route existed long before the Ashen Kings rebuilt it.", body: "The oldest surviving markers do not match any known kingdom, suggesting the road network inherited an even older purpose.", facts: [["Age", "Unknown"], ["Question", "Who built the first route?"]] },
    { name: "The Night Bells", category: "lore", subtitle: "Frontier superstition with uncomfortable evidence", summary: "Stories claim that bells ring underground before a ward fails or a road disappears.", body: "The party's experience at Starfall Marsh makes the superstition much harder to dismiss.", facts: [["Common belief", "Warning omen"], ["Evidence", "Starfall Marsh"]] }
  ].filter((entry) => full || entry.small);

  const rules = [
    { name: "Demo Guide — Navigation", small: true, text: "Use Home as the dashboard, Group for party profiles, World for lore entries, and Search to test discovery across the generated campaign." },
    { name: "Demo Guide — Character Profiles", small: true, text: "Open a party member, edit facts and relations, then return to Group to verify that Tome presentation data remains separate from the active game system's Actor sheet." },
    { name: "Demo Guide — Quest States", small: true, text: "The Ashen Road demo includes active, completed, dormant, and failed quests so status groups, counters, dashboard summaries, and permissions can be tested quickly." },
    { name: "Demo Guide — Responsive Layout", text: "Resize the Tome window through wide, compact, narrow, and tiny layouts. The same generated content should remain readable at each size." },
    { name: "Demo Guide — GM Tools", text: "Use GM Notes, Next Session Dashboard, Quick Capture, Reveal Queue, Permissions, Export, and Health Check against disposable demo records before using them on campaign data." },
    { name: "Demo Guide — Cleanup Safety", text: "All generated demo documents and folders carry an Adventurer's Tome demo flag. Remove Demo Campaign deletes only flagged test data and restores the previous presentation settings." }
  ].filter((entry) => full || entry.small);

  return { sessions, quests, actors, world, rules };
}
async function createDemoJournal({ name, folder, text, flags = {}, img = null }) {
  const data = {
    name,
    folder: folder?.id ?? null,
    ownership: demoOwnership(),
    pages: demoPageData(name, demoParagraphs(text)),
    flags: demoFlagData(flags)
  };
  return CONFIG.JournalEntry.documentClass.create(data);
}

async function generateDemoCampaign(variant = "small") {
  if (!game.user.isGM) throw new Error("Only a GM can generate Adventurer's Tome demo data.");
  if (getDemoSummary().active) throw new Error("Demo data already exists. Remove it before generating another demo.");

  const actorType = getDemoActorType();
  if (!actorType) throw new Error("The active game system does not expose an Actor type that Adventurer's Tome can use for demo documents.");

  const definition = getDemoDefinition(variant);
  const backup = Object.fromEntries(DEMO_PRESENTATION_KEYS.map((key) => [key, globalThis.ATTestAI.settings.get(MODULE_ID, key)]));
  await globalThis.ATTestAI.settings.set(MODULE_ID, "demoState", JSON.stringify({ active: true, variant, campaign: "ashen-road", backup, startedAt: Date.now() }));

  try {
    const journalRoot = await createDemoFolder("Adventurer's Tome Demo — The Ashen Road", "JournalEntry");
    const sessionFolder = await createDemoFolder("Sessions", "JournalEntry", journalRoot);
    const questFolder = await createDemoFolder("Quests", "JournalEntry", journalRoot);
    const worldFolder = await createDemoFolder("World", "JournalEntry", journalRoot);
    const rulesFolder = await createDemoFolder("Rules", "JournalEntry", journalRoot);
    const worldFolders = {};
    for (const [category, name] of [["npc", "NPCs"], ["location", "Locations"], ["faction", "Factions"], ["item", "Items"], ["lore", "Lore"]]) {
      worldFolders[category] = await createDemoFolder(name, "JournalEntry", worldFolder);
    }
    const actorFolder = await createDemoFolder("Adventurer's Tome Demo — Characters", "Actor");

    const sessionMap = new Map();
    for (const session of definition.sessions) {
      const entry = await createDemoJournal({ name: session.name, folder: sessionFolder, text: session.text, flags: { type: "sessions" } });
      sessionMap.set(session.key, entry);
    }

    for (const quest of definition.quests) {
      await createDemoJournal({
        name: quest.name,
        folder: questFolder,
        text: quest.text,
        flags: { type: "quests", status: quest.status, featured: Boolean(quest.featured) }
      });
    }

    const worldImageFor = (entry) => entry.image || (entry.category === "location" ? DEMO_ASSETS.location : entry.category === "item" ? DEMO_ASSETS.item : entry.category === "faction" ? DEMO_ASSETS.faction : entry.category === "npc" ? DEMO_ASSETS.noble : DEMO_ASSETS.lore);
    for (const item of definition.world) {
      const heroImage = worldImageFor(item);
      await createDemoJournal({
        name: item.name,
        folder: worldFolders[item.category] || worldFolders.lore,
        text: item.body || item.summary,
        img: heroImage,
        flags: {
          type: "world",
          [FLAGS.WORLD_PROFILE]: {
            category: item.category,
            subtitle: item.subtitle || "",
            summary: item.summary || "",
            body: item.body || "",
            heroImage,
            facts: (item.facts || []).map(([label, value]) => ({ label, value }))
          }
        }
      });
    }

    for (const rule of definition.rules) {
      await createDemoJournal({ name: rule.name, folder: rulesFolder, text: rule.text, flags: { type: "rules" } });
    }

    const actorData = definition.actors.map((entry, index) => ({
      name: entry.name,
      type: actorType,
      folder: actorFolder.id,
      img: DEMO_ASSETS[entry.role] || DEMO_ASSETS.noble,
      ownership: demoOwnership(),
      flags: demoFlagData({
        [FLAGS.GROUP_MEMBER]: Boolean(entry.group),
        [FLAGS.GROUP_ORDER]: entry.group ? (index + 1) * 10 : 9999
      })
    }));

    const createdActors = await CONFIG.Actor.documentClass.createDocuments(actorData);
    const actorMap = new Map();
    for (let index = 0; index < definition.actors.length; index += 1) actorMap.set(definition.actors[index].key, createdActors[index]);

    for (const entry of definition.actors) {
      const actor = actorMap.get(entry.key);
      if (!actor) continue;
      const relations = (entry.relations || [])
        .map(([targetKey, label, note]) => ({ target: actorMap.get(targetKey), label, note }))
        .filter((relation) => relation.target)
        .map((relation) => ({ actorId: relation.target.id, label: relation.label, note: relation.note }));
      const firstSession = sessionMap.get(entry.first);
      await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.PROFILE, {
        title: entry.title || "",
        subtitle: entry.subtitle || "",
        summary: entry.summary || "",
        biography: entry.bio || "",
        heroImage: DEMO_ASSETS[entry.role] || DEMO_ASSETS.noble,
        motto: entry.motto || "",
        firstSessionId: firstSession?.id || "",
        facts: (entry.facts || []).map(([label, value]) => ({ label, value })),
        relations
      });
    }

    const presentation = variant === "full" ? {
      campaignTitle: "The Ashen Road — Full Demo",
      campaignSubtitle: "A large original Adventurer's Tome stress-test campaign",
      background: DEFAULT_BACKGROUND,
      currentLocation: "Cinder Bridge",
      sessionLabel: "Session",
      welcomeTitle: "The Ashen Road remembers…",
      welcomeText: "Explore an original stress-test campaign of adventurers, quests, locations, factions, lore, and linked relationships."
    } : {
      campaignTitle: "The Ashen Road — Demo",
      campaignSubtitle: "A compact original Adventurer's Tome test campaign",
      background: DEFAULT_BACKGROUND,
      currentLocation: "Greyhaven",
      sessionLabel: "Session",
      welcomeTitle: "The lanterns are going dark…",
      welcomeText: "Use this compact demo to test the dashboard, party profiles, quests, sessions, World entries, cross-links, and responsive layouts."
    };
    for (const [key, value] of Object.entries(presentation)) await globalThis.ATTestAI.settings.set(MODULE_ID, key, value);

    await globalThis.ATTestAI.settings.set(MODULE_ID, "demoState", JSON.stringify({ active: true, variant, campaign: "ashen-road", backup, createdAt: Date.now() }));
    return getDemoSummary();
  } catch (error) {
    console.error("Adventurer's Tome | Demo generation failed", error);
    await removeDemoCampaign({ restoreSettings: true, skipConfirmation: true });
    throw error;
  }
}

function folderDepth(folder) {
  let depth = 0;
  let current = folder?.folder;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    depth += 1;
    current = current.folder;
  }
  return depth;
}

async function removeDemoCampaign({ restoreSettings = true, skipConfirmation = false } = {}) {
  if (!game.user.isGM) throw new Error("Only a GM can remove Adventurer's Tome demo data.");
  const state = getDemoState();

  const journalIds = game.journal.contents.filter(isDemoDocument).map((entry) => entry.id);
  const actorIds = game.actors.contents.filter(isDemoDocument).map((actor) => actor.id);

  if (journalIds.length) await CONFIG.JournalEntry.documentClass.deleteDocuments(journalIds);
  if (actorIds.length) await CONFIG.Actor.documentClass.deleteDocuments(actorIds);

  const demoFolders = game.folders.filter(isDemoDocument).sort((a, b) => folderDepth(b) - folderDepth(a));
  for (const folder of demoFolders) {
    try {
      await folder.delete();
    } catch (error) {
      console.warn(`Adventurer's Tome | Demo folder could not be removed: ${folder.name}`, error);
    }
  }

  if (restoreSettings && state?.backup && typeof state.backup === "object") {
    for (const key of DEMO_PRESENTATION_KEYS) {
      if (Object.hasOwn(state.backup, key)) await globalThis.ATTestAI.settings.set(MODULE_ID, key, state.backup[key]);
    }
  }
  await globalThis.ATTestAI.settings.set(MODULE_ID, "demoState", "");
  return getDemoSummary();
}

async function confirmDemoAction({ title, content }) {
  const DialogV2 = foundry.applications.api.DialogV2;
  if (DialogV2?.confirm) {
    return Boolean(await DialogV2.confirm({ window: { title }, content, rejectClose: false, modal: true }));
  }
  return globalThis.confirm ? globalThis.confirm(stripMarkup(content)) : true;
}


const IMPORT_SCHEMA = "adventurers-tome.import";
const IMPORT_SCHEMA_VERSION = 2;
const IMPORT_MODES = Object.freeze({
  auto: "Auto detect",
  session: "Session Log",
  quest: "Quest Log",
  package: "Tome Package"
});

const IMPORT_WORLD_CATEGORY_ALIASES = Object.freeze({
  npc: "npc", npcs: "npc", person: "npc", people: "npc", character: "npc", characters: "npc",
  contact: "contact", contacts: "contact", relation: "contact", relations: "contact", relationship: "contact", relationships: "contact",
  location: "location", locations: "location", place: "location", places: "location", plats: "location", platser: "location",
  faction: "faction", factions: "faction", group: "faction", groups: "faction", fraktion: "faction", fraktioner: "faction",
  item: "item", items: "item", object: "item", objects: "item", föremål: "item", foremal: "item",
  lore: "lore", fact: "lore", facts: "lore", fakta: "lore"
});

const IMPORT_WORLD_SECTIONS = Object.freeze([
  { category: "npc", labels: ["NPC", "NPCs", "People", "Persons", "Personer", "NPCer", "NPC:er"] },
  { category: "contact", labels: ["Contacts", "Contact", "Relationships", "Relationship", "Relations", "Relation", "Kontakter", "Kontakt"] },
  { category: "location", labels: ["Locations", "Location", "Places", "Place", "Platser", "Plats"] },
  { category: "faction", labels: ["Factions", "Faction", "Groups", "Organizations", "Organisations", "Fraktioner", "Fraktion"] },
  { category: "item", labels: ["Items", "Item", "Objects", "Artifacts", "Artefacts", "Föremål", "Foremal"] },
  { category: "lore", labels: ["Lore", "Facts", "Fact", "Fakta"] }
]);

function normalizeImportName(value = "") {
  return stripMarkup(String(value || ""))
    .normalize("NFKC")
    .toLocaleLowerCase(game.i18n.lang || undefined)
    .replace(/[’'"`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function importMarkdownFormat() {
  return CONST.JOURNAL_ENTRY_PAGE_FORMATS?.MARKDOWN ?? 2;
}

function cleanMarkdownHeading(value = "") {
  return String(value || "")
    .replace(/^\s*#+\s*/, "")
    .replace(/\s*#+\s*$/, "")
    .replace(/^\*\*(.*?)\*\*$/, "$1")
    .replace(/^__(.*?)__$/, "$1")
    .trim();
}

function firstMarkdownHeading(text = "") {
  for (const line of String(text).replace(/\r\n?/g, "\n").split("\n")) {
    const match = line.match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if (match) return cleanMarkdownHeading(match[1]);
  }
  return "";
}

function basenameWithoutExtension(name = "") {
  return String(name || "")
    .split(/[\\/]/)
    .pop()
    .replace(/\.(?:atome\.)?json$/i, "")
    .replace(/\.(?:md|markdown|txt)$/i, "")
    .trim();
}

function importSummary(text = "", max = 180) {
  const cleaned = String(text || "")
    .replace(/^\s*#{1,6}\s+.*$/gm, " ")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*(?:Status|Statusen|Featured|Senast uppdaterad|Latest session)\s*:\s*.*$/gim, " ");
  return truncate(cleaned, max);
}

function extractMarkdownSection(text = "", labels = []) {
  const source = String(text || "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const wanted = labels.map((label) => normalizeImportName(label));
  // Imported Word reports use HTML headings; keep their original content and
  // use the actual Summary section rather than the publisher/date preamble.
  if (/<h[1-6]\b/iu.test(source)) {
    const headings = [...source.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/giu)];
    const selected = headings.findIndex(hit => wanted.includes(normalizeImportName(stripMarkup(hit[2]))));
    if (selected >= 0) {
      const heading = headings[selected], end = headings.slice(selected+1).find(hit => Number(hit[1]) <= Number(heading[1]))?.index ?? source.length;
      return source.slice(heading.index+heading[0].length,end).trim();
    }
  }
  let start = -1;
  let headingLevel = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const label = normalizeImportName(cleanMarkdownHeading(match[2]));
    if (wanted.some((needle) => label === needle || label.includes(needle))) {
      start = i + 1;
      headingLevel = match[1].length;
      break;
    }
  }
  if (start < 0) return "";
  const collected = [];
  for (let i = start; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match && match[1].length <= headingLevel) break;
    collected.push(lines[i]);
  }
  return collected.join("\n").trim();
}

function extractSessionNumber(value = "") {
  const match = String(value || "").match(/\b(?:session|spel(?:kv[aä]ll)?|sessionen)\s*0*(\d{1,4})\b/i);
  return match ? Number(match[1]) : null;
}

function questStatusFromLabel(value = "") {
  const key = normalizeImportName(value);
  if (!key) return "";
  if (/(^|\s)(active|aktiva|aktiv|ongoing|current|pågående|open|öppna|oppna)(\s|$)/i.test(key)) return "active";
  if (/(^|\s)(completed|complete|done|finished|avslutad|avslutade|klar|klara|färdig|färdiga|fardig|fardiga)(\s|$)/i.test(key)) return "completed";
  if (/(^|\s)(failed|failure|misslyckad|misslyckade)(\s|$)/i.test(key)) return "failed";
  if (/(^|\s)(dormant|inactive|paused|pause|on hold|vilande|pausad|pausade|väntande|vantande)(\s|$)/i.test(key)) return "dormant";
  return "";
}

function displayQuestStatus(status = "") {
  const labels = { active: "Active", completed: "Completed", failed: "Failed", dormant: "Dormant" };
  return labels[status] || status || "Active";
}

function stripInlineMarkdown(value = "") {
  return String(value || "")
    .replace(/^\s*(?:\*\*|__)/, "")
    .replace(/(?:\*\*|__)\s*$/, "")
    .replace(/^\s*[`*_]+|[`*_]+\s*$/g, "")
    .trim();
}

function parseReferenceList(section = "") {
  const refs = [];
  for (const rawLine of String(section || "").replace(/\r\n?/g, "\n").split("\n")) {
    const bullet = rawLine.match(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/);
    if (!bullet) continue;
    const value = stripInlineMarkdown(bullet[1])
      .replace(/^[@#]/, "")
      .replace(/\s*(?:\||—|–)\s*.*$/, "")
      .trim();
    if (value) refs.push(value);
  }
  return [...new Set(refs)];
}

function emptyImportLinkRefs() {
  return { sessions: [], quests: [], world: [], actors: [] };
}

function normalizeWorldCategory(value = "") {
  return IMPORT_WORLD_CATEGORY_ALIASES[normalizeImportName(value)] || "lore";
}

function normalizeImportLinkRef(value, type = "world", defaultCategory = "") {
  if (value == null || value === "") return null;
  if (type === "sessions" && Number.isFinite(Number(value))) return { number: Number(value), name: `Session ${Number(value)}` };
  if (typeof value === "string" || typeof value === "number") {
    const name = String(value).trim();
    if (!name) return null;
    return type === "world" ? { name, category: defaultCategory || "" } : { name };
  }
  if (typeof value !== "object") return null;
  const name = String(value.name || value.title || value.label || value.ref || "").trim();
  const number = type === "sessions" ? Number(value.number ?? value.sessionNumber) : NaN;
  if (!name && !Number.isFinite(number)) return null;
  const ref = { name: name || `Session ${number}` };
  if (Number.isFinite(number)) ref.number = number;
  if (type === "world") ref.category = normalizeWorldCategory(value.category || value.type || defaultCategory || "lore");
  if (value.id) ref.id = String(value.id);
  return ref;
}

function mergeImportLinkRefs(...sources) {
  const merged = emptyImportLinkRefs();
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of Object.keys(merged)) {
      const values = Array.isArray(source[key]) ? source[key] : [];
      for (const raw of values) {
        const ref = normalizeImportLinkRef(raw, key);
        if (!ref) continue;
        const identity = `${normalizeImportName(ref.name)}:${ref.number ?? ""}:${ref.category ?? ""}:${ref.id ?? ""}`;
        if (!merged[key].some((candidate) => `${normalizeImportName(candidate.name)}:${candidate.number ?? ""}:${candidate.category ?? ""}:${candidate.id ?? ""}` === identity)) merged[key].push(ref);
      }
    }
  }
  return merged;
}

function structuredImportLinks(text = "") {
  const refs = emptyImportLinkRefs();
  const questSection = extractMarkdownSection(text, ["Quest Updates", "Quest Update", "Quests", "Quest Log", "Questlogg", "Uppdrag", "Uppdragsuppdateringar"]);
  refs.quests = parseReferenceList(questSection).map((name) => ({ name }));
  const actorSection = extractMarkdownSection(text, ["Characters", "Character", "Party", "Player Characters", "Spelarkaraktärer", "Karaktärer"]);
  refs.actors = parseReferenceList(actorSection).map((name) => ({ name }));
  for (const section of IMPORT_WORLD_SECTIONS) {
    const content = extractMarkdownSection(text, section.labels);
    for (const name of parseReferenceList(content)) refs.world.push({ name, category: section.category });
  }
  return mergeImportLinkRefs(refs);
}

function packageLinkRefs(item = {}) {
  const raw = item.links && typeof item.links === "object" ? item.links : {};
  const relations = item.relations && typeof item.relations === "object" && !Array.isArray(item.relations) ? item.relations : {};
  const refs = emptyImportLinkRefs();
  const gather = (source, key) => {
    const value = source?.[key];
    if (Array.isArray(value)) return value;
    return value != null && value !== "" ? [value] : [];
  };

  for (const value of [...gather(raw, "sessions"), ...gather(raw, "session"), ...gather(relations, "sessions"), ...gather(relations, "session")]) {
    const ref = normalizeImportLinkRef(value, "sessions");
    if (ref) refs.sessions.push(ref);
  }
  for (const value of [...gather(raw, "quests"), ...gather(raw, "quest"), ...gather(relations, "quests"), ...gather(relations, "quest")]) {
    const ref = normalizeImportLinkRef(value, "quests");
    if (ref) refs.quests.push(ref);
  }
  for (const value of [...gather(raw, "actors"), ...gather(raw, "characters"), ...gather(raw, "party"), ...gather(relations, "actors"), ...gather(relations, "characters"), ...gather(relations, "party")]) {
    const ref = normalizeImportLinkRef(value, "actors");
    if (ref) refs.actors.push(ref);
  }

  const worldSources = [raw, relations];
  for (const source of worldSources) {
    for (const value of gather(source, "world")) {
      const ref = normalizeImportLinkRef(value, "world", typeof value === "object" ? (value.category || value.type || "") : "");
      if (ref) refs.world.push(ref);
    }
    for (const [alias, category] of [["npcs", "npc"], ["locations", "location"], ["factions", "faction"], ["items", "item"], ["lore", "lore"]]) {
      for (const value of gather(source, alias)) {
        const ref = normalizeImportLinkRef(value, "world", category);
        if (ref) refs.world.push(ref);
      }
    }
  }
  return mergeImportLinkRefs(refs);
}

function parseSessionImport(text, sourceName = "") {
  const source = String(text || "").trim();
  if (!source) return [];
  const firstHeading = firstMarkdownHeading(source);
  const genericFirstHeading = /^(?:summary|sammanfattning|important events|viktiga händelser|highlights|notes|anteckningar)$/i.test(normalizeImportName(firstHeading));
  let name = (!genericFirstHeading && firstHeading) || basenameWithoutExtension(sourceName) || "Imported Session";
  const fileSessionNumber = extractSessionNumber(sourceName);
  const titleSessionNumber = extractSessionNumber(name);
  if (!titleSessionNumber && fileSessionNumber && !/^session\b/i.test(name)) name = `Session ${fileSessionNumber} — ${name}`;
  const summarySection = extractMarkdownSection(source, ["Summary", "Sammanfattning", "Session summary", "Sessionssammanfattning"]);
  return [{
    kind: "session",
    name,
    status: "",
    featured: false,
    content: source,
    summary: importSummary(summarySection || source),
    format: "markdown",
    linkRefs: structuredImportLinks(source)
  }];
}

function parseQuestBullet(line, status) {
  const match = String(line || "").match(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/);
  if (!match) return null;
  const body = match[1].trim();
  const split = body.match(/^(.+?)\s*(?:\||—|–|:\s+)\s*(.+)$/);
  const name = stripInlineMarkdown(split ? split[1] : body);
  const summary = stripInlineMarkdown(split ? split[2] : "");
  if (!name) return null;
  return {
    kind: "quest",
    name,
    status: status || "active",
    featured: null,
    content: summary || name,
    summary: truncate(summary || name),
    format: "markdown",
    linkRefs: emptyImportLinkRefs()
  };
}

function parseQuestLogImport(text, sourceName = "") {
  const source = String(text || "").replace(/\r\n?/g, "\n").trim();
  if (!source) return [];
  const lines = source.split("\n");
  const quests = [];
  let currentStatus = "active";
  let current = null;

  const flush = () => {
    if (!current) return;
    const body = current.lines.join("\n").trim();
    const statusLine = current.lines.find((line) => /^\s*(?:\*\*|__)?(?:status|statusen)(?:\*\*|__)?\s*:/i.test(line));
    const statusOverride = statusLine ? questStatusFromLabel(statusLine.split(":").slice(1).join(":")) : "";
    const featuredLine = current.lines.find((line) => /^\s*(?:\*\*|__)?featured(?:\*\*|__)?\s*:/i.test(line));
    const featured = featuredLine ? /\b(?:true|yes|ja|1)\b/i.test(featuredLine.split(":").slice(1).join(":")) : null;
    const cleanedBody = body
      .replace(/^\s*(?:\*\*|__)?(?:status|statusen|featured)(?:\*\*|__)?\s*:\s*.*$/gim, "")
      .trim();
    quests.push({
      kind: "quest",
      name: current.name,
      status: statusOverride || current.status || "active",
      featured,
      content: cleanedBody || current.name,
      summary: importSummary(cleanedBody || current.name),
      format: "markdown",
      linkRefs: structuredImportLinks(cleanedBody)
    });
    current = null;
  };

  for (const line of lines) {
    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      const title = cleanMarkdownHeading(heading[2]);
      const status = questStatusFromLabel(title);
      const generic = /^(?:quest\s*log|questlogg(?:en)?|quester|quests|uppdrag|uppdragslogg(?:en)?)$/i.test(normalizeImportName(title));
      if (status) {
        flush();
        currentStatus = status;
        continue;
      }
      if (level === 1 && generic) continue;
      const nestedMeta = current && /^(?:summary|sammanfattning|objectives?|goals?|mål|delmål|updates?|progress|developments?|utveckling|uppdateringar|npcs?|people|persons?|personer|locations?|places?|platser?|factions?|groups?|organizations?|organisations?|fraktioner?|items?|objects?|artifacts?|artefacts?|föremål|foremal|lore|facts?|fakta|characters?|party|spelarkaraktärer|karaktärer)$/i.test(normalizeImportName(title));
      if (nestedMeta) {
        current.lines.push(line);
        continue;
      }
      if (level >= 2 || (level === 1 && !generic)) {
        flush();
        current = { name: title, status: currentStatus, lines: [] };
        continue;
      }
    }

    if (current) {
      current.lines.push(line);
      continue;
    }

    const bullet = parseQuestBullet(line, currentStatus);
    if (bullet) quests.push(bullet);
  }
  flush();

  if (!quests.length) {
    for (const line of lines) {
      const bullet = parseQuestBullet(line, "active");
      if (bullet) quests.push(bullet);
    }
  }

  const byName = new Map();
  for (const quest of quests) byName.set(normalizeImportName(quest.name), quest);
  return [...byName.values()].filter((quest) => quest.name);
}

function sessionPackageName(item = {}) {
  if (item.name) return String(item.name).trim();
  const number = Number(item.number ?? item.sessionNumber);
  const title = String(item.title || "").trim();
  if (Number.isFinite(number)) return title ? `Session ${number} — ${title}` : `Session ${number}`;
  return title || "Imported Session";
}

function packageMarkdownForSession(item = {}) {
  if (item.content || item.markdown || item.text) return String(item.content || item.markdown || item.text).trim();
  const name = sessionPackageName(item);
  const parts = [`# ${name}`];
  if (item.summary) parts.push("", "## Summary", "", String(item.summary).trim());
  if (Array.isArray(item.highlights) && item.highlights.length) parts.push("", "## Highlights", "", ...item.highlights.map((value) => `- ${value}`));
  return parts.join("\n").trim();
}

function packageMarkdownForQuest(item = {}) {
  if (item.content || item.markdown || item.text || item.body) return String(item.content || item.markdown || item.text || item.body).trim();
  const parts = [];
  if (item.summary) parts.push(String(item.summary).trim());
  if (Array.isArray(item.objectives) && item.objectives.length) parts.push("", "## Objectives", "", ...item.objectives.map((value) => `- ${value}`));
  if (Array.isArray(item.updates) && item.updates.length) parts.push("", "## Updates", "", ...item.updates.map((value) => `- ${value}`));
  if (Array.isArray(item.notes) && item.notes.length) parts.push("", ...item.notes.map((value) => `- ${value}`));
  return parts.join("\n").trim() || String(item.name || "Imported Quest");
}

function normalizeImportFacts(value) {
  if (!Array.isArray(value)) return [];
  return value.map((fact) => {
    if (Array.isArray(fact)) return { label: String(fact[0] || "").trim(), value: String(fact[1] || "").trim() };
    return { label: String(fact?.label || fact?.name || "").trim(), value: String(fact?.value || fact?.text || "").trim() };
  }).filter((fact) => fact.label || fact.value);
}

function packageWorldEntry(item = {}, category = "lore") {
  if (typeof item === "string") item = { name: item };
  if (!item || typeof item !== "object") return null;
  const name = String(item.name || item.title || "").trim();
  if (!name) return null;
  const normalizedCategory = normalizeWorldCategory(item.category || item.type || category);
  const summary = String(item.summary || item.description || "").trim();
  const body = String(item.body || item.content || item.markdown || item.text || summary || name).trim();
  return {
    kind: "world",
    name,
    category: normalizedCategory,
    subtitle: String(item.subtitle || item.role || "").trim(),
    heroImage: String(item.heroImage || item.image || item.img || "").trim(),
    facts: normalizeImportFacts(item.facts),
    content: body,
    body,
    summary: summary || importSummary(body),
    format: "markdown",
    linkRefs: mergeImportLinkRefs(packageLinkRefs(item), structuredImportLinks(body))
  };
}

function collectPackageWorld(data = {}) {
  const entries = [];
  const add = (value, category) => {
    const list = Array.isArray(value) ? value : value != null ? [value] : [];
    for (const item of list) {
      const entry = packageWorldEntry(item, category);
      if (entry) entries.push(entry);
    }
  };

  if (Array.isArray(data.world)) add(data.world, "lore");
  else if (data.world && typeof data.world === "object") {
    for (const [key, value] of Object.entries(data.world)) add(value, normalizeWorldCategory(key));
  }
  for (const key of ["npcs", "locations", "factions", "items", "lore"]) if (data[key] != null) add(data[key], normalizeWorldCategory(key));

  const byIdentity = new Map();
  for (const entry of entries) byIdentity.set(`${entry.category}:${normalizeImportName(entry.name)}`, entry);
  return [...byIdentity.values()];
}

function parseTomePackageImport(text) {
  let data;
  try {
    data = JSON.parse(String(text || ""));
  } catch (error) {
    throw new Error(`Invalid JSON package: ${error.message}`);
  }

  if (Array.isArray(data)) data = { quests: data };
  if (!data || typeof data !== "object") throw new Error("Tome Package must be a JSON object.");

  const schema = String(data.schema || data.type || "").trim();
  if (schema && schema !== IMPORT_SCHEMA && schema !== "adventurers-tome") console.warn(`Adventurer's Tome | Importing package with unrecognized schema: ${schema}`);

  const entries = [];
  const sessions = [data.session, ...(Array.isArray(data.sessions) ? data.sessions : [])].filter(Boolean);
  for (const item of sessions) {
    const content = packageMarkdownForSession(item);
    entries.push({
      kind: "session",
      name: sessionPackageName(item),
      status: "",
      featured: false,
      content,
      summary: String(item.summary || "").trim() || importSummary(content),
      format: "markdown",
      linkRefs: mergeImportLinkRefs(packageLinkRefs(item), structuredImportLinks(content))
    });
  }

  const quests = Array.isArray(data.quests) ? data.quests : [];
  for (const item of quests) {
    if (!item || !String(item.name || "").trim()) continue;
    const status = questStatusFromLabel(item.status || "") || String(item.status || "active").toLowerCase();
    const content = packageMarkdownForQuest(item);
    entries.push({
      kind: "quest",
      name: String(item.name).trim(),
      status,
      featured: typeof item.featured === "boolean" ? item.featured : null,
      content,
      summary: String(item.summary || "").trim() || importSummary(content),
      format: "markdown",
      linkRefs: mergeImportLinkRefs(packageLinkRefs(item), structuredImportLinks(content))
    });
  }

  entries.push(...collectPackageWorld(data));
  if (!entries.length) throw new Error("The Tome Package contains no sessions, quests, or World entries.");
  return { entries, packageVersion: Number(data.version || 1) || 1 };
}

function detectImportMode(text = "", sourceName = "") {
  const trimmed = String(text || "").trim();
  if (/\.(?:atome\.)?json$/i.test(sourceName) || /^[\[{]/.test(trimmed)) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && (Array.isArray(parsed) || parsed.session || parsed.sessions || parsed.quests || parsed.world || parsed.npcs || parsed.locations || parsed.schema)) return "package";
    } catch (_error) {
      // Continue with text detection below.
    }
  }
  if (/quest|uppdrag/i.test(sourceName)) return "quest";
  if (/session|spelkv[aä]ll/i.test(sourceName)) return "session";
  if (/^\s*#{1,4}\s+(?:active|aktiva|completed|avslutade|failed|misslyckade|dormant|vilande)\b/im.test(trimmed)) return "quest";
  if (/^\s*#\s+(?:quest\s*log|questlogg|uppdragslogg)\b/im.test(trimmed)) return "quest";
  return "session";
}

function importSectionForKind(kind) {
  if (kind === "quest") return "quests";
  if (kind === "world") return "world";
  return "sessions";
}

function findExistingImportMatch(entry) {
  const section = importSectionForKind(entry.kind);
  const docs = sectionEntries(section);
  const target = normalizeImportName(entry.name);
  let existing = docs.find((doc) => normalizeImportName(doc.name) === target) || null;
  let reason = existing ? "Exact name match" : "";

  if (!existing && entry.kind === "session") {
    const number = extractSessionNumber(entry.name);
    if (number != null) {
      existing = docs.find((doc) => extractSessionNumber(doc.name) === number) || null;
      if (existing) reason = `Session ${number} match`;
    }
  }

  if (existing && entry.kind === "world" && entry.category) {
    const existingCategory = inferWorldCategory(existing);
    if (existingCategory !== entry.category) reason = `Name match (${WORLD_CATEGORIES[existingCategory]?.label || existingCategory})`;
  }

  return existing ? { id: existing.id, name: existing.name, reason } : null;
}

function importEntryIdentity(entry) {
  if (entry.kind === "session") {
    const number = extractSessionNumber(entry.name);
    if (number != null) return `session:#${number}`;
  }
  return `${entry.kind}:${entry.kind === "world" ? `${entry.category || "lore"}:` : ""}${normalizeImportName(entry.name)}`;
}

function addDiscoveredWorldEntries(entries = []) {
  const importedWorld = new Map(entries.filter((entry) => entry.kind === "world").map((entry) => [`${entry.category || "lore"}:${normalizeImportName(entry.name)}`, entry]));
  const existingWorld = sectionEntries("world").map(worldEntryView);
  const additions = [];

  for (const source of entries) {
    for (const ref of source.linkRefs?.world || []) {
      const name = String(ref.name || "").trim();
      if (!name) continue;
      const category = normalizeWorldCategory(ref.category || "lore");
      const normalizedName = normalizeImportName(name);
      const key = `${category}:${normalizedName}`;
      if (importedWorld.has(key) || [...importedWorld.values()].some((candidate) => normalizeImportName(candidate.name) === normalizedName)) continue;
      const existing = existingWorld.find((candidate) => normalizeImportName(candidate.name) === normalizedName);
      if (existing) continue;
      const discovered = {
        kind: "world",
        name,
        category,
        subtitle: "",
        heroImage: "",
        facts: [],
        content: `# ${name}\n\nDiscovered during ${source.name}.`,
        body: `Discovered during ${source.name}.`,
        summary: `Discovered during ${source.name}.`,
        format: "markdown",
        discovered: true,
        discoveredFrom: source.name,
        linkRefs: emptyImportLinkRefs()
      };
      additions.push(discovered);
      importedWorld.set(key, discovered);
    }
  }
  return [...entries, ...additions];
}

function findImportedTarget(ref, targetKind, prepared = []) {
  if (!ref) return null;
  if (targetKind === "session" && Number.isFinite(Number(ref.number))) {
    return prepared.find((entry) => entry.kind === "session" && extractSessionNumber(entry.name) === Number(ref.number)) || null;
  }
  const name = normalizeImportName(ref.name);
  if (!name) return null;
  if (targetKind === "world") {
    const category = ref.category ? normalizeWorldCategory(ref.category) : "";
    return prepared.find((entry) => entry.kind === "world" && normalizeImportName(entry.name) === name && (!category || entry.category === category))
      || prepared.find((entry) => entry.kind === "world" && normalizeImportName(entry.name) === name)
      || null;
  }
  return prepared.find((entry) => entry.kind === targetKind && normalizeImportName(entry.name) === name) || null;
}

function resolveExistingLinkTarget(ref, targetKind) {
  if (ref?.id) {
    if (targetKind === "actor") return game.actors.get(ref.id) || null;
    return game.journal.get(ref.id) || null;
  }
  if (targetKind === "actor") {
    const name = normalizeImportName(ref?.name);
    return game.actors.contents.find((actor) => normalizeImportName(actor.name) === name) || null;
  }
  const section = targetKind === "session" ? "sessions" : targetKind === "quest" ? "quests" : "world";
  const docs = sectionEntries(section);
  if (targetKind === "session" && Number.isFinite(Number(ref?.number))) return docs.find((doc) => extractSessionNumber(doc.name) === Number(ref.number)) || null;
  const name = normalizeImportName(ref?.name);
  return docs.find((doc) => normalizeImportName(doc.name) === name) || null;
}

function buildImportLinkIntents(prepared = []) {
  const links = [];
  const seen = new Set();
  const keyMap = { sessions: "session", quests: "quest", world: "world", actors: "actor" };
  let linkIndex = 0;

  for (const source of prepared) {
    const refs = source.linkRefs || emptyImportLinkRefs();
    for (const [refKey, targetKind] of Object.entries(keyMap)) {
      for (const ref of refs[refKey] || []) {
        const imported = targetKind === "actor" ? null : findImportedTarget(ref, targetKind, prepared);
        const existing = imported ? null : resolveExistingLinkTarget(ref, targetKind);
        const targetName = imported?.name || existing?.name || ref.name || (ref.number ? `Session ${ref.number}` : "Unknown");
        const identity = `${source.key}:${targetKind}:${normalizeImportName(targetName)}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        linkIndex += 1;
        links.push({
          key: `link-${linkIndex}`,
          sourceKey: source.key,
          sourceName: source.name,
          sourceKind: source.kind,
          targetKind,
          targetName,
          targetEntryKey: imported?.key || "",
          targetExistingId: existing?.id || "",
          targetExistingType: existing?.documentName || "",
          targetState: imported ? "Imported item" : existing ? "Existing Tome entry" : "Unresolved",
          resolved: Boolean(imported || existing),
          defaultApply: Boolean(imported || existing),
          defaultSkip: !imported && !existing
        });
      }
    }
  }
  return links;
}

function buildImportPreview({ text, mode = "auto", sourceName = "" } = {}) {
  const source = String(text || "").trim();
  if (!source) throw new Error("Paste text or choose a file before previewing the import.");
  if (source.length > MAX_IMPORT_CHARS) throw new Error(`Import text is too large (${source.length.toLocaleString()} characters). Adventurer\'s Tome limits a single import to ${MAX_IMPORT_CHARS.toLocaleString()} characters.`);
  const requestedMode = IMPORT_MODES[mode] ? mode : "auto";
  const detectedMode = requestedMode === "auto" ? detectImportMode(source, sourceName) : requestedMode;
  let entries;
  let packageVersion = null;
  if (detectedMode === "package") {
    const parsed = parseTomePackageImport(source);
    entries = parsed.entries;
    packageVersion = parsed.packageVersion;
  } else if (detectedMode === "quest") entries = parseQuestLogImport(source, sourceName);
  else entries = parseSessionImport(source, sourceName);
  if (!entries.length) throw new Error("No importable session, quest, or World entries were found.");

  entries = addDiscoveredWorldEntries(entries);
  const prepared = entries.map((entry, index) => {
    const existing = findExistingImportMatch(entry);
    const categoryMeta = entry.kind === "world" ? (WORLD_CATEGORIES[entry.category] || WORLD_CATEGORIES.lore) : null;
    return {
      ...entry,
      key: `entry-${index + 1}`,
      kindLabel: entry.kind === "quest" ? "Quest" : entry.kind === "world" ? "World" : "Session",
      subtypeLabel: categoryMeta?.label || "",
      previewIcon: entry.kind === "quest" ? "fa-diamond" : entry.kind === "world" ? categoryMeta.icon : "fa-book-open",
      statusLabel: entry.kind === "quest" ? displayQuestStatus(entry.status) : "",
      existingId: existing?.id || "",
      existingName: existing?.name || "",
      matchReason: existing?.reason || "",
      canUpdate: Boolean(existing),
      defaultAction: existing ? "update" : "create",
      defaultCreate: !existing,
      defaultUpdate: Boolean(existing)
    };
  });

  const links = buildImportLinkIntents(prepared);
  return {
    schemaVersion: IMPORT_SCHEMA_VERSION,
    packageVersion,
    requestedMode,
    mode: detectedMode,
    modeLabel: IMPORT_MODES[detectedMode] || detectedMode,
    sourceName: String(sourceName || "Pasted text").trim() || "Pasted text",
    createdAt: Date.now(),
    entries: prepared,
    links,
    sessions: prepared.filter((entry) => entry.kind === "session").length,
    quests: prepared.filter((entry) => entry.kind === "quest").length,
    worlds: prepared.filter((entry) => entry.kind === "world").length,
    discoveredWorlds: prepared.filter((entry) => entry.kind === "world" && entry.discovered).length,
    existing: prepared.filter((entry) => entry.existingId).length,
    resolvedLinks: links.filter((link) => link.resolved).length,
    unresolvedLinks: links.filter((link) => !link.resolved).length
  };
}

function getImportHistory() {
  const parsed = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, PRIVATE_IMPORT_HISTORY_SETTING), []);
  return Array.isArray(parsed) ? parsed : [];
}

function getLastImportUndo() {
  const parsed = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, PRIVATE_IMPORT_UNDO_SETTING), {});
  return parsed && typeof parsed === "object" ? parsed : {};
}

function getImportHistoryView() {
  const formatter = new Intl.DateTimeFormat(game.i18n.lang || undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
  });
  const undo = getLastImportUndo();
  return getImportHistory().filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .slice(0, 12).map((item) => {
      const timestamp = ["string", "number"].includes(typeof item.timestamp) ? new Date(item.timestamp) : null;
      return {
        ...item,
        worlds: Number(item.worlds || 0),
        linksApplied: Number(item.linksApplied || 0),
        when: timestamp && Number.isFinite(timestamp.getTime()) ? formatter.format(timestamp) : "Unknown date",
        modeLabel: IMPORT_MODES[item.mode] || item.mode || "Import",
        canUndo: Boolean(undo?.transactionId && undo.transactionId === item.transactionId && !item.undoneAt),
        undone: Boolean(item.undoneAt)
      };
    });
}

async function addImportHistory(record) {
  const history = getImportHistory();
  history.unshift(record);
  await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_HISTORY_SETTING, JSON.stringify(history.slice(0, 40)));
}

async function ensureImportFolders() {
  const canonical = await globalThis.ATTestAI.modules?.get?.(MODULE_ID)?.api?.folderQuickCreate?.bootstrap?.();
  if (canonical?.root && canonical.sessions && canonical.quests && canonical.world && canonical.folders) {
    return { root: canonical.root, sessions: canonical.sessions, quests: canonical.quests, world: canonical.world, worldCategories: canonical.folders };
  }
  const root = await createJournalFolder("Adventurer's Tome");
  const sessions = await createJournalFolder("Sessions", root);
  const quests = await createJournalFolder("Quests", root);
  const world = await createJournalFolder("World", root);
  const worldCategories = {};
  for (const [category, name] of [["npc", "NPCs"], ["location", "Locations"], ["faction", "Factions"], ["item", "Items"], ["lore", "Lore"]]) {
    worldCategories[category] = await createJournalFolder(name, world);
  }
  return { root, sessions, quests, world, worldCategories };
}

function importMetaFor(preview, entry) {
  return {
    schema: IMPORT_SCHEMA,
    schemaVersion: IMPORT_SCHEMA_VERSION,
    sourceName: preview.sourceName || "Pasted text",
    importedAt: new Date().toISOString(),
    kind: entry.kind
  };
}

function importedPageData(entry) {
  return [{
    name: entry.name,
    type: "text",
    text: {
      format: importMarkdownFormat(),
      content: String(entry.content || entry.summary || entry.name)
    }
  }];
}

function importedWorldProfile(entry) {
  return {
    category: normalizeWorldCategory(entry.category || "lore"),
    subtitle: String(entry.subtitle || "").trim(),
    summary: String(entry.summary || "").trim(),
    body: String(entry.body || entry.content || entry.summary || "").trim(),
    heroImage: String(entry.heroImage || "").trim(),
    facts: normalizeImportFacts(entry.facts)
  };
}

function cloneImportData(value) {
  if (value == null) return value;
  try { return foundry.utils.deepClone(value); } catch (_error) { return JSON.parse(JSON.stringify(value)); }
}

function snapshotImportDocument(document) {
  if (!document?.id) return null;
  const base = {
    documentName: document.documentName,
    id: document.id,
    name: document.name,
    tomeFlags: cloneImportData(document.flags?.[MODULE_ID] || {})
  };
  if (document.documentName === "JournalEntry") {
    const page = document.pages?.contents?.find((candidate) => candidate.type === "text") || null;
    base.textPage = page ? {
      id: page.id,
      name: page.name,
      type: page.type,
      format: page.text?.format ?? importMarkdownFormat(),
      content: page.text?.content ?? ""
    } : null;
  }
  return base;
}

async function restoreModuleFlags(document, flags = {}) {
  const current = document.flags?.[MODULE_ID] || {};
  for (const key of Object.keys(current)) await globalThis.ATTestAI.flags(document).unsetFlag(MODULE_ID, key);
  for (const [key, value] of Object.entries(flags || {})) await globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, key, cloneImportData(value));
}

async function createImportedEntry(entry, folder, preview) {
  const tomeFlags = {
    type: entry.kind === "quest" ? "quests" : entry.kind === "world" ? "world" : "sessions",
    summary: String(entry.summary || "").trim(),
    [FLAGS.IMPORT_META]: importMetaFor(preview, entry)
  };
  if (entry.kind === "quest") {
    tomeFlags.status = entry.status || "active";
    tomeFlags.featured = Boolean(entry.featured);
  }
  if (entry.kind === "world") tomeFlags[FLAGS.WORLD_PROFILE] = importedWorldProfile(entry);
  return CONFIG.JournalEntry.documentClass.create({
    name: entry.name,
    folder: folder?.id ?? null,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2 },
    pages: importedPageData(entry),
    flags: { [MODULE_ID]: tomeFlags }
  });
}

async function updateImportedEntry(existing, entry, preview) {
  if (!existing) throw new Error(`Existing ${entry.kind} could not be found for update.`);
  if (existing.name !== entry.name) await existing.update({ name: entry.name });
  await globalThis.ATTestAI.flags(existing).setFlag(MODULE_ID, "type", entry.kind === "quest" ? "quests" : entry.kind === "world" ? "world" : "sessions");
  await globalThis.ATTestAI.flags(existing).setFlag(MODULE_ID, "summary", String(entry.summary || "").trim());
  await globalThis.ATTestAI.flags(existing).setFlag(MODULE_ID, FLAGS.IMPORT_META, importMetaFor(preview, entry));
  if (entry.kind === "quest") {
    await globalThis.ATTestAI.flags(existing).setFlag(MODULE_ID, "status", entry.status || "active");
    if (typeof entry.featured === "boolean") await globalThis.ATTestAI.flags(existing).setFlag(MODULE_ID, "featured", entry.featured);
  }
  if (entry.kind === "world") {
    // Merge against the shared World profile only. getWorldProfile() also
    // overlays the current GM's private vault; writing that merged view back
    // to a Journal flag would accidentally publish GM-only facts.
    const rawProfile = globalThis.ATTestAI.flags(existing).getFlag(MODULE_ID, FLAGS.WORLD_PROFILE);
    const oldProfile = rawProfile && typeof rawProfile === "object" && !Array.isArray(rawProfile) ? foundry.utils.deepClone(rawProfile) : {};
    const nextProfile = importedWorldProfile(entry);
    await globalThis.ATTestAI.flags(existing).setFlag(MODULE_ID, FLAGS.WORLD_PROFILE, {
      ...oldProfile,
      ...nextProfile,
      heroImage: nextProfile.heroImage || oldProfile.heroImage || "",
      facts: nextProfile.facts.length ? nextProfile.facts : (oldProfile.facts || [])
    });
  }

  let page = existing.pages?.contents?.find((candidate) => candidate.type === "text") || null;
  let createdPageId = "";
  if (page) {
    await page.update({
      name: entry.name,
      "text.format": importMarkdownFormat(),
      "text.content": String(entry.content || entry.summary || entry.name)
    });
  } else {
    const created = await existing.createEmbeddedDocuments("JournalEntryPage", importedPageData(entry));
    createdPageId = created?.[0]?.id || "";
  }
  return { document: existing, createdPageId };
}

function kindToLinkKey(kind) {
  return kind === "session" ? "sessions" : kind === "quest" ? "quests" : kind === "world" ? "world" : "actors";
}

async function mergeExplicitLink(document, key, targetId) {
  if (!document?.id || !targetId || !["sessions", "quests", "world", "actors"].includes(key)) return false;
  const links = getTomeLinks(document);
  if (links[key].includes(targetId)) return false;
  links[key].push(targetId);
  await globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.LINKS, links);
  return true;
}

async function applyImportPreview(preview, selections = {}, linkSelections = {}, {signal,progress} = {}) {
  if (!game.user.isGM) throw new Error("Only a GM can import into Adventurer's Tome.");
  if (!preview?.entries?.length) throw new Error("There is no import preview to apply.");
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  const folders = await ensureImportFolders();
  const transactionId = foundry.utils.randomID?.() || `${Date.now()}`;
  const transaction = {
    transactionId,
    timestamp: Date.now(),
    sourceName: preview.sourceName || "Pasted text",
    createdJournalIds: [],
    snapshots: [],
    createdPageIds: []
  };
  const snapshotIds = new Set();
  const snapshotIfNeeded = (document) => {
    if (!document?.id || transaction.createdJournalIds.includes(document.id)) return;
    const key = `${document.documentName}:${document.id}`;
    if (snapshotIds.has(key)) return;
    const snapshot = snapshotImportDocument(document);
    if (snapshot) {
      transaction.snapshots.push(snapshot);
      snapshotIds.add(key);
    }
  };

  const result = { created: 0, updated: 0, skipped: 0, failed: 0, linksApplied: 0, linksSkipped: 0, linksFailed: 0, failures: [] };
  const documentsByEntryKey = new Map();
  const actionsByEntryKey = new Map();

  for (const entry of preview.entries) {
    if (signal?.aborted || !game.user.isGM) { result.cancelled = true; break; }
    const action = selections[entry.key] || entry.defaultAction || "skip";
    actionsByEntryKey.set(entry.key, action);
    if (action === "skip") {
      result.skipped += 1;
      progress?.({phase:"content",documents:result.created+result.updated+result.skipped+result.failed,total:preview.entries.length,message:`Skipped ${entry.name}`});
      if (entry.existingId) documentsByEntryKey.set(entry.key, game.journal.get(entry.existingId) || null);
      continue;
    }
    try {
      if (action === "update") {
        let existing = game.journal.get(entry.existingId);
        if (!existing) {
          const match = findExistingImportMatch(entry);
          existing = match ? game.journal.get(match.id) : null;
        }
        if (!existing) throw new Error("The matched Journal no longer exists.");
        snapshotIfNeeded(existing);
        const updated = await updateImportedEntry(existing, entry, preview);
        if (updated.createdPageId) transaction.createdPageIds.push({ journalId: existing.id, pageId: updated.createdPageId });
        documentsByEntryKey.set(entry.key, existing);
        result.updated += 1;
      } else {
        const folder = entry.kind === "quest" ? folders.quests : entry.kind === "world" ? folders.worldCategories[entry.category || "lore"] : folders.sessions;
        const created = await createImportedEntry(entry, folder, preview);
        if (created) {
          transaction.createdJournalIds.push(created.id);
          documentsByEntryKey.set(entry.key, created);
        }
        result.created += 1;
      }
    } catch (error) {
      result.failed += 1;
      result.failures.push(`${entry.name}: ${error.message}`);
      console.error(`Adventurer's Tome | Import failed for ${entry.name}`, error);
    }
    progress?.({phase:"content",documents:result.created+result.updated+result.skipped+result.failed,total:preview.entries.length,message:`Processed ${entry.name}`});
  }

  for (const link of preview.links || []) {
    if (signal?.aborted || !game.user.isGM) { result.cancelled = true; break; }
    const linkAction = linkSelections[link.key] || (link.defaultApply ? "apply" : "skip");
    if (linkAction !== "apply" || !link.resolved) {
      result.linksSkipped += 1;
      continue;
    }
    const sourceAction = actionsByEntryKey.get(link.sourceKey) || "skip";
    if (sourceAction === "skip") {
      result.linksSkipped += 1;
      continue;
    }
    const source = documentsByEntryKey.get(link.sourceKey) || null;
    let target = link.targetEntryKey ? documentsByEntryKey.get(link.targetEntryKey) : null;
    if (!target && link.targetExistingId) target = link.targetExistingType === "Actor" ? game.actors.get(link.targetExistingId) : game.journal.get(link.targetExistingId);
    if (!source || !target) {
      result.linksSkipped += 1;
      continue;
    }
    try {
      snapshotIfNeeded(source);
      snapshotIfNeeded(target);
      const sourceEntry = preview.entries.find((entry) => entry.key === link.sourceKey);
      const targetEntry = link.targetEntryKey ? preview.entries.find((entry) => entry.key === link.targetEntryKey) : null;
      const targetKind = link.targetKind;
      const sourceKind = sourceEntry?.kind || (source.documentName === "Actor" ? "actor" : "world");
      const changedSource = await mergeExplicitLink(source, kindToLinkKey(targetKind), target.id);

      // Respect Skip on an imported target: the source may link to an existing target,
      // but Skip means do not mutate that target document itself.
      const targetAction = link.targetEntryKey ? (actionsByEntryKey.get(link.targetEntryKey) || "skip") : "external";
      let changedTarget = false;
      if (targetAction !== "skip") changedTarget = await mergeExplicitLink(target, kindToLinkKey(sourceKind), source.id);
      else if (!link.targetEntryKey) changedTarget = await mergeExplicitLink(target, kindToLinkKey(sourceKind), source.id);
      if (changedSource || changedTarget) result.linksApplied += 1;
      else result.linksSkipped += 1;
    } catch (error) {
      result.linksFailed += 1;
      result.failures.push(`${link.sourceName} → ${link.targetName}: ${error.message}`);
      console.error("Adventurer's Tome | Cross-link import failed", error);
    }
  }

  if (transaction.createdJournalIds.length || transaction.snapshots.length || transaction.createdPageIds.length) await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_UNDO_SETTING, JSON.stringify(transaction));
  else await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_UNDO_SETTING, "");

  const historyRecord = {
    id: foundry.utils.randomID?.() || `${Date.now()}`,
    transactionId,
    timestamp: Date.now(),
    sourceName: preview.sourceName || "Pasted text",
    mode: preview.mode,
    total: preview.entries.length,
    sessions: preview.sessions || 0,
    quests: preview.quests || 0,
    worlds: preview.worlds || 0,
    created: result.created,
    updated: result.updated,
    skipped: result.skipped,
    failed: result.failed,
    linksApplied: result.linksApplied,
    linksSkipped: result.linksSkipped,
    linksFailed: result.linksFailed
  };
  await addImportHistory(historyRecord);
  return { ...result, historyRecord };
}

async function undoLastImport() {
  if (!game.user.isGM) throw new Error("Only a GM can undo Adventurer's Tome imports.");
  const transaction = getLastImportUndo();
  if (!transaction?.transactionId) throw new Error("There is no import transaction available to undo.");

  const restored = { deleted: 0, restored: 0, pageCleanups: 0, missing: 0 };

  for (const created of [...(transaction.createdJournalIds || [])].reverse()) {
    const journal = game.journal.get(created);
    if (!journal) { restored.missing += 1; continue; }
    await journal.delete();
    restored.deleted += 1;
  }

  for (const pageRef of transaction.createdPageIds || []) {
    const journal = game.journal.get(pageRef.journalId);
    const page = journal?.pages?.get?.(pageRef.pageId) || journal?.pages?.contents?.find((candidate) => candidate.id === pageRef.pageId);
    if (page) {
      await page.delete();
      restored.pageCleanups += 1;
    }
  }

  for (const snapshot of transaction.snapshots || []) {
    const document = snapshot.documentName === "Actor" ? game.actors.get(snapshot.id) : game.journal.get(snapshot.id);
    if (!document) { restored.missing += 1; continue; }
    if (snapshot.documentName === "JournalEntry" && document.name !== snapshot.name) await document.update({ name: snapshot.name });
    await restoreModuleFlags(document, snapshot.tomeFlags || {});
    if (snapshot.documentName === "JournalEntry" && snapshot.textPage) {
      let page = document.pages?.get?.(snapshot.textPage.id) || document.pages?.contents?.find((candidate) => candidate.id === snapshot.textPage.id) || null;
      if (page) {
        await page.update({
          name: snapshot.textPage.name,
          "text.format": snapshot.textPage.format,
          "text.content": snapshot.textPage.content
        });
      } else {
        await document.createEmbeddedDocuments("JournalEntryPage", [{
          name: snapshot.textPage.name,
          type: "text",
          text: { format: snapshot.textPage.format, content: snapshot.textPage.content }
        }]);
      }
    }
    restored.restored += 1;
  }

  const history = getImportHistory();
  const record = history.find((item) => item.transactionId === transaction.transactionId);
  if (record) record.undoneAt = Date.now();
  await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_HISTORY_SETTING, JSON.stringify(history));
  await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_UNDO_SETTING, "");
  // An undo snapshot from a pre-0.15.2 world may contain legacy private fields.
  // Re-run the privacy migration immediately so they never remain shared.
  await migrateLegacyPrivateData();
  return restored;
}

function exportTomeLinksByName(document, playerSafe = false) {
  const links = getTomeLinks(document);
  const journalName = (id) => {
    const entry = game.journal.get(id);
    if (!entry || (playerSafe && !isPlayerSafeExportDocument(entry))) return null;
    return entry.name;
  };
  const actorName = (id) => {
    const actor = game.actors.get(id);
    if (!actor || (playerSafe && !isPlayerSafeExportDocument(actor))) return null;
    return actor.name;
  };
  return {
    sessions: (links.sessions || []).map(journalName).filter(Boolean),
    quests: (links.quests || []).map(journalName).filter(Boolean),
    world: (links.world || []).map((id) => {
      const entry = game.journal.get(id);
      if (!entry || (playerSafe && !isPlayerSafeExportDocument(entry))) return null;
      return { name: entry.name, category: getWorldProfile(entry).category };
    }).filter(Boolean),
    actors: (links.actors || []).map(actorName).filter(Boolean)
  };
}

function isPlayerSafeExportDocument(document) {
  if (!document) return false;
  const access = getTomeAccess(document);
  if (access.visibility === "gm" || access.discovered === false) return false;
  const observer = Number(CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2);
  return Number(document.ownership?.default ?? 0) >= observer;
}

function exportFacts(facts = [], playerSafe = false) {
  // Portable packages are intentionally free of user-vault GM-only facts.
  // Full GM Archive is the private backup surface for those records. Keeping
  // portable imports public-only prevents an exported private fact from being
  // re-created later as a shared Journal flag by an older/newer importer.
  return (Array.isArray(facts) ? facts : [])
    .filter((fact) => factVisibility(fact?.visibility) !== "gm")
    .map((fact) => ({
      label: String(fact?.label || ""), value: String(fact?.value || "")
    }));
}

function buildPortableTomeExport({ playerSafe = false } = {}) {
  const journals = game.journal.contents.filter((entry) => !playerSafe || isPlayerSafeExportDocument(entry));
  const sessions = journals.filter((entry) => inferJournalRefKey(entry).startsWith("session:")).map((entry) => {
    const meta = sessionDisplayMeta(entry.name);
    const explicitSummary = String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "summary") || "").trim();
    const summary = playerSafe ? explicitSummary : (explicitSummary || importSummary(journalText(entry)));
    return {
      number: meta.number,
      title: meta.title,
      name: entry.name,
      summary,
      // Player-safe export deliberately does not serialize raw Journal pages.
      // Those pages can contain Foundry secret blocks or GM prose that Tome
      // cannot reliably classify outside Foundry's own permission context.
      content: playerSafe ? (summary || entry.name) : journalText(entry),
      links: exportTomeLinksByName(entry, playerSafe)
    };
  });
  const quests = journals.filter((entry) => inferJournalRefKey(entry).startsWith("quest:")).map((entry) => {
    const explicitSummary = String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "summary") || "").trim();
    const summary = playerSafe ? explicitSummary : (explicitSummary || importSummary(journalText(entry)));
    return {
      name: entry.name,
      status: normalizeQuestStatus(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "status") || "active"),
      featured: globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, "featured") === true,
      summary,
      content: playerSafe ? (summary || entry.name) : journalText(entry),
      links: exportTomeLinksByName(entry, playerSafe)
    };
  });
  const world = journals.filter((entry) => inferJournalRefKey(entry).startsWith("world:")).map((entry) => {
    const profile = getWorldProfile(entry);
    const summary = playerSafe ? String(profile.summary || "").trim() : (profile.summary || importSummary(journalText(entry)));
    return {
      name: entry.name,
      category: profile.category,
      subtitle: profile.subtitle,
      summary,
      body: playerSafe ? summary : (profile.body || journalText(entry)),
      heroImage: profile.heroImage || "",
      facts: exportFacts(profile.facts, playerSafe),
      links: exportTomeLinksByName(entry, playerSafe)
    };
  });
  return {
    schema: IMPORT_SCHEMA,
    version: 2,
    exportedBy: `Adventurer's Tome ${globalThis.ATTestAI.modules.get(MODULE_ID)?.version || ""}`.trim(),
    exportedAt: new Date().toISOString(),
    playerSafe: Boolean(playerSafe),
    playerSafeNotice: playerSafe ? "Raw Journal page text is intentionally omitted; only explicit Tome summaries/public metadata are included." : undefined,
    campaign: {
      title: globalThis.ATTestAI.settings.get(MODULE_ID, "campaignTitle"),
      subtitle: globalThis.ATTestAI.settings.get(MODULE_ID, "campaignSubtitle"),
      currentLocation: globalThis.ATTestAI.settings.get(MODULE_ID, "currentLocation")
    },
    sessions,
    quests,
    world
  };
}

function exportSettingKeys() {
  return ["campaignTitle","campaignSubtitle","background","currentLocation","sessionLabel","welcomeTitle","welcomeText","campaignLogo","theme","sectionBackgrounds","homeLayout","homeMode","homeHeroLayout","homeHeroHeight","homeHeroShade","homeHeroFocus","homeShowEnterButton","homeEnterTarget","homeAtGlance","homeSidebarCampaign","homeSidebarQuickLinks","navConfig","defaultLanding","groupHomeLimit","groupSort","defaultQuestStatus","defaultWorldCategory","defaultTomeVisibility","defaultTomeDiscovered"];
}

function buildFullTomeBackup() {
  const settings = Object.fromEntries(exportSettingKeys().map((key) => [key, globalThis.ATTestAI.settings.get(MODULE_ID, key)]));
  const actors = game.actors.contents.filter((actor) => actor.flags?.[MODULE_ID]).map((actor) => ({
    id: actor.id,
    name: actor.name,
    img: actor.img || "",
    tomeFlags: cloneImportData(actor.flags?.[MODULE_ID] || {})
  }));
  const journals = game.journal.contents.filter((entry) => entry.flags?.[MODULE_ID] || inferJournalRefKey(entry)).map((entry) => ({
    id: entry.id,
    name: entry.name,
    folder: folderLineageNames(entry.folder),
    ownership: cloneImportData(entry.ownership || {}),
    content: journalText(entry),
    tomeFlags: cloneImportData(entry.flags?.[MODULE_ID] || {})
  }));
  return {
    schema: BACKUP_SCHEMA,
    version: 1,
    moduleVersion: globalThis.ATTestAI.modules.get(MODULE_ID)?.version || "",
    foundryVersion: game.version,
    exportedAt: new Date().toISOString(),
    warning: "Full GM archive. Contains private GM notes and Tome-only metadata. Keep it private.",
    settings,
    privateGmState: {
      noteVault: cloneImportData(getPrivateVault()),
      gmWorkspace: cloneImportData(getGmWorkspace()),
      revealQueue: cloneImportData(getRevealQueueRaw()),
      importHistory: cloneImportData(getImportHistory()),
      lastImportUndo: cloneImportData(getLastImportUndo())
    },
    actors,
    journals
  };
}

function stringifyExport(data) { return JSON.stringify(data, null, 2); }

function downloadTextFile(filename, text, mime = "application/json") {
  try {
    if (typeof saveDataToFile === "function") return saveDataToFile(text, mime, filename);
  } catch (_err) {}
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportFilename(mode = "portable") {
  const campaign = String(globalThis.ATTestAI.settings.get(MODULE_ID, "campaignTitle") || "campaign").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "campaign";
  const date = new Date().toISOString().slice(0, 10);
  return `adventurers-tome-${campaign}-${mode}-${date}.json`;
}

function nextGmSessionNumber() {
  const latest = game.journal.contents.map((entry) => sessionDisplayMeta(entry.name).number).filter((n) => Number.isFinite(n));
  return (latest.length ? Math.max(...latest) : 0) + 1;
}

function buildGmNotebookRows({overview = false} = {}) {
  const nextSession = nextGmSessionNumber();
  const documents = [...game.actors.contents, ...game.journal.contents];
  const vault = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault;
  const sources = globalThis.AdventurersTomeVaultSecurity && vault?.notesForDocuments
    ? vault.notesForDocuments(documents)
    : documents.map(document => ({document, notes: getTomeAccess(document).notes}));
  const rows = [];
  for (const {document, notes} of sources) {
    if (!notes.length) continue;
    const documentType = document.documentName === "Actor" ? "actor" : "journal";
    const ref = documentType === "actor" ? "actor" : (inferJournalRefKey(document).split(":")[0] || "journal");
    const kind = ref === "actor" ? "Character" : ref[0].toUpperCase() + ref.slice(1);
    for (const note of notes) {
      rows.push({
        ...gmNoteView(note, !overview),
        documentId: document.id,
        documentType,
        documentName: document.name,
        sourceKind: kind,
        standalone: false,
        due: note.status !== "resolved" && note.sessionTarget != null && note.sessionTarget <= nextSession,
        resolved: note.status === "resolved",
        ...(!overview ? {searchText: [note.title, note.body, GM_NOTE_TYPES[note.type]?.label || "Note",
          note.trigger, document.name, kind].filter(Boolean).join(" ").toLowerCase()} : {})
      });
    }
  }

  const workspace = getGmWorkspace();
  for (const rawNote of workspace.notes) {
    const note = normalizeGmNote(rawNote);
    const typeLabel = GM_NOTE_TYPES[note.type]?.label || "Note";
    const typeIcon = GM_NOTE_TYPES[note.type]?.icon || "fa-note-sticky";
    rows.push({
      ...note, typeLabel, typeIcon, statusLabel: GM_NOTE_STATUSES[note.status]?.label || "Open",
      documentId: "gm-workspace", documentType: "workspace", documentName: "GM Notebook", sourceKind: "Notebook", standalone: true,
      due: note.status !== "resolved" && note.sessionTarget != null && note.sessionTarget <= nextSession,
      resolved: note.status === "resolved",
      ...(!overview ? {searchText: [note.title, note.body, typeLabel, note.trigger, "GM Notebook", "Notebook"]
        .filter(Boolean).join(" ").toLowerCase()} : {})
    });
  }

  rows.sort((a,b) => Number(b.pinned)-Number(a.pinned) || Number(b.due)-Number(a.due) || Number(a.status === "resolved")-Number(b.status === "resolved") || (b.updatedAt-a.updatedAt));
  const overviewRows = rows.filter(row => row.status !== "resolved").slice(0, 6);
  const stats = {
    total: rows.length,
    open: rows.filter(n => n.status !== "resolved").length,
    pinned: rows.filter(n => n.pinned && n.status !== "resolved").length,
    due: rows.filter(n => n.due).length,
    secrets: rows.filter(n => n.type === "secret" && n.status !== "resolved").length,
    reveals: rows.filter(n => n.type === "reveal" && n.status !== "resolved").length,
    resolved: rows.filter(n => n.status === "resolved").length
  };
  if (overview) return {overviewRows, nextSession, stats};
  const widgetMeta = new Map(NOTEBOOK_WIDGET_DEFS.map(([id, label, icon, _visible, _size, description]) => [id, { label, icon, description }]));
  const layout = workspace.layout.map((item) => {
    const meta = widgetMeta.get(item.id) || { label: item.id, icon: "fa-square", description: "" };
    return {
      ...item,
      ...meta,
      sizeLabel: NOTEBOOK_WIDGET_SIZES[item.size] || NOTEBOOK_WIDGET_SIZES.full,
      sizeClass: `at-notebook-widget-${item.size || "full"}`,
      sizeQuarter: item.size === "quarter",
      sizeHalf: item.size === "half",
      sizeThreeQuarter: item.size === "threeQuarter",
      sizeFull: item.size === "full",
      isScratchpad: item.id === "scratchpad",
      isQuickCapture: item.id === "quickCapture",
      isCustomPads: item.id === "customPads",
      isSessionTools: item.id === "sessionTools",
      isBriefing: item.id === "briefing",
      isNotes: item.id === "notes"
    };
  });
  return {
    rows,
    overviewRows,
    scratchpad: workspace.scratchpad,
    pads: workspace.pads.map((pad) => ({
      ...pad,
      updatedLabel: new Date(pad.updatedAt).toLocaleString(),
      sizeClass: `at-pad-size-${pad.size || "half"}`,
      sizeQuarter: pad.size === "quarter",
      sizeHalf: pad.size === "half",
      sizeThreeQuarter: pad.size === "threeQuarter",
      sizeFull: pad.size === "full"
    })),
    layout,
    preset: workspace.preset,
    presetLabel: NOTEBOOK_PRESETS[workspace.preset]?.label || "Custom",
    presetOptions: [
      ...Object.entries(NOTEBOOK_PRESETS).map(([id, meta]) => ({ id, label: meta.label, description: meta.description, selected: workspace.preset === id, disabled: false })),
      { id: "custom", label: "Custom", description: "Your personal arrangement", selected: workspace.preset === "custom", disabled: true }
    ],
    sizeOptions: Object.entries(NOTEBOOK_WIDGET_SIZES).map(([id, label]) => ({ id, label })),
    nextSession,
    typeOptions: Object.entries(GM_NOTE_TYPES).map(([id, meta]) => ({ id, ...meta })),
    stats
  };
}


function tomeRefMeta(refKey = "") {
  const parsed = parseTomeRefKey(refKey);
  const document = resolveTomeRefKey(refKey);
  if (!parsed || !document) return null;
  const labels = {
    session: ["Session", "fa-book-open"],
    quest: ["Quest", "fa-diamond"],
    world: ["World", "fa-earth-europe"],
    rule: ["Rule", "fa-scroll"],
    actor: ["Character", "fa-user"]
  };
  let category = labels[parsed.type]?.[0] || "Tome";
  let icon = labels[parsed.type]?.[1] || "fa-book";
  let summary = "";
  let img = null;
  if (parsed.type === "actor") {
    const view = actorView(document);
    category = "Character";
    summary = view.summary || view.displayRole || "";
    img = view.img;
  } else if (parsed.type === "world") {
    const view = worldEntryView(document);
    category = view.categoryLabel || "World";
    icon = view.icon || icon;
    summary = view.summary || "";
    img = view.image || null;
  } else {
    const view = entryView(document);
    summary = view.summary || "";
    if (parsed.type === "quest") category = `Quest · ${view.statusLabel || "Quest"}`;
    if (parsed.type === "session" && view.sessionNumber != null) category = `Session ${view.sessionNumber}`;
  }
  return { refKey, type: parsed.type, id: parsed.id, document, name: document.name, category, icon, summary: truncate(summary, 140), img };
}

function getRevealQueueRaw() {
  const raw = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, PRIVATE_REVEAL_SETTING), []);
  return Array.isArray(raw) ? raw : [];
}

async function setRevealQueueRaw(items = []) {
  const clean = (Array.isArray(items) ? items : []).slice(0, 100).map((item) => ({
    refKey: String(item?.refKey || "").trim(),
    addedAt: Number(item?.addedAt || Date.now()) || Date.now(),
    shownAt: item?.shownAt ? Number(item.shownAt) : null
  })).filter((item) => item.refKey);
  await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_REVEAL_SETTING, JSON.stringify(clean));
  return clean;
}

function buildRevealQueueView() {
  const rows = getRevealQueueRaw().map((item) => {
    const meta = tomeRefMeta(item.refKey);
    if (!meta) return null;
    const access = getTomeAccess(meta.document);
    const foundryPlayerCount = game.users?.contents?.filter((user) => !user.isGM && user.active && meta.document.testUserPermission?.(user, CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER)).length || 0;
    return {
      ...item,
      ...meta,
      queued: !item.shownAt,
      shown: Boolean(item.shownAt),
      shownLabel: item.shownAt ? new Date(item.shownAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "",
      gmOnly: access.visibility === "gm",
      undiscovered: access.discovered === false,
      foundryPlayerCount,
      revealReady: access.visibility !== "gm" && foundryPlayerCount > 0
    };
  }).filter(Boolean);
  rows.sort((a,b) => Number(a.shown)-Number(b.shown) || (a.shown ? (b.shownAt-a.shownAt) : (a.addedAt-b.addedAt)));
  return {
    queued: rows.filter((row) => !row.shownAt),
    recent: rows.filter((row) => row.shownAt).slice(0, 12),
    queuedCount: rows.filter((row) => !row.shownAt).length,
    recentCount: rows.filter((row) => row.shownAt).length
  };
}

async function queueRevealRef(refKey) {
  const key = String(refKey || "").trim();
  if (!tomeRefMeta(key)) throw new Error("Reveal target not found.");
  const rows = getRevealQueueRaw();
  const existing = rows.find((row) => row.refKey === key);
  if (existing) {
    existing.shownAt = null;
    existing.addedAt = Date.now();
  } else rows.push({ refKey: key, addedAt: Date.now(), shownAt: null });
  await setRevealQueueRaw(rows);
}

async function removeRevealRef(refKey) {
  await setRevealQueueRaw(getRevealQueueRaw().filter((row) => row.refKey !== refKey));
}

async function markRevealShown(refKey) {
  const rows = getRevealQueueRaw();
  const existing = rows.find((row) => row.refKey === refKey);
  if (existing) existing.shownAt = Date.now();
  else rows.push({ refKey, addedAt: Date.now(), shownAt: Date.now() });
  await setRevealQueueRaw(rows);
}

function getQuickCaptureInbox() {
  return game.journal.contents.find((entry) => globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, FLAGS.QUICK_CAPTURE_INBOX) === true) || null;
}

async function ensureQuickCaptureInbox() {
  let inbox = getQuickCaptureInbox();
  if (inbox) return inbox;
  const root = await createJournalFolder("Adventurer's Tome");
  const tools = await createJournalFolder("GM Tools", root);
  inbox = await JournalEntry.create({
    name: "GM Quick Capture Inbox",
    folder: tools?.id || null,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    flags: {
      [MODULE_ID]: {
        [FLAGS.QUICK_CAPTURE_INBOX]: true,
        [FLAGS.ACCESS]: { visibility: "gm", discovered: false }
      }
    }
  });
  return inbox;
}

function latestSessionNumber() {
  const nums = game.journal.contents.map((entry) => sessionDisplayMeta(entry.name).number).filter((n) => Number.isFinite(n));
  return nums.length ? Math.max(...nums) : 0;
}

function buildNextSessionDashboard(sessions = [], quests = [], world = [], group = []) {
  const notebook = buildGmNotebookRows();
  const latest = sessions.length ? sessions[sessions.length - 1] : null;
  const currentLocationName = String(globalThis.ATTestAI.settings.get(MODULE_ID, "currentLocation") || "").trim().toLowerCase();
  const travelLocation = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.partyTravel?.location();
  const currentLocation = world.find((item) => item.category === "location" && (travelLocation?.configured
    ? item.id === travelLocation.id : String(item.name || "").trim().toLowerCase() === currentLocationName)) || null;
  const open = notebook.rows.filter((note) => note.status !== "resolved");
  const due = open.filter((note) => note.due);
  const pinned = open.filter((note) => note.pinned).slice(0, 8);
  const clues = open.filter((note) => note.type === "clue").slice(0, 8);
  const reveals = open.filter((note) => note.type === "reveal").slice(0, 8);
  const consequences = open.filter((note) => note.type === "consequence").slice(0, 8);
  const inbox = getQuickCaptureInbox();
  const inboxNotes = inbox ? accessView(inbox).openNotes : [];
  const revealQueue = buildRevealQueueView();
  return {
    nextSession: notebook.nextSession,
    latestSession: latest,
    currentLocation,
    due,
    pinned,
    clues,
    reveals,
    consequences,
    activeQuests: quests.filter((quest) => quest.status === "active").slice(0, 8),
    group: group.slice(0, 8),
    inboxCount: inboxNotes.length,
    revealQueueCount: revealQueue.queuedCount,
    stats: {
      due: due.length,
      pinned: pinned.length,
      clues: clues.length,
      reveals: reveals.length,
      consequences: consequences.length,
      activeQuests: quests.filter((quest) => quest.status === "active").length,
      inbox: inboxNotes.length,
      queue: revealQueue.queuedCount
    }
  };
}

function buildPostSessionAssistant(sessions = [], quests = []) {
  const notebook = buildGmNotebookRows();
  const latest = sessions.length ? sessions[sessions.length - 1] : null;
  const latestNumber = latest?.sessionNumber || latestSessionNumber();
  const overdueNotes = notebook.rows.filter((note) => note.status !== "resolved" && note.sessionTarget != null && note.sessionTarget <= latestNumber);
  const openReveals = notebook.rows.filter((note) => note.status !== "resolved" && note.type === "reveal");
  const openConsequences = notebook.rows.filter((note) => note.status !== "resolved" && note.type === "consequence");
  const inbox = getQuickCaptureInbox();
  const inboxNotes = inbox ? accessView(inbox).openNotes : [];
  const activeQuests = quests.filter((quest) => quest.status === "active");
  return {
    latest,
    latestNumber,
    nextSession: notebook.nextSession,
    overdueNotes: overdueNotes.slice(0, 12),
    openReveals: openReveals.slice(0, 8),
    openConsequences: openConsequences.slice(0, 8),
    inboxNotes: inboxNotes.slice(0, 10),
    activeQuests: activeQuests.slice(0, 10),
    stats: {
      overdueNotes: overdueNotes.length,
      reveals: openReveals.length,
      consequences: openConsequences.length,
      inbox: inboxNotes.length,
      activeQuests: activeQuests.length
    },
    checklist: [
      { icon: "fa-book-open", title: "Session record", detail: latest ? `${latest.displayTitle || latest.name} is the latest Chronicle entry.` : "No session record exists yet.", done: Boolean(latest), action: latest ? "selectSession" : "openImporter", journalId: latest?.id || "" },
      { icon: "fa-note-sticky", title: "Resolve due GM notes", detail: overdueNotes.length ? `${overdueNotes.length} note(s) targeted at Session ${latestNumber} or earlier still need review.` : "No overdue GM notes.", done: overdueNotes.length === 0, action: "openNotebook" },
      { icon: "fa-bolt", title: "Empty the live-capture inbox", detail: inboxNotes.length ? `${inboxNotes.length} quick capture(s) are waiting to be sorted.` : "Quick Capture inbox is clear.", done: inboxNotes.length === 0, action: "openNotebook" },
      { icon: "fa-diamond", title: "Review active quests", detail: `${activeQuests.length} quest(s) are currently active. Check whether the session changed status, objectives, or links.`, done: activeQuests.length === 0, action: "navigate", tab: "quests" },
      { icon: "fa-file-export", title: "Create a campaign checkpoint", detail: "Export a portable package or private GM archive after important sessions.", done: false, action: "openExporter" }
    ]
  };
}

// Plain presentation rows only; never retain Foundry Documents. Permission and
// document hooks invalidate these rows before the next preparation.
let tomeViewGeneration = 0;
function invalidateTomeViewRows() { tomeViewGeneration++; }
function tomePresentationOnlySetting(setting) {
  const key = String(setting?.key || '');
  return /^(?:adventurers-tome|adventurers-tome)\.(?:windowState|windowMode|tomeTransparency|launcherPosition|favorites|recentItems|recentRefs|lastActiveTab)$/.test(key);
}
function tomeViewRows(app, key, build) {
  const scope = `${game.world?.id}|${game.user?.id}|${game.user?.isGM}|${game.user?.role}|${game.i18n?.lang}`;
  if (app._tomeViewRows?.scope !== scope || app._tomeViewRows?.generation !== tomeViewGeneration)
    app._tomeViewRows = {scope, generation:tomeViewGeneration, rows:new Map()};
  const rows = app._tomeViewRows.rows;
  if (!rows.has(key)) {
    const value = build();
    rows.set(key, foundry.utils.deepClone(value));
    globalThis.AdventurersTomeStartup?.count('view-row-cache','builds');
    return value;
  }
  globalThis.AdventurersTomeStartup?.count('view-row-cache','reuses');
  return foundry.utils.deepClone(rows.get(key));
}
function tomeViewNeeds(tab) {
  const plans = {
    home:['sessions','quests','group'],
    sessions:['sessions','quests','world','actors','sessionDetail','analysis'],
    quests:['quests'], questDetail:['sessions','quests','world','actors','analysis'],
    group:['group'], profile:['sessions','quests','world','actors','group'],
    world:['world'], worldProfile:['sessions','quests','world','actors'],
    rules:['rules'], ruleDetail:['rules'],
    search:['sessions','quests','world','rules','group','search'],
    campaignToolsOverview:['analysis','memory','notebook'],
    campaignToolsMemory:['memory'], campaignToolsAnalysis:['memory','analysis','relationships'],
    campaignToolsAdventures:[], campaignToolsIndex:[], campaignToolsVault:[], campaignToolsPeople:[], campaignToolsAssistant:['notebook','reveal'], campaignToolsSignals:[],
    gmDashboard:['sessions','quests','world','group','dashboard'],
    quickCapture:['notebook','capture'], revealQueue:['reveal'],
    postSession:['sessions','quests','post'], settings:['sessions','quests','world','rules','group','settings','notebook'],
    access:[], manual:[], import:[], export:['sessions','quests','world','export'],
    entityContext:[], myChronicle:[]
  };
  // Unknown extension routes retain the legacy context until they declare their own needs.
  const all = [...new Set(Object.values(plans).flat())];
  return new Set(plans[tab] || all);
}

class AdventurersTomeApp extends HandlebarsApplicationMixin(ApplicationV2) {
  render(options={},...args) {
    if(this._atWindowDocked){
      if(options===true||options?.force===true||globalThis.AdventurersTomeWindowDock.navigationChanged(this))return globalThis.AdventurersTomeWindowDock.restore(this);
      this._atDockRefreshPending=true;
      return Promise.resolve(this);
    }
    this._atDockRefreshPending=false;
    const release = !this.rendered ? globalThis.AdventurersTomeBackground?.beginForeground?.() : null;
    if (!release) return super.render(options, ...args);
    try {
      return Promise.resolve(super.render(options, ...args)).finally(release);
    } catch (error) {
      release();
      throw error;
    }
  }
  static DEFAULT_OPTIONS = {
    id: "adventurers-tome-app",
    classes: ["adventurers-tome-app"],
    position: {
      width: 1280,
      height: 800
    },
    window: {
      title: "Adventurer's Tome",
      icon: "fa-solid fa-book-open",
      resizable: true
    },
    actions: {
      navigate: this._onNavigate,
      goBack: this._onGoBack,
      showSessionList: this._onShowSessionList,
      toggleFavorite: this._onToggleFavorite,
      clearRecent: this._onClearRecent,
      selectSession: this._onSelectSession,
      openActor: this._onOpenActor,
      openProfile: this._onOpenProfile,
      openGenesysRelationship: this._onOpenGenesysRelationship,
      selectAdventureEncounter: this._onSelectAdventureEncounter,
      createAdventureSideTrack: this._onCreateAdventureSideTrack,
      openAdventureDocument: this._onOpenAdventureDocument,
      openGapPrivateSource: this._onOpenGapPrivateSource,
      approveGapAttack: this._onApproveGapAttack,
      openRc14Library: this._onOpenRc14Library,
      openAdventureMapStudio: this._onOpenAdventureMapStudio,
      editProfile: this._onEditProfile,
      cancelProfileEdit: this._onCancelProfileEdit,
      saveProfile: this._onSaveProfile,
      browseProfileImage: this._onBrowseProfileImage,
      openWorldProfile: this._onOpenWorldProfile,
      openQuestDetail: this._onOpenQuestDetail,
      editWorldProfile: this._onEditWorldProfile,
      cancelWorldEdit: this._onCancelWorldEdit,
      saveWorldProfile: this._onSaveWorldProfile,
      browseWorldImage: this._onBrowseWorldImage,
      openJournal: this._onOpenJournal,
      openMentionSource: this._onOpenMentionSource,
      openEvidenceTarget: this._onOpenEvidenceTarget,
      openContextEntity: this._onOpenContextEntity,
      openContextSource: this._onOpenContextSource,
      resolveCampaignDecision: this._onResolveCampaignDecision,
      linkExistingCampaignIdentity: this._onLinkExistingCampaignIdentity,
      undoCampaignDecision: this._onUndoCampaignDecision,
      restoreNeverAsk: this._onRestoreNeverAsk,
      reviewSourceFacts: this._onReviewSourceFacts,
      openSourceAnalysis: this._onOpenSourceAnalysis,
      decideRelationship: this._onDecideRelationship,
      openCustomLink: this._onOpenCustomLink,
      createRule: this._onCreateRule,
      linkRule: this._onLinkRule,
      openRuleDetail: this._onOpenRuleDetail,
      sendSelectionToChat: this._onSendSelectionToChat,
      whisperSelectionToChat: this._onWhisperSelectionToChat,
      browseBackground: this._onBrowseBackground,
      resetBackground: this._onResetBackground,
      browseSettingImage: this._onBrowseSettingImage,
      previewSettings: this._onPreviewSettings,
      resetSettingsDefaults: this._onResetSettingsDefaults,
      saveSettings: this._onSaveSettings,
      initializeStructure: this._onInitializeStructure,
      openImporter: this._onOpenImporter,
      openQuickNpc: this._onOpenQuickNpc,
      openExporter: this._onOpenExporter,
      openMigration: AdventurersTomeApp._onOpenMigration,
      downloadExport: this._onDownloadExport,
      copyExport: this._onCopyExport,
      openNotebook: this._onOpenNotebook,
      openManual: this._onOpenManual,
      saveNotebookScratchpad: this._onSaveNotebookScratchpad,
      saveNotebookCapture: this._onSaveNotebookCapture,
      toggleNotebookBuilder: this._onToggleNotebookBuilder,
      moveNotebookWidget: this._onMoveNotebookWidget,
      setNotebookWidgetSize: this._onSetNotebookWidgetSize,
      toggleNotebookWidgetVisibility: this._onToggleNotebookWidgetVisibility,
      moveNotebookPad: this._onMoveNotebookPad,
      setNotebookPadSize: this._onSetNotebookPadSize,
      saveNotebookLayout: this._onSaveNotebookLayout,
      applyNotebookPreset: this._onApplyNotebookPreset,
      resetNotebookLayout: this._onResetNotebookLayout,
      addNotebookPad: this._onAddNotebookPad,
      saveNotebookPad: this._onSaveNotebookPad,
      deleteNotebookPad: this._onDeleteNotebookPad,
      editStandaloneNote: this._onEditStandaloneNote,
      resetStandaloneNoteEditor: this._onResetStandaloneNoteEditor,
      toggleStandaloneNoteStatus: this._onToggleStandaloneNoteStatus,
      deleteStandaloneNote: this._onDeleteStandaloneNote,
      openGmDashboard: this._onOpenGmDashboard,
      openQuickCapture: this._onOpenQuickCapture,
      saveQuickCapture: this._onSaveQuickCapture,
      openRevealQueue: this._onOpenRevealQueue,
      queueReveal: this._onQueueReveal,
      showToPlayers: this._onShowToPlayers,
      removeReveal: this._onRemoveReveal,
      clearRevealHistory: this._onClearRevealHistory,
      openPostSession: this._onOpenPostSession,
      resolveNotebookNote: this._onResolveNotebookNote,
      openNoteSource: this._onOpenNoteSource,
      quickNote: this._onQuickNote,
      addGmNote: this._onAddGmNote,
      removeGmNote: this._onRemoveGmNote,
      moveGmNote: this._onMoveGmNote,
      previewImport: this._onPreviewImport,
      clearImport: this._onClearImport,
      applyImport: this._onApplyImport,
      clearImportHistory: this._onClearImportHistory,
      undoLastImport: this._onUndoLastImport,
      generateSmallDemo: this._onGenerateSmallDemo,
      generateFullDemo: this._onGenerateFullDemo,
      removeDemo: this._onRemoveDemo,
      removeHistoricalLink: this._onRemoveHistoricalLink,
      matchingPreferences: this._onMatchingPreferences,
      editIdentityAliases: this._onEditIdentityAliases,
      openSettings: this._onOpenSettings,
      openDiceSettings: this._onOpenDiceSettings,
      editAccess: this._onEditAccess,
      cancelAccess: this._onCancelAccess,
      saveAccess: this._onSaveAccess,
      runHealthCheck: this._onRunHealthCheck,
      repairHealthIssues: this._onRepairHealthIssues
    }
  };

  static PARTS = {
    main: {
      template: `modules/adventurers-tome/templates/tome.hbs`
    }
  };

  constructor(options = {}) {
    const adaptivePosition = getAdaptiveWindowPosition(getSavedWindowState());
    super({
      ...options,
      position: {
        ...adaptivePosition,
        ...(options.position ?? {})
      }
    });
    this.activeTab = configuredDefaultLanding();
    this.settingsSection = "campaign";
    this.activeSessionId = null;
    this.activeActorId = null;
    this.profileEditing = false;
    this._privateVaultActorId = null;
    this.activeWorldId = null;
    this._selectedShareText = "";
    this.activeQuestId = null;
    this.activeRuleId = null;
    this.activeAccessType = null;
    this.activeAccessId = null;
    this.worldEditing = false;
    this.importMode = "auto";
    this.importText = "";
    this.importSourceName = "";
    this.importPreview = null;
    this.importError = "";
    this.importLastResult = null;
    this.searchQuery = "";
    this.searchFilter = "all";
    this._navigationHistory = [];
    this.activeContextUuid = null;
    this._bulkUpdating = false;
    this._resizeObserver = null;
    this._viewportResizeHandler = null;
    this._searchShortcutHandler = null;
    this._selectionChangeHandler = null;
    this._windowStateTimer = null;
    this._healthReport = null;
    this._quickCaptureSourceRef = "";
    this._notebookEditing = false;
    this._lastCampaignDecision = null;
    this._analysisSourceFilter = "";
  }

  _captureNavigationState() {
    return {
      activeTab: this.activeTab,
      activeSessionId: this.activeSessionId,
      sessionReaderOpen: this._sessionReaderOpen === true,
      activeActorId: this.activeActorId,
      activeWorldId: this.activeWorldId,
      activeQuestId: this.activeQuestId,
      activeRuleId: this.activeRuleId,
      activeAccessType: this.activeAccessType,
      activeAccessId: this.activeAccessId,
      activeContextUuid: this.activeContextUuid,
      analysisSourceFilter: this._analysisSourceFilter
    };
  }

  _pushNavigationState() {
    const state = this._captureNavigationState();
    const last = this._navigationHistory[this._navigationHistory.length - 1];
    if (last && JSON.stringify(last) === JSON.stringify(state)) return;
    this._navigationHistory.push(state);
    if (this._navigationHistory.length > 32) this._navigationHistory.shift();
  }

  _restoreNavigationState(state = {}) {
    this.activeTab = state.activeTab || "home";
    this.activeSessionId = state.activeSessionId || null;
    this._sessionReaderOpen = state.sessionReaderOpen === true;
    this.activeActorId = state.activeActorId || null;
    this.activeWorldId = state.activeWorldId || null;
    this.activeQuestId = state.activeQuestId || null;
    this.activeRuleId = state.activeRuleId || null;
    this.activeAccessType = state.activeAccessType || null;
    this.activeAccessId = state.activeAccessId || null;
    this.activeContextUuid = state.activeContextUuid || null;
    this._analysisSourceFilter = state.analysisSourceFilter || "";
    this.profileEditing = false;
    this._privateVaultActorId = null;
    this.worldEditing = false;
  }

  _fallbackBackState() {
    if (this.activeTab === "questDetail") return { activeTab: "quests" };
    if (this.activeTab === "profile") return { activeTab: "group" };
    if (this.activeTab === "worldProfile") return { activeTab: "world" };
    if (this.activeTab === "ruleDetail") return { activeTab: "rules" };
    if (this.activeTab === "access") return { activeTab: "settings" };
    if (["gmDashboard", "quickCapture", "revealQueue", "postSession", "manual", "campaignToolsOverview", "campaignToolsMemory", "campaignToolsAnalysis", "campaignToolsIndex", "campaignToolsVault", "campaignToolsPeople", "campaignToolsAssistant"].includes(this.activeTab)) return { activeTab: "home" };
    return { activeTab: "home" };
  }

  setPosition(position = {}) {
    const result = super.setPosition(position);
    this._syncResponsiveState();
    if (this.rendered) this._scheduleWindowStateSave();
    return result;
  }

  _scheduleWindowStateSave() {
    if(this._atWindowDocked)return;
    clearTimeout(this._windowStateTimer);
    this._windowStateTimer = setTimeout(() => {
      if (!this.rendered) return;
      const { width, height, left, top } = this.position ?? {};
      if (![width, height, left, top].every((value) => Number.isFinite(Number(value)))) return;
      const payload = JSON.stringify({
        width: Math.round(Number(width)),
        height: Math.round(Number(height)),
        left: Math.round(Number(left)),
        top: Math.round(Number(top))
      });
      if (globalThis.ATTestAI.settings.get(MODULE_ID, "windowState") === payload) return;
      globalThis.ATTestAI.settings.set(MODULE_ID, "windowState", payload).catch((error) => {
        console.warn("Adventurer's Tome | Could not save client window state", error);
      });
    }, 300);
  }

  _syncResponsiveState() {
    if(this._atWindowDocked)return;
    const shell = this.element?.querySelector?.(".at-shell");
    if (!shell) return;
    // ResizeObserver supplies the laid-out size without forcing a second layout
    // after each enhancer has replaced its DOM. Reuse it across view renders.
    const width = this._responsiveSize?.width || this.position?.width || 1280;
    const height = this._responsiveSize?.height || this.position?.height || 800;
    shell.classList.toggle("at-layout-compact", width < 1240);
    shell.classList.toggle("at-layout-narrow", width < 920);
    shell.classList.toggle("at-layout-tiny", width < 720);
    shell.classList.toggle("at-layout-short", height < 760);
  }

  _applyTomeTransparency(value = null) {
    const allowed = [0, 25, 50, 75, 90];
    let transparency = Number(value ?? globalThis.ATTestAI.settings.get(MODULE_ID, "tomeTransparency") ?? 0);
    if (!allowed.includes(transparency)) transparency = 0;

    // Never fade the Application itself. "Transparency" means the Foundry
    // Scene shows through Tome's surfaces while text/controls remain opaque.
    const profiles = {
      0:  { shell: 1.00, header: 1.00, panel: .94, soft: .78, input: .92 },
      25: { shell: .74, header: .86, panel: .84, soft: .68, input: .88 },
      50: { shell: .52, header: .76, panel: .72, soft: .56, input: .82 },
      75: { shell: .30, header: .66, panel: .56, soft: .42, input: .74 },
      90: { shell: .13, header: .54, panel: .38, soft: .28, input: .64 }
    };
    const p = profiles[transparency];
    const shell = this.element?.querySelector?.(".at-shell");
    const content = this.element?.querySelector?.(".window-content");

    if (this.element) {
      this.element.dataset.atTransparency = String(transparency);
      this.element.style.setProperty("--at-glass-alpha", String(p.shell));
      this.element.style.setProperty("--at-header-alpha", String(p.header));
      this.element.style.setProperty("--at-panel-alpha", String(p.panel));
      this.element.style.setProperty("--at-soft-alpha", String(p.soft));
      this.element.style.setProperty("--at-input-alpha", String(p.input));
      // Guard against stale v0.20.1/v0.20.2 inline styles or theme rules.
      this.element.style.setProperty("opacity", "1", "important");
      this.element.style.setProperty("filter", "none", "important");
      if (transparency > 0) {
        this.element.style.setProperty("background", "transparent", "important");
        this.element.style.setProperty("background-image", "none", "important");
      } else {
        this.element.style.removeProperty("background");
        this.element.style.removeProperty("background-image");
      }
    }
    if (content) {
      content.style.setProperty("opacity", "1", "important");
      if (transparency > 0) {
        content.style.setProperty("background", "transparent", "important");
        content.style.setProperty("background-image", "none", "important");
      } else {
        content.style.removeProperty("background");
        content.style.removeProperty("background-image");
      }
    }
    if (shell) {
      shell.dataset.atTransparency = String(transparency);
      shell.style.setProperty("opacity", "1", "important");
    }
    const select = this.element?.querySelector?.("[data-at-transparency-select]");
    if (select && String(select.value) !== String(transparency)) select.value = String(transparency);
  }

  _installWindowChromeControls() {
    const header = this.element?.querySelector?.(".window-header");
    if (!header) return;

    let transparency = header.querySelector("[data-at-transparency-control]");
    if (!transparency) {
      transparency = document.createElement("label");
      transparency.className = "at-window-transparency-control";
      transparency.dataset.atTransparencyControl = "true";
      transparency.title = "See the Foundry Scene through Adventurer's Tome (local to your client)";
      transparency.innerHTML = '<i class="fa-solid fa-circle-half-stroke"></i><select data-at-transparency-select aria-label="Tome transparency"><option value="0">Normal</option><option value="25">25%</option><option value="50">50%</option><option value="75">75%</option><option value="90">90%</option></select>';
      transparency.querySelector("select")?.addEventListener("change", async (event) => {
        const value = Number(event.currentTarget.value || 0);
        await globalThis.ATTestAI.settings.set(MODULE_ID, "tomeTransparency", value);
        this._applyTomeTransparency(value);
      });
    }

    const close = header.querySelector('[data-action="close"], .close');
    if (close) {
      if (!transparency.isConnected) header.insertBefore(transparency, close);
    } else if (!transparency.isConnected) {
      header.appendChild(transparency);
    }

    this._applyTomeTransparency();
    installLauncher();
    globalThis.AdventurersTomeWindowDock?.attach(this);
  }

  _attachResponsiveObserver() {
    this._resizeObserver?.disconnect();
    if (globalThis.ResizeObserver && this.element) {
      this._resizeObserver = new ResizeObserver((entries) => {
        const bounds = entries[0]?.contentRect;
        if (bounds) this._responsiveSize = {width:bounds.width, height:bounds.height};
        this._syncResponsiveState();
        this._scheduleWindowStateSave();
      });
      this._resizeObserver.observe(this.element.querySelector('.at-shell') || this.element);
    }

    if (this._viewportResizeHandler) window.removeEventListener("resize", this._viewportResizeHandler);
    this._viewportResizeHandler = () => {
      if (!this.rendered) return;
      const constrained = getAdaptiveWindowPosition(JSON.stringify(this.position ?? {}));
      this.setPosition(constrained);
    };
    window.addEventListener("resize", this._viewportResizeHandler);
    this._syncResponsiveState();
  }

  _tearDown(options) {
    globalThis.AdventurersTomeWindowDock?.dispose(this);
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    if (this._viewportResizeHandler) window.removeEventListener("resize", this._viewportResizeHandler);
    this._viewportResizeHandler = null;
    if (this._searchShortcutHandler) window.removeEventListener("keydown", this._searchShortcutHandler);
    this._searchShortcutHandler = null;
    if (this._selectionChangeHandler) document.removeEventListener("selectionchange", this._selectionChangeHandler);
    this._selectionChangeHandler = null;
    clearTimeout(this._windowStateTimer);
    clearTimeout(this._searchRenderTimer);
    return super._tearDown(options);
  }

  async _prepareContext(options) {
    const token=globalThis.AdventurersTomeStartup?.begin("tome-render-context");
    const previousReads = tomeContextReads;
    try {
    const context = await super._prepareContext(options);
    const manual = this.activeTab === "manual" ? await loadManual(this._manualLanguage || manualLanguage(), game.user.isGM) : null;
    tomeContextReads = {reads:new Map(),markup:new Map(),markupBytes:0};
    if(this.activeTab==='worldProfile'){
      const entry=game.journal.get(this.activeWorldId);
      if(entry&&isWorldPlayerCharacter(entry,game.actors.contents,game.users.contents)){
        const actor=actorFromWorldUuid(presentationActorUuid(entry));this.activeWorldId=null;
        if(actor&&canViewInTome(actor)){this.activeTab='profile';this.activeActorId=actor.id;}else this.activeTab='group';
      }
    }
    const needs = tomeViewNeeds(this.activeTab);
    const useWorldExplorer = this.activeTab === 'world' && typeof globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.worldSourceExplorer?.mount === 'function';
    if (useWorldExplorer) needs.delete('world');
    const rows = (key, build) => needs.has(key) ? tomeViewRows(this, key, build) : [];
    const measured=(phase,work)=>globalThis.AdventurersTomeStartup?.measure ? globalThis.AdventurersTomeStartup.measure(phase,work) : work();

    const sessions = measured("view-sessions",()=>rows("sessions",()=>sectionEntries("sessions").map((entry) => entryView(entry))));
    const quests = rows("quests",()=>sectionEntries("quests").map((entry) => entryView(entry)));
    const isHome = this.activeTab === "home";
    const compactWorld = this.activeTab === "search";
    const world = needs.has("world") ? measured("view-world", () =>
      tomeViewRows(this, compactWorld ? "worldSearch" : "world", () =>
        sectionEntries("world").map(entry => worldEntryView(entry, {compact: compactWorld})))) : [];
    const homeWorldDocuments = isHome ? measured("view-world", () => sectionEntries("world")) : [];
    const rules = rows("rules",()=>sectionEntries("rules").map((entry) => ({ ...entryView(entry), localSearchText: `${entry.name} ${stripMarkup(journalText(entry))}`.toLowerCase() })));
    const ruleIds = new Set(rules.map((rule) => rule.id));
    const ruleLinkCandidates = (needs.has("rules") ? game.journal.contents : [])
      .filter((entry) => game.user.isGM && !ruleIds.has(entry.id))
      .sort((a,b) => a.name.localeCompare(b.name, game.i18n.lang, {numeric:true}))
      .map((entry) => ({ id: entry.id, name: entry.name }));
    let ruleEntry = this.activeTab === "ruleDetail" && this.activeRuleId ? game.journal.get(this.activeRuleId) : null;
    if (ruleEntry && !canViewInTome(ruleEntry)) ruleEntry = null;
    if (this.activeTab === "ruleDetail" && !ruleEntry) { this.activeTab = "rules"; this.activeRuleId = null; }
    const ruleDetail = ruleEntry ? {
      ...entryView(ruleEntry),
      refKey: `rule:${ruleEntry.id}`,
      body: stripMarkup(journalText(ruleEntry)),
      access: accessView(ruleEntry)
    } : null;

    sessions.sort((a, b) => {
      if (a.sessionNumber != null && b.sessionNumber != null) return a.sessionNumber - b.sessionNumber;
      if (a.sessionNumber != null) return -1;
      if (b.sessionNumber != null) return 1;
      return a.name.localeCompare(b.name, game.i18n.lang, { numeric: true });
    });

    quests.sort((a, b) => {
      if (a.featured !== b.featured) return a.featured ? -1 : 1;
      return a.name.localeCompare(b.name, game.i18n.lang, { numeric: true });
    });

    const activeQuests = quests.filter((quest) => quest.status === "active");
    const questGroups = [
      { id: "active", label: "Active", icon: "fa-compass", entries: quests.filter((quest) => quest.status === "active") },
      { id: "completed", label: "Completed", icon: "fa-circle-check", entries: quests.filter((quest) => quest.status === "completed") },
      { id: "dormant", label: "Dormant", icon: "fa-moon", entries: quests.filter((quest) => quest.status === "dormant") },
      { id: "failed", label: "Failed", icon: "fa-circle-xmark", entries: quests.filter((quest) => quest.status === "failed") }
    ].map((group) => ({ ...group, count: group.entries.length })).filter((group) => group.count);

    const numberedSessions = sessions.filter((session) => session.sessionNumber != null);
    const latestSession = numberedSessions.reduce((latest,session) =>
      !latest || session.sessionNumber >= latest.sessionNumber ? session : latest,null) || sessions.at(-1) || null;
    const selectedSessionBase = sessions.find((session) => session.id === this.activeSessionId) || latestSession || sessions[0] || null;
    if (selectedSessionBase) this.activeSessionId = selectedSessionBase.id;
    const group = measured("view-group",()=>rows("group",()=>getGroupActors()));
    const visibleActors = measured("view-actors",()=>rows("actors",()=>game.actors.contents
      .filter((actor) => canViewInTome(actor))
      .map(actorView)));

    let questEntry = this.activeTab === "questDetail" && this.activeQuestId ? game.journal.get(this.activeQuestId) : null;
    if (questEntry && !canViewInTome(questEntry)) questEntry = null;
    if (this.activeTab === "questDetail" && !questEntry) {
      this.activeTab = "quests";
      this.activeQuestId = null;
    }
    const questBaseView = questEntry ? quests.find((quest) => quest.id === questEntry.id) || entryView(questEntry) : null;
    let questDetail = questBaseView ? questDetailView(questBaseView, sessions, world, visibleActors) : null;

    const background = globalThis.ATTestAI.settings.get(MODULE_ID, "background") || DEFAULT_BACKGROUND;
    const themeId = String(globalThis.ATTestAI.settings.get(MODULE_ID, "theme") || "tome");
    const theme = THEME_DEFS[themeId] || THEME_DEFS.tome;
    const logo = String(globalThis.ATTestAI.settings.get(MODULE_ID, "campaignLogo") || "").trim();
    const nav = getNavConfig();
    const homeLayout = getHomeLayout();
    const sectionBackgrounds = getSectionBackgrounds();
    const defaultLanding = configuredDefaultLanding();
    const settings = {
      campaignTitle: globalThis.ATTestAI.settings.get(MODULE_ID, "campaignTitle"),
      campaignSubtitle: globalThis.ATTestAI.settings.get(MODULE_ID, "campaignSubtitle"),
      background,
      backgroundUrl: resolveFoundryAssetUrl(background),
      logo,
      logoUrl: logo ? resolveFoundryAssetUrl(logo) : "",
      hasLogo: Boolean(logo),
      themeId,
      themeClass: theme.className,
      themeOptions: Object.entries(THEME_DEFS).map(([id, meta]) => ({ id, ...meta, selected: id === themeId })),
      ...homePartyLocationSettings(),
      sessionLabel: globalThis.ATTestAI.settings.get(MODULE_ID, "sessionLabel"),
      welcomeTitle: globalThis.ATTestAI.settings.get(MODULE_ID, "welcomeTitle"),
      welcomeText: globalThis.ATTestAI.settings.get(MODULE_ID, "welcomeText"),
      defaultLanding,
      defaultLandingOptions: [["home", "Home"], ...NAV_SECTION_DEFS.map(([id, label]) => [id, label])].map(([id, label]) => ({ id, label, selected: id === defaultLanding })),
      nav,
      navOptions: NAV_SECTION_DEFS.map(([id, label, icon]) => ({ id, label, icon, visible: nav[id] !== false })),
      homeLayout: homeLayout.map((item) => { const meta = HOME_BLOCK_DEFS.find(([id]) => id === item.id); return { ...item, label: meta?.[1] || item.id, icon: meta?.[2] || "fa-square", sizeOptions: Object.entries(HOME_WIDGET_SIZES).map(([id, label]) => ({ id, label, selected: id === item.size })) }; }),
      homeMode: HOME_MODES[String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeMode") || "dashboard")] ? String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeMode")) : "dashboard",
      homeModeOptions: Object.entries(HOME_MODES).map(([id, meta]) => ({ id, ...meta, selected: id === String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeMode") || "dashboard") })),
      homeHeroLayout: ["classic", "centered", "immersive"].includes(String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroLayout") || "classic")) ? String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroLayout")) : "classic",
      homeHeroHeight: ["standard", "tall", "full"].includes(String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroHeight") || "standard")) ? String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroHeight")) : "standard",
      homeHeroShade: ["soft", "balanced", "strong"].includes(String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroShade") || "balanced")) ? String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroShade")) : "balanced",
      homeHeroFocus: ["left", "center", "right"].includes(String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroFocus") || "center")) ? String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeHeroFocus")) : "center",
      homeShowEnterButton: Boolean(globalThis.ATTestAI.settings.get(MODULE_ID, "homeShowEnterButton")),
      homeEnterTarget: String(globalThis.ATTestAI.settings.get(MODULE_ID, "homeEnterTarget") || "sessions"),
      homeAtGlance: Boolean(globalThis.ATTestAI.settings.get(MODULE_ID, "homeAtGlance")),
      homeSidebarCampaign: Boolean(globalThis.ATTestAI.settings.get(MODULE_ID, "homeSidebarCampaign")),
      homeSidebarQuickLinks: Boolean(globalThis.ATTestAI.settings.get(MODULE_ID, "homeSidebarQuickLinks")),
      groupHomeLimit: Number(globalThis.ATTestAI.settings.get(MODULE_ID, "groupHomeLimit") || 3),
      groupSort: String(globalThis.ATTestAI.settings.get(MODULE_ID, "groupSort") || "manual"),
      groupSortManual: String(globalThis.ATTestAI.settings.get(MODULE_ID, "groupSort") || "manual") === "manual",
      groupSortName: String(globalThis.ATTestAI.settings.get(MODULE_ID, "groupSort") || "manual") === "name",
      defaultQuestStatus: String(globalThis.ATTestAI.settings.get(MODULE_ID, "defaultQuestStatus") || "active"),
      questStatusOptions: QUEST_STATUSES.map((id) => ({ id, label: displayQuestStatus(id), selected: id === String(globalThis.ATTestAI.settings.get(MODULE_ID, "defaultQuestStatus") || "active") })),
      defaultWorldCategory: String(globalThis.ATTestAI.settings.get(MODULE_ID, "defaultWorldCategory") || "lore"),
      worldCategoryOptions: Object.entries(WORLD_CATEGORIES).map(([id, meta]) => ({ id, label: meta.label, selected: id === String(globalThis.ATTestAI.settings.get(MODULE_ID, "defaultWorldCategory") || "lore") })),
      defaultTomeVisibility: defaultTomeVisibility(),
      defaultTomeVisibilityOptions: Object.entries(TOME_VISIBILITY).map(([id, meta]) => ({ id, ...meta, selected: id === defaultTomeVisibility() })),
      defaultTomeDiscovered: defaultTomeDiscovered(),
      sectionBackgrounds,
      sectionBackgroundRows: SECTION_BACKGROUND_KEYS.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), value: sectionBackgrounds[id] || "" })),
      settingsSections: [
        ["campaign", "Campaign Info", "fa-feather-pointed"],
        ["appearance", "Appearance", "fa-palette"],
        ["home", "Home Layout", "fa-table-columns"],
        ["navigation", "Navigation", "fa-compass"],
        ["group", "Group", "fa-users-gear"],
        ["content", "Content Defaults", "fa-sliders"],
        ["permissions", "Permissions", "fa-shield-halved"],
        ["developer", "Developer Tools", "fa-flask-vial"]
      ].map(([id, label, icon]) => ({ id, label, icon, active: this.settingsSection === id }))
    };

    settings.homeHeroLayoutClassic = settings.homeHeroLayout === "classic";
    settings.homeHeroLayoutCentered = settings.homeHeroLayout === "centered";
    settings.homeHeroLayoutImmersive = settings.homeHeroLayout === "immersive";
    settings.homeHeroHeightStandard = settings.homeHeroHeight === "standard";
    settings.homeHeroHeightTall = settings.homeHeroHeight === "tall";
    settings.homeHeroHeightFull = settings.homeHeroHeight === "full";
    settings.homeHeroShadeSoft = settings.homeHeroShade === "soft";
    settings.homeHeroShadeBalanced = settings.homeHeroShade === "balanced";
    settings.homeHeroShadeStrong = settings.homeHeroShade === "strong";
    settings.homeHeroFocusLeft = settings.homeHeroFocus === "left";
    settings.homeHeroFocusCenter = settings.homeHeroFocus === "center";
    settings.homeHeroFocusRight = settings.homeHeroFocus === "right";
    settings.homeModeDashboard = settings.homeMode === "dashboard";
    settings.homeModeMinimal = settings.homeMode === "minimal";
    settings.homeModeCustom = settings.homeMode === "custom";
    settings.homeModeClass = `at-home-mode-${settings.homeMode}`;
    settings.homeHeroLayoutClass = `at-home-hero-${settings.homeHeroLayout}`;
    settings.homeHeroHeightClass = `at-home-height-${settings.homeHeroHeight}`;
    settings.homeHeroShadeClass = `at-home-shade-${settings.homeHeroShade}`;
    settings.homeHeroFocusClass = `at-home-focus-${settings.homeHeroFocus}`;
    settings.homeAtGlanceEffective = settings.homeAtGlance && !settings.homeModeMinimal;
    settings.homeShowEnterButtonEffective = settings.homeShowEnterButton || settings.homeModeMinimal;
    const enterTargetMeta = [["sessions","Sessions"],["quests","Quests"],["group","Group"],["world","World"],["rules","Rules"],["search","Search"]];
    if (!settings.nav[settings.homeEnterTarget]) settings.homeEnterTarget = enterTargetMeta.find(([id]) => settings.nav[id])?.[0] || "home";
    settings.homeEnterTargetOptions = enterTargetMeta.map(([id,label]) => ({ id, label, selected: id === settings.homeEnterTarget, disabled: settings.nav[id] === false }));

    const legacyIds = new Set(needs.has("settings") ? getLegacyGroupActorIds() : []);
    const actorOptions = (needs.has("settings") ? game.actors.contents : [])
      .filter((actor) => game.user.isGM || canViewInTome(actor))
      .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true }))
      .map((actor) => ({
        ...actorView(actor),
        selected: actorIsGroupMember(actor, legacyIds)
      }));

    let profileActor = this.activeTab === "profile" && this.activeActorId ? game.actors.get(this.activeActorId) : null;
    if (profileActor && !canViewInTome(profileActor)) profileActor = null;
    if (this.activeTab === "profile" && !profileActor) {
      this.activeTab = "group";
      this.profileEditing = false;
    }

    const relationCandidates = (profileActor ? game.actors.contents : [])
      .filter((actor) => canViewInTome(actor) && actor.id !== profileActor?.id)
      .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true }));

    let profileView = null;
    let profileEditor = null;
    if (profileActor) {
      const profile = getActorProfile(profileActor);
      const base = actorView(profileActor);
      const manualRelations = profile.relations
        .map((relation) => {
          const target = game.actors.get(relation.actorId);
          const destination=readableRelationTarget(target,{user:game.user,users:game.users.contents,journals:game.journal.contents,canView:canViewInTome});
          if (!destination) return null;
          return {
            ...relation,
            semantic:false,
            authority:"tome-extension",
            targetUuid:String(target.uuid || "").trim(),
            targetIdentity:target.uuid ? `uuid:${target.uuid}` : `actor:${target.id}`,
            action:destination.action,
            actorId:destination.actorId,
            journalId:destination.journalId,
            sourceBadge:"",
            target: destination.document.documentName==='Actor'?actorView(destination.document):worldEntryView(destination.document)
          };
        })
        .filter(Boolean);

      const semanticRelations = contextualSemanticRelationsForActor(profileActor);
      const relations = convergeContextualRelations(manualRelations, semanticRelations);
      const genesys = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.genesys;
      const genesysRelations = this.profileEditing ? [] : await genesys?.listRelationships(profileActor.uuid) ?? [];

      const firstSession = profile.firstSessionId ? game.journal.get(profile.firstSessionId) : null;
      const actorCampaignSessions = linkedSessionsForTarget(profileActor, base, sessions, "actors", ["Characters", "Character", "People", "Personer", "Companions", "Följeslagare"]);
      const actorText = actorProfileText(profileActor);
      const actorCampaignQuests = quests.filter((quest) => {
        const questEntry = game.journal.get(quest.id);
        return getTomeLinks(questEntry).actors.includes(profileActor.id) || textMentionsName(journalText(questEntry), profileActor.name) || textMentionsName(actorText, quest.name);
      });
      const profileActorLinks = getTomeLinks(profileActor);
      const actorCampaignWorld = world.filter((worldView) => {
        const worldEntry = game.journal.get(worldView.id);
        const worldLinks = getTomeLinks(worldEntry);
        const explicitlyLinked = worldLinks.actors.includes(profileActor.id)
          || profileActorLinks.world.includes(worldEntry.id);

        // Semantic Contact projections are relationship presentation, not fuzzy
        // Campaign Links. They appear here only when the GM explicitly links
        // the Contact and Actor in Tome.
        if (isAutomaticSemanticContactProjection(worldEntry)) return explicitlyLinked;

        return explicitlyLinked
          || textMentionsName(worldProfileText(worldEntry), profileActor.name)
          || textMentionsName(actorText, worldView.name);
      });
      const incomingRelations = game.actors.contents
        .filter((candidate) => candidate.id !== profileActor.id && canViewInTome(candidate))
        .map((candidate) => {
          const relation = getActorProfile(candidate)?.relations?.find((item) => item.actorId === profileActor.id);
          return relation ? { ...relation, source: actorView(candidate) } : null;
        }).filter(Boolean);
      profileView = {
        ...base,
        intelligence:globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.entityIntelligence?.profile?.(profileActor.uuid),
        biography: profile.biography,
        privateBiography: privateGapProfile(profileActor),
        motto: profile.motto,
        firstSession: canViewInTome(firstSession) ? entryView(firstSession) : (actorCampaignSessions[0] || null),
        facts: profile.facts,
        relations,
        genesysRelations,
        incomingRelations,
        campaignSessions: actorCampaignSessions,
        campaignQuests: actorCampaignQuests,
        campaignWorld: actorCampaignWorld,
        customLinks: profile.customLinks,
        hasCustomLinks: profile.customLinks.length > 0,
        hasCampaignLinks: Boolean(actorCampaignSessions.length || actorCampaignQuests.length || actorCampaignWorld.length || incomingRelations.length)
      };

      const relationRows = profile.relations.map((relation) => ({
        ...relation,
        options: relationCandidates.map((candidate) => ({
          id: candidate.id,
          name: candidate.name,
          selected: candidate.id === relation.actorId
        }))
      }));

      if (!relationRows.length) {
        relationRows.push({
          actorId: "",
          label: "",
          note: "",
          options: relationCandidates.map((candidate) => ({ id: candidate.id, name: candidate.name, selected: false }))
        });
      }

      profileEditor = {
        actorId: profileActor.id,
        name: profileActor.name,
        actorImg: profileActor.img || "icons/svg/mystery-man.svg",
        title: profile.title,
        subtitle: profile.subtitle,
        summary: profile.summary,
        biography: profile.biography,
        heroImage: profile.heroImage,
        motto: profile.motto,
        firstSessionId: profile.firstSessionId,
        sessionOptions: sessions.map((session) => ({ ...session, selected: session.id === profile.firstSessionId })),
        previewImage: profile.heroImage || profileActor.img || "icons/svg/mystery-man.svg",
        facts: profile.facts.length ? profile.facts : [{ label: "", value: "" }],
        relations: relationRows,
        customLinks: profile.customLinks.length ? profile.customLinks : [{ label: "", icon: "fa-link", target: "" }]
      };
    }


    let worldEntry = this.activeTab === "worldProfile" && this.activeWorldId ? game.journal.get(this.activeWorldId) : null;
    if (worldEntry && !canViewInTome(worldEntry)) worldEntry = null;
    if (this.activeTab === "worldProfile" && !worldEntry) {
      this.activeTab = "world";
      this.worldEditing = false;
    }

    let worldProfileView = null;
    let worldProfileEditor = null;
    if (worldEntry) {
      const profile = getWorldProfile(worldEntry);
      const view = worldEntryView(worldEntry);
      const worldCampaignSessions = explicitSessionsForTarget(worldEntry, view, sessions, "world");
      const worldCampaignQuests = explicitQuestsForWorldTarget(worldEntry, view, quests);
      const worldCampaignActors = explicitActorsForWorldTarget(worldEntry, view, visibleActors);

      const suggestedWorldCampaignSessions = suggestedSessionsForWorldTarget(
        worldEntry,
        view,
        sessions,
        worldCampaignSessions,
        ["World", "World Updates", "NPC", "NPCs", "Locations", "Places", "Platser", "Factions", "Fraktioner", "Items", "Föremål", "Lore"]
      );
      const suggestedWorldCampaignQuests = suggestedQuestsForWorldTarget(worldEntry, view, quests, worldCampaignQuests);
      const suggestedWorldCampaignActors = suggestedActorsForWorldTarget(worldEntry, view, visibleActors, worldCampaignActors);
      const suggestedCampaignMentions = reconcileSuggestedCollections([
        suggestedWorldCampaignSessions,
        suggestedWorldCampaignQuests,
        suggestedWorldCampaignActors
      ], worldEntry.uuid).slice(0, 20);
      const mentionHistory = campaignMentionHistoryForWorld(worldEntry, profile);
      const linkedActor = resolveWorldActor(worldEntry, profile);
      const linkedActorVisible = Boolean(linkedActor && canViewInTome(linkedActor));
      const linkedActorInferred = Boolean(linkedActor && !profile.actorId);
      worldProfileView = {
        ...view,
        gapWorld: Boolean(globalThis.ATTestAI.flags(worldEntry).getFlag(MODULE_ID, "gapWorld")),
        isLocation: view.category === "location",
        intelligence:globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.entityIntelligence?.profile?.(worldEntry.uuid),
        journalId: worldEntry.id,
        linkedActor: linkedActorVisible ? actorView(linkedActor) : null,
        hasLinkedActor: linkedActorVisible,
        privateBiography: linkedActorVisible ? privateGapProfile(linkedActor) : [],
        linkedActorInferred,
        syncPageName: getWorldSyncPage(worldEntry, profile)?.name || "",
        syncedToJournal: Boolean(getWorldSyncPage(worldEntry, profile)),
        campaignSessions: worldCampaignSessions,
        campaignQuests: worldCampaignQuests,
        campaignActors: worldCampaignActors,
        firstSession: worldCampaignSessions[0] || null,
        lastSession: worldCampaignSessions.length ? worldCampaignSessions[worldCampaignSessions.length - 1] : null,
        hasCampaignLinks: Boolean(worldCampaignSessions.length || worldCampaignQuests.length || worldCampaignActors.length),
        suggestedCampaignMentions,
        suggestedCampaignCount:suggestedCampaignMentions.length,
        hasSuggestedCampaignMentions:suggestedCampaignMentions.length > 0,
        mentionHistory:mentionHistory.rows,
        recentMentionHistory:mentionHistory.recentRows,
        olderMentionHistory:mentionHistory.olderRows,
        mentionCount:mentionHistory.count,
        activeMentionCount:mentionHistory.activeCount,
        historicalMentionCount:mentionHistory.historicalCount,
        hasMentionHistory:mentionHistory.rows.length > 0,
        hasExtendedMentionHistory:mentionHistory.hasExtended,
        firstMention:mentionHistory.first,
        lastMention:mentionHistory.last
      };
      worldProfileEditor = {
        journalId: worldEntry.id,
        name: worldEntry.name,
        journalImg: worldEntry.img || "icons/svg/book.svg",
        category: profile.category,
        categories: Object.entries(WORLD_CATEGORIES).map(([id, meta]) => ({ id, label: meta.label, selected: id === profile.category })),
        subtitle: profile.subtitle,
        summary: profile.summary,
        body: profile.body,
        heroImage: profile.heroImage,
        actorId: profile.actorId || linkedActor?.id || "",
        actorOptions: game.actors.contents.slice().sort((a,b) => a.name.localeCompare(b.name, game.i18n.lang, {numeric:true})).map((actor) => ({ id: actor.id, name: actor.name, selected: actor.id === (profile.actorId || linkedActor?.id || "") })),
        syncedToJournal: Boolean(getWorldSyncPage(worldEntry, profile)),
        previewImage: profile.heroImage || worldEntry.img || "icons/svg/book.svg",
        facts: profile.facts.length ? profile.facts : [{ label: "", value: "" }]
      };
    }

    const worldGroups = Object.entries(WORLD_CATEGORIES).map(([id, meta]) => ({
      id,
      label: meta.label,
      icon: meta.icon,
      entries: world.filter((entry) => entry.category === id)
    })).filter((group) => group.entries.length);

    const sessionRows = sessions.map((session) => ({ ...session, selected: session.id === selectedSessionBase?.id, localSearchText: `${session.name} ${session.summary || ""} ${session.bodyPreview || ""}`.toLowerCase() }));
    let selectedSession = needs.has("sessionDetail") && selectedSessionBase ? sessionDetailView(selectedSessionBase, quests, world, visibleActors) : null;

    const demo = needs.has("settings") || this.activeTab === "import" ? getDemoSummary() : null;

    const importState = {
      mode: this.importMode,
      text: this.importText,
      sourceName: this.importSourceName,
      error: this.importError,
      preview: this.importPreview,
      lastResult: this.importLastResult,
      modes: Object.entries(IMPORT_MODES).map(([id, label]) => ({ id, label, selected: id === this.importMode })),
      history: this.activeTab === "import" ? getImportHistoryView() : [],
      hasUndo: this.activeTab === "import" && Boolean(getLastImportUndo()?.transactionId)
    };

    const favoriteRefs = getFavoriteRefs();
    const favoriteSet = new Set(favoriteRefs);
    const recentRefs = getRecentRefs();

    const searchEntry = (item, { refType, filterKey, category, icon, action, actor = false, meta = "", img = null }) => {
      const refKey = `${refType}:${item.id}`;
      const summary = truncate(item.summary || item.listSummary || item.displayRole || item.subtitle || "", 240);
      const searchText = [item.name, item.displayTitle, category, meta, summary, item.subtitle, item.statusLabel, item.displayRole]
        .filter(Boolean).join(" ").toLowerCase();
      return {
        ...item,
        refKey,
        filterKey,
        category,
        icon,
        action,
        actor,
        meta,
        img: img || item.img || null,
        summary,
        searchText,
        isFavorite: favoriteSet.has(refKey)
      };
    };

    const searchRows = {
      session: item => searchEntry(item, {refType: "session", filterKey: "session", category: "Session", icon: "fa-book-open", action: "selectSession", meta: item.sessionNumber != null ? `Session ${item.sessionNumber}` : "Chronicle"}),
      quest: item => searchEntry(item, {refType: "quest", filterKey: "quest", category: "Quest", icon: "fa-diamond", action: "openQuestDetail", meta: item.statusLabel || "Quest"}),
      world: item => searchEntry(item, {refType: "world", filterKey: item.category || "lore", category: item.categoryLabel || "World", icon: item.icon || "fa-earth-europe", action: "openWorldProfile", meta: item.subtitle || item.categoryLabel || "World"}),
      rule: item => searchEntry(item, {refType: "rule", filterKey: "rule", category: "Rule", icon: "fa-scroll", action: "openRuleDetail", meta: "Reference"}),
      actor: item => searchEntry(item, {refType: "actor", filterKey: "character", category: "Character", icon: "fa-user", action: "openProfile", actor: true, meta: item.displayRole, img: item.img})
    };
    const searchEntries = needs.has("search") ? [
      ...sessions.map(searchRows.session), ...quests.map(searchRows.quest),
      ...world.map(searchRows.world), ...rules.map(searchRows.rule), ...group.map(searchRows.actor)
    ] : [];

    const searchNeedle = String(this.searchQuery || '').trim().toLowerCase();
    const matchingSearchEntries = searchEntries.filter(row => (!searchNeedle || row.searchText.includes(searchNeedle)) && (this.searchFilter === 'all' || row.filterKey === this.searchFilter));
    const displayedSearchEntries = this.activeTab === 'search' ? matchingSearchEntries.slice(0, this._searchLimit || 60) : searchEntries;
    this._tomeSearchRows = searchEntries;
    const searchFilterDefs = [
      ["all", "All", "fa-layer-group"],
      ["session", "Sessions", "fa-book-open"],
      ["quest", "Quests", "fa-diamond"],
      ["character", "Characters", "fa-user"],
      ["npc", "NPCs", "fa-user-group"],
      ["location", "Locations", "fa-location-dot"],
      ["faction", "Factions", "fa-flag"],
      ["item", "Items", "fa-gem"],
      ["lore", "Lore", "fa-book"],
      ["rule", "Rules", "fa-scroll"]
    ];
    const searchFilters = searchFilterDefs.map(([key, label, icon]) => ({
      key,
      label,
      icon,
      count: key === "all" ? searchEntries.length : searchEntries.filter((entry) => entry.filterKey === key).length,
      active: key === this.searchFilter
    })).filter((filter) => filter.key === "all" || filter.count > 0);

    const campaignMemorySearch = game.user.isGM && (needs.has("memory") || needs.has("analysis")) ? measured("view-memory",()=>campaignMemorySearchView()) : null;
    const campaignAnalysisAll = game.user.isGM && needs.has("analysis") ? measured("view-analysis",()=>campaignAnalysisView(campaignMemorySearch,"",{details:this.activeTab==="campaignToolsAnalysis"&&!this._analysisSourceFilter})) : null;
    const campaignAnalysis = game.user.isGM && this.activeTab === "campaignToolsAnalysis" && this._analysisSourceFilter
      ? campaignAnalysisView(campaignMemorySearch, this._analysisSourceFilter)
      : campaignAnalysisAll;
    const relationshipApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignRelationshipEvidence;
    const relationshipReview = game.user.isGM && needs.has("relationships") ? relationshipApi?.review?.(this.activeTab === "campaignToolsAnalysis" ? this._analysisSourceFilter || "" : "") || [] : [];

    const byRefKey = new Map(searchEntries.map((entry) => [entry.refKey, entry]));
    const showHomeFavorites = isHome && !settings.homeModeMinimal &&
      settings.homeLayout.some(item => item.id === "favorites" && item.visible !== false);
    const favoriteEntries = (isHome && !showHomeFavorites ? [] : favoriteRefs).map(ref => {
      if (!isHome) return byRefKey.get(ref);
      const parsed = parseTomeRefKey(ref);
      if (!parsed) return null;
      const {type, id} = parsed;
      const collections = {session: sessions, quest: quests, actor: group};
      if (Object.hasOwn(collections, type)) {
        const item = collections[type].find(row => row.id === id);
        return item ? searchRows[type](item) : null;
      }
      if (type !== "world" && type !== "rule") return null;
      const entry = game.journal.get(id);
      if (!entry || !journalVisibleInSection(entry, type === "rule" ? "rules" : "world")) return null;
      return searchRows[type](type === "world" ? worldEntryView(entry, {compact: true}) :
        entryView(entry, {}, {includeAccess: false}));
    }).filter(Boolean);
    const recentEntries = recentRefs.map((ref) => byRefKey.get(ref)).filter(Boolean).slice(0, 8);

    if (selectedSession) {
      const sourceUuid = `JournalEntry.${selectedSession.id}`;
      const pending = (campaignAnalysisAll?.attention?.filter?.((row) => String(row.sourceUuid || "") === sourceUuid).length || 0)
        + (game.user.isGM ? relationshipApi?.review?.(sourceUuid).length || 0 : 0);
      const travelLog = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.travelPlanner?.logRows(selectedSession.id) || [];
      selectedSession = { ...selectedSession, refKey: `session:${selectedSession.id}`, isFavorite: favoriteSet.has(`session:${selectedSession.id}`), gmReviewCount:pending, gmReviewSourceUuid:sourceUuid, travelLog };
    }
    if (questDetail) {
      const sourceUuid = `JournalEntry.${questDetail.id}`;
      const pending = (campaignAnalysisAll?.attention?.filter?.((row) => String(row.sourceUuid || "") === sourceUuid).length || 0)
        + (game.user.isGM ? relationshipApi?.review?.(sourceUuid).length || 0 : 0);
      const statusOptions = QUEST_STATUSES.map(id => ({id, label: displayQuestStatus(id), selected: id === questDetail.status}));
      questDetail = { ...questDetail, statusOptions, refKey: `quest:${questDetail.id}`, isFavorite: favoriteSet.has(`quest:${questDetail.id}`), gmReviewCount:pending, gmReviewSourceUuid:sourceUuid };
    }
    if (profileView) profileView = { ...profileView, refKey: `actor:${profileView.id}`, isFavorite: favoriteSet.has(`actor:${profileView.id}`) };
    if (worldProfileView) worldProfileView = { ...worldProfileView, refKey: `world:${worldProfileView.id}`, isFavorite: favoriteSet.has(`world:${worldProfileView.id}`) };
    const intelligenceApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.entityIntelligence;
    if (selectedSession && this.activeTab === "sessions") selectedSession.intelligence = intelligenceApi?.profile?.(`JournalEntry.${selectedSession.id}`);
    if (questDetail && this.activeTab === "questDetail") questDetail.intelligence = intelligenceApi?.profile?.(`JournalEntry.${questDetail.id}`);
    const entityContext = this.activeTab === "entityContext" ? intelligenceApi?.profile?.(this.activeContextUuid) : null;

    const groupHomeLimit = clamp(Number(settings.groupHomeLimit || 3), 1, 8);
    const homeGroup = group.slice(0, groupHomeLimit);
    const homeBlocks = (settings.homeModeMinimal ? [] : settings.homeLayout)
      .filter((item) => item.visible !== false)
      .filter((item) => item.id !== "gmTools" || game.user.isGM)
      .map((item) => ({
        ...item,
        sizeClass: `at-home-widget-${HOME_WIDGET_SIZES[item.size] ? item.size : "normal"}`,
        isLatestSession: item.id === "latestSession",
        isActiveQuests: item.id === "activeQuests",
        isGroup: item.id === "group",
        isRecentWorld: item.id === "recentWorld",
        isCampaignSnapshot: item.id === "campaignSnapshot",
        isFavorites: item.id === "favorites",
        isGmTools: item.id === "gmTools"
      }));
    settings.homeCardsVisible = homeBlocks.length > 0;
    const homeSidebarVisible = !settings.homeModeMinimal && Boolean(settings.homeSidebarCampaign || settings.homeSidebarQuickLinks || game.user.isGM);

    const revealQueue = game.user.isGM && needs.has("reveal") ? buildRevealQueueView() : { queued: [], recent: [], queuedCount: 0, recentCount: 0 };
    const gmDashboard = game.user.isGM && needs.has("dashboard") ? measured("view-dashboard",()=>buildNextSessionDashboard(sessions, quests, world, group)) : null;
    const postSession = game.user.isGM && needs.has("post") ? measured("view-post-session",()=>buildPostSessionAssistant(sessions, quests)) : null;
    const quickCaptureCurrent = (() => {
      if (!game.user.isGM || !needs.has("capture") || !this._quickCaptureSourceRef) return null;
      const meta = tomeRefMeta(this._quickCaptureSourceRef);
      return meta ? { ...meta, targetValue: this._quickCaptureSourceRef } : null;
    })();
    const notebook = game.user.isGM && needs.has("notebook") ? measured("view-notebook",()=>buildGmNotebookRows({overview: this.activeTab === "campaignToolsOverview"}))
      : { rows: [], nextSession: 1, stats: {} };
    const quickCapture = game.user.isGM && needs.has("capture") ? {
      nextSession: notebook.nextSession,
      current: quickCaptureCurrent,
      typeOptions: Object.entries(GM_NOTE_TYPES).map(([id, meta]) => ({ id, ...meta, selected: id === "reminder" }))
    } : null;

    const accessRows = game.user.isGM && needs.has("settings") ? [
      ...sessions.map((item) => ({ documentType: "journal", id: item.id, name: item.name, category: "Session", icon: "fa-book-open", access: accessView(game.journal.get(item.id)) })),
      ...quests.map((item) => ({ documentType: "journal", id: item.id, name: item.name, category: "Quest", icon: "fa-diamond", access: accessView(game.journal.get(item.id)) })),
      ...world.map((item) => ({ documentType: "journal", id: item.id, name: item.name, category: item.categoryLabel || "World", icon: item.icon || "fa-earth-europe", access: accessView(game.journal.get(item.id)) })),
      ...rules.map((item) => ({ documentType: "journal", id: item.id, name: item.name, category: "Rule", icon: "fa-scroll", access: accessView(game.journal.get(item.id)) })),
      ...group.map((item) => ({ documentType: "actor", id: item.id, name: item.name, category: "Character", icon: "fa-user", access: accessView(game.actors.get(item.id)) }))
    ].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name, game.i18n.lang, { numeric: true })) : [];
    settings.accessRows = accessRows;
    settings.healthReport = this._healthReport;
    settings.gmNotebook = notebook;

    let accessEditor = null;
    if (game.user.isGM && this.activeTab === "access" && this.activeAccessType && this.activeAccessId) {
      const document = this.activeAccessType === "actor" ? game.actors.get(this.activeAccessId) : game.journal.get(this.activeAccessId);
      if (document) {
        const access = accessView(document);
        const inferred = this.activeAccessType === "actor" ? "Character" : (inferJournalRefKey(document).split(":")[0] || "Journal");
        accessEditor = {
          id: document.id,
          documentType: this.activeAccessType,
          name: document.name,
          kind: inferred ? inferred[0].toUpperCase() + inferred.slice(1) : "Document",
          ...access,
          foundryOwnershipOptions: [
            [CONST.DOCUMENT_OWNERSHIP_LEVELS?.NONE ?? 0, "None"],
            [CONST.DOCUMENT_OWNERSHIP_LEVELS?.LIMITED ?? 1, "Limited"],
            [CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2, "Observer"],
            [CONST.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3, "Owner"]
          ].map(([value,label]) => ({ value, label, selected: Number(document.ownership?.default ?? 0) === Number(value) }))
        };
      } else {
        this.activeTab = "settings";
        this.activeAccessType = null;
        this.activeAccessId = null;
      }
    }

    return foundry.utils.mergeObject(context, {
      activeTab: this.activeTab,
      isHome: this.activeTab === "home",
      isSessions: this.activeTab === "sessions",
      sessionReaderOpen: this._sessionReaderOpen === true && Boolean(selectedSession),
      isQuests: this.activeTab === "quests",
      isQuestNavActive: this.activeTab === "quests" || this.activeTab === "questDetail",
      isQuestDetail: this.activeTab === "questDetail" && Boolean(questDetail),
      isGroup: this.activeTab === "group",
      isGroupNavActive: this.activeTab === "group" || this.activeTab === "profile",
      isWorld: this.activeTab === "world",
      useWorldExplorer,
      isWorldNavActive: this.activeTab === "world" || this.activeTab === "worldProfile",
      isWorldProfile: this.activeTab === "worldProfile" && Boolean(worldProfileView),
      isWorldProfileEditing: this.activeTab === "worldProfile" && Boolean(worldProfileView) && this.worldEditing && game.user.isGM,
      isRules: this.activeTab === "rules",
      isRulesNavActive: this.activeTab === "rules" || this.activeTab === "ruleDetail",
      isRuleDetail: this.activeTab === "ruleDetail" && Boolean(ruleDetail),
      isSearch: this.activeTab === "search",
      isMyChronicle: this.activeTab === "myChronicle" && !game.user.isGM,
      isPlayerSignals: this.activeTab === "campaignToolsSignals" && game.user.isGM,
      canUseAdventures: game.user.isGM && game.system.id === "genesys-vtt",
      hasRc14Library: game.user.isGM && game.system.id === "genesys-vtt" && this.activeTab === "campaignToolsAdventures" &&
        (await import("./gap-rc14-archive.mjs")).rc14ActiveArchives().length > 0,
      isCampaignToolsAdventures: game.user.isGM && game.system.id === "genesys-vtt" && this.activeTab === "campaignToolsAdventures",
      adventureWorkspace: game.user.isGM && game.system.id === "genesys-vtt" && this.activeTab === "campaignToolsAdventures"
        ? (await import("./gap-workspace.mjs")).readAdventureWorkspace(game, this.activeAdventureEncounterId, undefined,
          globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault) : null,
      isCampaignToolsNavActive: game.user.isGM && (this.activeTab === "campaignToolsAdventures" && game.system.id === "genesys-vtt" || ["campaignToolsOverview", "campaignToolsMemory", "campaignToolsAnalysis", "campaignToolsIndex", "campaignToolsVault", "campaignToolsPeople", "campaignToolsAssistant", "campaignToolsSignals", "gmDashboard", "quickCapture", "revealQueue", "postSession"].includes(this.activeTab)),
      isCampaignToolsPage: game.user.isGM && (this.activeTab === "campaignToolsAdventures" && game.system.id === "genesys-vtt" || ["campaignToolsOverview", "campaignToolsMemory", "campaignToolsAnalysis", "campaignToolsIndex", "campaignToolsVault", "campaignToolsPeople", "campaignToolsAssistant"].includes(this.activeTab)),
      isCampaignToolsOverview: game.user.isGM && this.activeTab === "campaignToolsOverview",
      isCampaignToolsMemory: game.user.isGM && this.activeTab === "campaignToolsMemory",
      isCampaignToolsIndex: game.user.isGM && this.activeTab === "campaignToolsIndex",
      isCampaignToolsAnalysis: game.user.isGM && this.activeTab === "campaignToolsAnalysis",
      isCampaignToolsVault: game.user.isGM && this.activeTab === "campaignToolsVault",
      isCampaignToolsPeople: game.user.isGM && this.activeTab === "campaignToolsPeople",
      isCampaignToolsAssistant: game.user.isGM && this.activeTab === "campaignToolsAssistant",
      isCampaignToolsAssistantNavActive: game.user.isGM && ["campaignToolsAssistant", "gmDashboard", "quickCapture", "revealQueue", "postSession"].includes(this.activeTab),
      isManual: this.activeTab === "manual",
      manual,
      isImport: this.activeTab === "import" && game.user.isGM,
      isExport: this.activeTab === "export" && game.user.isGM,
      isGmDashboard: this.activeTab === "gmDashboard" && game.user.isGM,
      isQuickCapture: this.activeTab === "quickCapture" && game.user.isGM,
      isRevealQueue: this.activeTab === "revealQueue" && game.user.isGM,
      isPostSession: this.activeTab === "postSession" && game.user.isGM,
      isSettings: this.activeTab === "settings",
      isAccess: this.activeTab === "access" && Boolean(accessEditor) && game.user.isGM,
      accessEditor,
      isProfile: this.activeTab === "profile" && Boolean(profileView),
      isProfileEditing: this.activeTab === "profile" && Boolean(profileView) && this.profileEditing && game.user.isGM,
      isPrivateVaultMode: game.user.isGM && this.activeTab === "profile" && Boolean(profileView) && this.profileEditing && this._privateVaultActorId === profileView.id,
      isGM: game.user.isGM,
      diceSettingsLabel: game.i18n?.localize?.("AT.DiceTable.Settings") || "Dice Settings",
      settings,
      profileView,
      profileEditor,
      worldProfileView,
      worldProfileEditor,
      worldGroups,
      sessions: sessionRows,
      selectedSession,
      entityContext,
      questDetail,
      quests,
      activeQuests,
      questGroups: questGroups.map((group) => ({ ...group, entries: group.entries.map((entry) => ({ ...entry, localSearchText: `${entry.name} ${entry.summary || ""} ${entry.statusLabel || ""}`.toLowerCase() })) })),
      homeQuests: activeQuests.slice(0, 3),
      latestSession,
      latestSessionDisplay: latestSession?.sessionNumber ?? latestSession?.displayTitle ?? "—",
      world,
      homeWorld: homeBlocks.some(block => block.isRecentWorld)
        ? homeWorldDocuments.slice(0, 3).map(entry => worldEntryView(entry, {compact: true})) : [],
      homeBlocks,
      homeSidebarVisible,
      rules,
      ruleLinkCandidates,
      ruleDetail,
      group,
      homeGroup,
      actorOptions,
      searchEntries:displayedSearchEntries,
      campaignMemorySearch,
      ignoredReviewQuestions:this.activeTab === "campaignToolsMemory" && game.user.isGM
        ? globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning?.neverAskRules?.() : [],
      campaignAnalysis,
      campaignAnalysisAll,
      relationshipReview,
      analysisSourceFilter:this._analysisSourceFilter,
      lastCampaignDecision:game.user.isGM && this.activeTab === "campaignToolsAnalysis" ? (this._lastCampaignDecision || globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning?.decisionHistory?.().find(row=>!row.undone)) : null,
      searchState: {
        query: this.searchQuery,
        filter: this.searchFilter,
        filters: searchFilters,
        favorites: favoriteEntries,
        recent: recentEntries,
        hasFavorites: favoriteEntries.length > 0,
        hasRecent: recentEntries.length > 0,
        total: this.activeTab === 'search' ? matchingSearchEntries.length : searchEntries.length,
        shown: displayedSearchEntries.length,
        hasMore: this.activeTab === 'search' && displayedSearchEntries.length < matchingSearchEntries.length
      },
      canGoBack: this._navigationHistory.length > 0,
      demo,
      importState,
      gmDashboard,
      quickCapture,
      revealQueue,
      postSession,
      exportState: game.user.isGM && needs.has("export") ? {
        portable: { sessions: sessions.length, quests: quests.length, world: world.length },
        playerSafe: {
          sessions: game.journal.contents.filter((entry) => inferJournalRefKey(entry).startsWith("session:") && isPlayerSafeExportDocument(entry)).length,
          quests: game.journal.contents.filter((entry) => inferJournalRefKey(entry).startsWith("quest:") && isPlayerSafeExportDocument(entry)).length,
          world: game.journal.contents.filter((entry) => inferJournalRefKey(entry).startsWith("world:") && isPlayerSafeExportDocument(entry)).length
        },
        backup: { actors: game.actors.contents.filter((actor) => actor.flags?.[MODULE_ID]).length, journals: game.journal.contents.filter((entry) => entry.flags?.[MODULE_ID] || inferJournalRefKey(entry)).length }
      } : null,
      stats: {
        activeQuests: activeQuests.length,
        group: group.length,
        world: isHome ? homeWorldDocuments.length : world.length,
        sessions: sessions.length
      }
    }, { inplace: false });
    } finally {tomeContextReads=previousReads;globalThis.AdventurersTomeStartup?.end(token);}
  }

  async _renderHTML(context, options) {
    const token=globalThis.AdventurersTomeStartup?.begin("tome-render-html");
    try {
    const html = await super._renderHTML(context, options);
    const continuity=globalThis.AdventurersTomeViewContinuity;
    continuity?.rememberRegions(html.main);
    this._renderedViewMarkup=continuity?.viewMarkup(html.main);
    globalThis.AdventurersTomeSessionLayout?.capture(this.element);
    const route = JSON.stringify({...this._captureNavigationState(), profileEditing:this.profileEditing, worldEditing:this.worldEditing});
    this._viewContinuity = route === this._renderedContinuityRoute
      ? globalThis.AdventurersTomeViewContinuity?.capture(this.element,
        this._lastCampaignDecision ? `${this._lastCampaignDecision.sourceUuid}|${this._lastCampaignDecision.text}` : '',this._lastCampaignDecision?.label) : null;
    if(route !== this._renderedContinuityRoute)globalThis.AdventurersTomeViewContinuity?.cancel(this.element);
    this._renderedContinuityRoute = route;
    return html;
    } finally {globalThis.AdventurersTomeStartup?.end(token);}
  }

  async _refreshIndexRegions({checkView=false} = {}) {
    const shell=this.element?.querySelector('.at-shell');
    const continuity=globalThis.AdventurersTomeViewContinuity;
    if(!continuity||!shell||(!checkView&&!shell.querySelector('[data-at-index-region]')))return;
    if(this._atWindowDocked){
      if(checkView)this._atDockRefreshPending=true;
      else this._atDockIndexRefreshPending=true;
      return;
    }
    const options={parts:['main']};
    const route=this._renderedContinuityRoute;
    const refreshId=this._indexRefreshId=(this._indexRefreshId||0)+1;
    const viewer=`${game.world?.id}|${game.user?.id}|${game.user?.isGM}`;
    const context=await this._prepareContext(options);
    const {main}=await super._renderHTML(context,options);
    if(!this.rendered||refreshId!==this._indexRefreshId||route!==this._renderedContinuityRoute||this.element?.querySelector('.at-shell')!==shell
      ||viewer!==`${game.world?.id}|${game.user?.id}|${game.user?.isGM}`)return;
    if(tomeHasActiveAuthoring()||this._bulkUpdating||this._atWindowDocked) {
      scheduleTomeRefresh(null,null,{adventurersTomeDerivedLinks:!checkView});return;
    }
    if(checkView&&continuity.viewMarkup(main)!==this._renderedViewMarkup)return this.render(options);
    if(checkView&&this.activeTab==='world')globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.worldSourceExplorer?.mount?.();
    continuity.patchRegions(this.element,main,()=>{this._applyMemorySearch?.();this._attachImageFallbacks();});
    refreshHomePartyLocation(this.element);
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    refreshHomePartyLocation(this.element);
    const questStatus = this.element.querySelector('[data-at-quest-status]');
    if (questStatus && !questStatus.onchange) questStatus.onchange = () => AdventurersTomeApp._onChangeQuestStatus.call(this, questStatus);

    // Finish the library layout in this render task, before the browser paints.
    // Deferred enhancers still handle later edits, but must not progressively
    // move the heading, explorer and toolbars after each background refresh.
    Hooks.callAll("adventurersTomePrepareView", this, this.element);
    Hooks.callAll("adventurersTomeViewPrepared", this, this.element);
    this._applyThemeBackground(context?.settings);
    this._installWindowChromeControls();
    this._attachResponsiveObserver();
    this._attachImageFallbacks();

    if (this._searchShortcutHandler) window.removeEventListener("keydown", this._searchShortcutHandler);
    this._searchShortcutHandler = async (event) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!getNavConfig().search) return;
      const active = document.activeElement;
      if (active?.matches?.("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      if (this.activeTab !== "search") {
        this._pushNavigationState();
        this.activeTab = "search";
        await this.render({ parts: ["main"] });
      }
      this.element?.querySelector("[data-at-search]")?.focus?.();
    };
    window.addEventListener("keydown", this._searchShortcutHandler);

    const settingsForm = this.element?.querySelector(".at-settings-form");
    settingsForm?.addEventListener("submit", (event) => event.preventDefault());
    if (settingsForm) {
      const setSettingsSection = (sectionId) => {
        this.settingsSection = String(sectionId || "campaign");
        for (const button of settingsForm.querySelectorAll("[data-at-settings-section]")) {
          button.classList.toggle("active", button.dataset.atSettingsSection === this.settingsSection);
        }
        for (const panel of settingsForm.querySelectorAll("[data-at-settings-panel]")) {
          panel.hidden = panel.dataset.atSettingsPanel !== this.settingsSection;
        }
      };
      for (const button of settingsForm.querySelectorAll("[data-at-settings-section]")) {
        button.addEventListener("click", () => setSettingsSection(button.dataset.atSettingsSection));
      }
      setSettingsSection(this.settingsSection);

      const refreshHomeBuilderPreview = () => {
        const preview = settingsForm.querySelector("[data-at-home-builder-preview]");
        if (!preview) return;
        const mode = String(settingsForm.querySelector('[name="homeMode"]')?.value || "dashboard");
        const hero = String(settingsForm.querySelector('[name="homeHeroLayout"]')?.value || "classic");
        const height = String(settingsForm.querySelector('[name="homeHeroHeight"]')?.value || "standard");
        preview.dataset.mode = mode;
        preview.dataset.hero = hero;
        preview.dataset.height = height;
        const tiles = preview.querySelector("[data-at-home-builder-tiles]");
        if (tiles) {
          tiles.innerHTML = "";
          for (const row of settingsForm.querySelectorAll("[data-at-home-config-row]")) {
            if (!row.querySelector('input[type="checkbox"]')?.checked || mode === "minimal") continue;
            const tile = document.createElement("span");
            tile.dataset.size = row.querySelector('select[data-at-home-widget-size]')?.value || "normal";
            tile.textContent = row.querySelector("strong")?.textContent || row.dataset.homeBlockId || "Widget";
            tiles.appendChild(tile);
          }
        }
      };
      settingsForm.addEventListener("click", (event) => {
        const preset = event.target.closest("[data-at-home-preset]");
        if (preset) {
          event.preventDefault();
          const mode = preset.dataset.atHomePreset || "dashboard";
          const modeInput = settingsForm.querySelector('[name="homeMode"]');
          if (modeInput) modeInput.value = mode;
          const setSelect = (name, value) => { const input = settingsForm.querySelector(`[name="${name}"]`); if (input) input.value = value; };
          const setCheck = (name, value) => { const input = settingsForm.querySelector(`[name="${name}"]`); if (input) input.checked = value; };
          if (mode === "dashboard") {
            setSelect("homeHeroLayout", "classic"); setSelect("homeHeroHeight", "standard"); setSelect("homeHeroShade", "balanced");
            setCheck("homeAtGlance", true); setCheck("homeSidebarCampaign", true); setCheck("homeSidebarQuickLinks", true); setCheck("homeShowEnterButton", false);
            for (const row of settingsForm.querySelectorAll("[data-at-home-config-row]")) {
              const id = row.dataset.homeBlockId; const checkbox = row.querySelector('input[type="checkbox"]');
              if (checkbox) checkbox.checked = ["latestSession","activeQuests","group","recentWorld"].includes(id);
            }
          } else if (mode === "minimal") {
            setSelect("homeHeroLayout", "centered"); setSelect("homeHeroHeight", "full"); setSelect("homeHeroShade", "soft");
            setCheck("homeAtGlance", false); setCheck("homeSidebarCampaign", false); setCheck("homeSidebarQuickLinks", false); setCheck("homeShowEnterButton", true);
          } else {
            setSelect("homeHeroLayout", "immersive"); setSelect("homeHeroHeight", "tall"); setSelect("homeHeroShade", "balanced");
            setCheck("homeShowEnterButton", true);
          }
          refreshHomeBuilderPreview();
          return;
        }
        const move = event.target.closest("[data-at-move-setting-row]");
        if (!move) return;
        const row = move.closest("[data-at-config-row]");
        if (!row?.parentElement) return;
        const direction = move.dataset.atMoveSettingRow;
        if (direction === "up" && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
        if (direction === "down" && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
        refreshHomeBuilderPreview();
      });
      settingsForm.addEventListener("change", (event) => { if (event.target.closest('[data-at-settings-panel="home"]')) refreshHomeBuilderPreview(); });
      refreshHomeBuilderPreview();
    }

    const notebookBuilder = this.element?.querySelector("[data-at-notebook-builder]");
    if (notebookBuilder) {
      if (this._notebookEditing) {
        notebookBuilder.hidden = false;
        const toggle = this.element?.querySelector('[data-action="toggleNotebookBuilder"]');
        toggle?.classList.add("active");
        const label = toggle?.querySelector("span");
        if (label) label.textContent = "Finish Layout";
      }
      const list = notebookBuilder.querySelector(".at-notebook-layout-list");
      const markCustom = () => {
        const select = notebookBuilder.querySelector('[name="notebookPreset"]');
        if (select) select.value = "custom";
      };
      const persistBuilderLayout = async ({ rerender = true } = {}) => {
        const rows = [...notebookBuilder.querySelectorAll("[data-at-notebook-layout-row]")];
        if (!rows.length) return;
        const layout = rows.map((row) => {
          const id = String(row.dataset.notebookWidgetId || "");
          const visible = row.querySelector('input[type="checkbox"]')?.checked !== false;
          const rawSize = String(row.querySelector('select[name="notebookWidgetSize"]')?.value || "full");
          const size = NOTEBOOK_WIDGET_SIZES[rawSize] ? rawSize : "full";
          return { id, visible, size };
        }).filter((row) => row.id);
        await setGmWorkspace({ layout, preset: "custom" });
        markCustom();
        if (rerender) await this.render({ parts: ["main"] });
      };
      notebookBuilder.addEventListener("click", async (event) => {
        const move = event.target.closest("[data-at-notebook-move]");
        if (!move) return;
        event.preventDefault();
        const row = move.closest("[data-at-notebook-layout-row]");
        if (!row?.parentElement) return;
        const direction = String(move.dataset.atNotebookMove || "");
        if (direction === "up" && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
        if (direction === "down" && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
        await persistBuilderLayout();
      });
      notebookBuilder.addEventListener("change", async (event) => {
        if (!event.target.closest("[data-at-notebook-layout-row]")) return;
        await persistBuilderLayout();
      });
      if (list) {
        let dragged = null;
        list.addEventListener("dragstart", (event) => {
          const handle = event.target.closest(".at-layout-drag-handle");
          const row = handle?.closest("[data-at-notebook-layout-row]");
          if (!row) return;
          dragged = row;
          row.classList.add("is-dragging");
          event.dataTransfer?.setData("text/plain", row.dataset.notebookWidgetId || "");
          if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
        });
        list.addEventListener("dragover", (event) => {
          if (!dragged) return;
          event.preventDefault();
          const target = event.target.closest("[data-at-notebook-layout-row]");
          if (!target || target === dragged) return;
          const rect = target.getBoundingClientRect();
          const before = event.clientY < rect.top + rect.height / 2;
          target.parentElement.insertBefore(dragged, before ? target : target.nextElementSibling);
        });
        list.addEventListener("drop", async (event) => {
          if (!dragged) return;
          event.preventDefault();
          await persistBuilderLayout();
        });
        list.addEventListener("dragend", () => {
          dragged?.classList.remove("is-dragging");
          dragged = null;
        });
      }
    }

    const notebookWorkspace = this.element?.querySelector("[data-at-notebook-workspace]");
    if (notebookWorkspace) {
      notebookWorkspace.classList.toggle("is-editing", this._notebookEditing === true);

      // Pointer-based drag avoids Foundry/ApplicationV2 HTML5-drag conflicts.
      let dragState = null;
      const finishPointerDrag = async (event) => {
        if (!dragState) return;
        const state = dragState;
        dragState = null;
        state.widget.classList.remove("is-dragging");
        try { state.handle.releasePointerCapture?.(event.pointerId); } catch (_err) {}
        window.removeEventListener("pointermove", onPointerMove, true);
        window.removeEventListener("pointerup", finishPointerDrag, true);
        window.removeEventListener("pointercancel", finishPointerDrag, true);
        if (!state.changed) return;
        const current = getGmWorkspace();
        const order = [...notebookWorkspace.querySelectorAll(":scope > [data-notebook-widget-id]")].map((row) => String(row.dataset.notebookWidgetId || "")).filter(Boolean);
        const byId = new Map(current.layout.map((row) => [row.id, row]));
        const visible = order.map((id) => byId.get(id)).filter(Boolean);
        const hidden = current.layout.filter((row) => !order.includes(row.id));
        await setGmWorkspace({ layout: [...visible, ...hidden], preset: "custom" });
        this._notebookEditing = true;
        await this.render({ parts: ["main"] });
      };
      const onPointerMove = (event) => {
        if (!dragState) return;
        event.preventDefault();
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.("[data-notebook-widget-id]");
        if (!target || target === dragState.widget || target.parentElement !== notebookWorkspace) return;
        const rect = target.getBoundingClientRect();
        const before = event.clientY < rect.top + rect.height / 2 || (Math.abs(event.clientY - (rect.top + rect.height / 2)) < rect.height * .25 && event.clientX < rect.left + rect.width / 2);
        notebookWorkspace.insertBefore(dragState.widget, before ? target : target.nextElementSibling);
        dragState.changed = true;
      };
      notebookWorkspace.addEventListener("pointerdown", (event) => {
        if (!notebookWorkspace.classList.contains("is-editing")) return;
        const handle = event.target.closest(".at-live-drag-handle");
        const widget = handle?.closest("[data-notebook-widget-id]");
        if (!handle || !widget) return;
        event.preventDefault();
        dragState = { widget, handle, changed: false };
        widget.classList.add("is-dragging");
        try { handle.setPointerCapture?.(event.pointerId); } catch (_err) {}
        window.addEventListener("pointermove", onPointerMove, true);
        window.addEventListener("pointerup", finishPointerDrag, true);
        window.addEventListener("pointercancel", finishPointerDrag, true);
      });
    }

    const customPadGrid = this.element?.querySelector("[data-at-custom-pad-grid]");
    if (customPadGrid) {
      let dragPad = null;
      const finishPadDrag = async (event) => {
        if (!dragPad) return;
        const state = dragPad;
        dragPad = null;
        state.card.classList.remove("is-dragging");
        try { state.handle.releasePointerCapture?.(event.pointerId); } catch (_err) {}
        window.removeEventListener("pointermove", onPadMove, true);
        window.removeEventListener("pointerup", finishPadDrag, true);
        window.removeEventListener("pointercancel", finishPadDrag, true);
        if (!state.changed) return;
        const current = getGmWorkspace();
        const byId = new Map(current.pads.map((pad) => [pad.id, pad]));
        const ordered = [...customPadGrid.querySelectorAll("[data-at-notebook-pad]")].map((card) => byId.get(String(card.dataset.atNotebookPad || ""))).filter(Boolean);
        await setGmWorkspace({ pads: ordered });
        this._notebookEditing = true;
        await this.render({ parts: ["main"] });
      };
      const onPadMove = (event) => {
        if (!dragPad) return;
        event.preventDefault();
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest?.("[data-at-notebook-pad]");
        if (!target || target === dragPad.card || target.parentElement !== customPadGrid) return;
        const rect = target.getBoundingClientRect();
        const before = event.clientY < rect.top + rect.height / 2 || event.clientX < rect.left + rect.width / 2;
        customPadGrid.insertBefore(dragPad.card, before ? target : target.nextElementSibling);
        dragPad.changed = true;
      };
      customPadGrid.addEventListener("pointerdown", (event) => {
        if (!this._notebookEditing) return;
        const handle = event.target.closest(".at-custom-pad-drag-handle");
        const card = handle?.closest("[data-at-notebook-pad]");
        if (!handle || !card) return;
        event.preventDefault();
        dragPad = { card, handle, changed: false };
        card.classList.add("is-dragging");
        try { handle.setPointerCapture?.(event.pointerId); } catch (_err) {}
        window.addEventListener("pointermove", onPadMove, true);
        window.addEventListener("pointerup", finishPadDrag, true);
        window.addEventListener("pointercancel", finishPadDrag, true);
      });
    }

    const noteSearch = this.element?.querySelector("[data-at-note-search]");
    if (noteSearch) {
      let noteFilter = "all";
      const applyNoteFilter = () => {
        const needle = String(noteSearch.value || "").trim().toLowerCase();
        let visible = 0;
        for (const row of this.element.querySelectorAll("[data-at-note-row-view]")) {
          const text = String(row.dataset.noteSearch || "").toLowerCase();
          const matchesText = !needle || text.includes(needle);
          const matchesFilter = noteFilter === "all"
            || (noteFilter === "pinned" && row.dataset.notePinned === "true")
            || (noteFilter === "due" && row.dataset.noteDue === "true")
            || (noteFilter === "resolved" && row.dataset.noteStatus === "resolved")
            || row.dataset.noteType === noteFilter;
          row.hidden = !(matchesText && matchesFilter);
          if (!row.hidden) visible += 1;
        }
        const empty = this.element.querySelector("[data-at-note-empty]");
        if (empty) empty.hidden = visible > 0;
        for (const button of this.element.querySelectorAll("[data-at-note-filter]")) button.classList.toggle("active", button.dataset.atNoteFilter === noteFilter);
      };
      noteSearch.addEventListener("input", applyNoteFilter);
      for (const button of this.element.querySelectorAll("[data-at-note-filter]")) button.addEventListener("click", () => { noteFilter = button.dataset.atNoteFilter || "all"; applyNoteFilter(); });
      applyNoteFilter();
    }

    const manualPage = this.element?.querySelector(".at-manual-page");
    if (manualPage) {
      const search = manualPage.querySelector("[data-at-manual-search]");
      const kind = manualPage.querySelector("[data-at-manual-kind]");
      const cards = [...manualPage.querySelectorAll("[data-at-manual-section]")];
      search.value = this._manualQuery || "";
      kind.value = this._manualKind || "";
      const apply = () => {
        this._manualQuery = search.value;
        this._manualKind = kind.value;
        for (const card of cards) card.hidden = Boolean(kind.value && card.dataset.manualKind !== kind.value) ||
          !manualMatches(card.dataset.manualSearch, search.value);
        for (const group of manualPage.querySelectorAll("[data-at-manual-group]")) {
          group.hidden = !group.querySelector("[data-at-manual-section]:not([hidden])");
        }
        const count = cards.filter(card => !card.hidden).length;
        manualPage.querySelector("[data-at-manual-count]").textContent = count;
        manualPage.querySelector("[data-at-manual-empty]").hidden = count > 0;
      };
      const reset = () => { search.value = kind.value = ""; apply(); };
      search.addEventListener("input", apply);
      kind.addEventListener("change", apply);
      manualPage.querySelector("[data-at-manual-reset]").addEventListener("click", () => { reset(); search.focus(); });
      manualPage.querySelector("[data-at-manual-language]").addEventListener("change", async event => {
        this._manualLanguage = event.currentTarget.value;
        saveManualLanguage(this._manualLanguage);
        await this.render({ parts: ["main"] });
        this.element?.querySelector("[data-at-manual-language]")?.focus();
      });
      manualPage.addEventListener("click", event => {
        const id = event.target.closest("[data-at-manual-link]")?.dataset.atManualLink;
        const card = id && cards.find(candidate => candidate.id === "manual-" + id);
        if (!card) return;
        event.preventDefault();
        if (card.hidden) reset();
        card.open = true;
        card.querySelector("summary")?.focus();
        card.scrollIntoView({block:"start"});
      });
      apply();
    }

    const importForm = this.element?.querySelector(".at-import-form");
    if (importForm) {
      importForm.addEventListener("submit", (event) => event.preventDefault());
      const fileInput = importForm.querySelector("[data-at-import-file]");
      fileInput?.addEventListener("change", async (event) => {
        const file = event.currentTarget.files?.[0];
        if (file) await this._loadImportFile(file);
      });
      const dropZone = importForm.querySelector("[data-at-import-drop]");
      dropZone?.addEventListener("dragover", (event) => {
        event.preventDefault();
        dropZone.classList.add("dragover");
      });
      dropZone?.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
      dropZone?.addEventListener("drop", async (event) => {
        event.preventDefault();
        dropZone.classList.remove("dragover");
        const file = event.dataTransfer?.files?.[0];
        if (file) await this._loadImportFile(file);
      });
    }

    const searchInput = this.element?.querySelector("[data-at-search]");
    if (searchInput) {
      const applySearchState = () => {
        const needle = String(this.searchQuery || "").trim().toLowerCase();
        const filter = this.searchFilter || "all";
        let visible = 0;
        for (const row of this.element.querySelectorAll("[data-at-search-row]")) {
          const haystack = String(row.dataset.searchText || "").toLowerCase();
          const category = row.dataset.searchCategory || "";
          const matchesText = !needle || haystack.includes(needle);
          const matchesFilter = filter === "all" || category === filter;
          row.hidden = !(matchesText && matchesFilter);
          if (!row.hidden) visible += 1;
        }
        for (const button of this.element.querySelectorAll("[data-at-search-filter]")) {
          button.classList.toggle("active", button.dataset.atSearchFilter === filter);
        }
        const counter = this.element.querySelector("[data-at-search-count]");
        const total = (this._tomeSearchRows || []).filter(row => (!needle || row.searchText.includes(needle)) && (filter === 'all' || row.filterKey === filter)).length;
        if (counter) counter.textContent = `${total} result${total === 1 ? "" : "s"}`;
        const empty = this.element.querySelector("[data-at-search-empty]");
        if (empty) empty.hidden = visible > 0;
        this.element.querySelector(".at-search-page")?.classList.toggle("is-searching", Boolean(needle));
      };

      const scheduleSearch = () => {
        this._searchLimit = 60;
        clearTimeout(this._searchRenderTimer);
        this._searchRenderTimer = setTimeout(() => { if(this.activeTab === 'search')void this.render({parts:['main']}); },100);
      };
      searchInput.addEventListener("input", (event) => {
        this.searchQuery = event.currentTarget.value;
        applySearchState();
        scheduleSearch();
      });
      for (const button of this.element.querySelectorAll("[data-at-search-filter]")) {
        button.addEventListener("click", () => {
          this.searchFilter = button.dataset.atSearchFilter || "all";
          applySearchState();
          scheduleSearch();
        });
      }
      this.element.querySelector('[data-at-search-more]')?.addEventListener('click', () => {this._searchLimit = (this._searchLimit || 60) + 60;void this.render({parts:['main']});});
      applySearchState();
    }

    this._applyMemorySearch=null;
    const memoryRoot = this.element?.querySelector("[data-at-memory-search-root]");
    if (memoryRoot) {
      const input = memoryRoot.querySelector("[data-at-memory-search]");
      const relation = memoryRoot.querySelector("[data-at-memory-relation]");
      const lifecycle = memoryRoot.querySelector("[data-at-memory-lifecycle]");
      const source = memoryRoot.querySelector("[data-at-memory-source]");
      const targetKind = memoryRoot.querySelector("[data-at-memory-target-kind]");
      const sort = memoryRoot.querySelector("[data-at-memory-sort]");

      const applyMemorySearch = () => {
        const needle = String(input?.value || "").trim().toLowerCase();
        const relationValue = String(relation?.value || "all");
        const lifecycleValue = String(lifecycle?.value || "all");
        const sourceValue = String(source?.value || "all");
        const targetKindValue = String(targetKind?.value || "all");
        const sortValue = String(sort?.value || "newest");
        const list = memoryRoot.querySelector("[data-at-memory-results]");
        const rows = [...memoryRoot.querySelectorAll("[data-at-memory-row]")];

        const visibleRows = [];
        for (const row of rows) {
          const matchesText = !needle || String(row.dataset.memorySearch || "").toLowerCase().includes(needle);
          const matchesRelation = relationValue === "all" || row.dataset.memoryRelation === relationValue;
          const matchesLifecycle = lifecycleValue === "all" || row.dataset.memoryLifecycle === lifecycleValue;
          const matchesSource = sourceValue === "all" || row.dataset.memorySource === sourceValue;
          const matchesTarget = targetKindValue === "all" || row.dataset.memoryTargetKind === targetKindValue;
          row.hidden = !(matchesText && matchesRelation && matchesLifecycle && matchesSource && matchesTarget);
          if (!row.hidden) visibleRows.push(row);
        }

        const sortKey = sortValue === "oldest" ? "memorySortOldest"
          : sortValue === "first" ? "memorySortFirst"
            : sortValue === "last" ? "memorySortLast"
              : "memorySortNewest";
        const direction = sortValue === "oldest" || sortValue === "first" ? 1 : -1;
        visibleRows.sort((a, b) => direction * (Number(a.dataset[sortKey] || 0) - Number(b.dataset[sortKey] || 0)));
        if (list) for (const row of visibleRows) list.appendChild(row);

        const counter = memoryRoot.querySelector("[data-at-memory-count]");
        if (counter) counter.textContent = `${visibleRows.length} evidence record${visibleRows.length === 1 ? "" : "s"}`;
        const empty = memoryRoot.querySelector("[data-at-memory-empty]");
        if (empty) empty.hidden = visibleRows.length > 0;
      };

      for (const control of [input, relation, lifecycle, source, targetKind, sort].filter(Boolean)) {
        control.addEventListener(control === input ? "input" : "change", applyMemorySearch);
      }
      applyMemorySearch();
      this._applyMemorySearch=applyMemorySearch;
    }

    for (const input of this.element?.querySelectorAll?.("[data-at-local-search]") || []) {
      const scope = input.dataset.atLocalSearch || "default";
      const apply = () => {
        const needle = String(input.value || "").trim().toLowerCase();
        let visible = 0;
        for (const row of this.element.querySelectorAll(`[data-at-local-search-row="${scope}"]`)) {
          const haystack = String(row.dataset.localSearchText || row.textContent || "").toLowerCase();
          row.hidden = Boolean(needle && !haystack.includes(needle));
          if (!row.hidden) visible += 1;
        }
        const empty = this.element.querySelector(`[data-at-local-search-empty="${scope}"]`);
        if (empty) empty.hidden = visible > 0;
      };
      input.addEventListener("input", apply);
      apply();
    }

    const selectionButton = this.element?.querySelector("[data-at-selection-share]");
    if (selectionButton) {
      const updateSelection = () => {
        const selection = globalThis.getSelection?.();
        const text = String(selection?.toString?.() || "").trim();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        let common = range?.commonAncestorContainer || selection?.anchorNode || null;
        if (common?.nodeType === Node.TEXT_NODE) common = common.parentElement;
        const shareable = common?.closest?.(".at-shareable-text");
        const inside = Boolean(text && shareable && this.element?.contains?.(shareable));
        const now = globalThis.performance?.now?.() ?? Date.now();
        const shareLockActive = Number(this._selectionShareLockUntil || 0) > now;
        if (!inside) {
          // Clicking a share control collapses the browser selection before the
          // ApplicationV2 click action fires. Keep the captured text alive for a
          // short grace period so Public/Whisper can still consume it.
          if (shareLockActive && this._selectedShareText) {
            selectionButton.hidden = false;
            return;
          }
          this._selectedShareText = "";
          selectionButton.hidden = true;
          return;
        }
        this._selectedShareText = text.slice(0, 4000);
        this._selectedSharePrivate = Boolean(shareable.closest(".at-vault-workspace"));
        selectionButton.hidden = false;
        if (!range) return;

        // Keep the action next to the user's selection rather than hiding it at
        // the bottom of a tall Tome page. Clamp to the viewport so it remains usable.
        const rect = range.getBoundingClientRect?.();
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.bottom)) {
          const buttonWidth = selectionButton.offsetWidth || 170;
          const buttonHeight = selectionButton.offsetHeight || 34;
          const left = Math.max(10, Math.min(window.innerWidth - buttonWidth - 10, rect.left + (rect.width / 2) - (buttonWidth / 2)));
          const top = Math.max(10, Math.min(window.innerHeight - buttonHeight - 10, rect.bottom + 8));
          selectionButton.style.left = `${left}px`;
          selectionButton.style.top = `${top}px`;
        }
      };

      // Preserve the captured selection when any Send-to-Chat control is pressed.
      // Foundry/system UI can collapse the native selection between pointerdown and click.
      // We therefore capture the text on pointerdown AND bind a direct click handler.
      // The direct handler intentionally bypasses ApplicationV2 data-action delegation for
      // these floating controls; some Foundry 13 layouts render/focus the contextual popup
      // in a way that prevents delegated actions from firing reliably.
      for (const shareControl of this.element.querySelectorAll('[data-action="sendSelectionToChat"], [data-action="whisperSelectionToChat"]')) {
        const captureSelection = () => {
          const current = globalThis.getSelection?.();
          const currentText = String(current?.toString?.() || "").trim();
          const range = current?.rangeCount ? current.getRangeAt(0) : null;
          let common = range?.commonAncestorContainer || current?.anchorNode || null;
          if (common?.nodeType === Node.TEXT_NODE) common = common.parentElement;
          const shareable = common?.closest?.(".at-shareable-text");
          if (currentText && shareable && this.element?.contains?.(shareable)) {
            this._selectedShareText = currentText.slice(0, 4000);
            this._selectedSharePrivate = Boolean(shareable.closest(".at-vault-workspace"));
          }
          const now = globalThis.performance?.now?.() ?? Date.now();
          this._selectionShareLockUntil = now + 1800;
        };

        shareControl.addEventListener("pointerdown", captureSelection, { capture: true });
        shareControl.addEventListener("mousedown", captureSelection, { capture: true });

        shareControl.addEventListener("click", async (event) => {
          // Prevent a second invocation from ApplicationV2's delegated data-action handler.
          event.preventDefault();
          event.stopImmediatePropagation();
          captureSelection();
          try {
            if (shareControl.dataset.action === "whisperSelectionToChat") {
              await AdventurersTomeApp._onWhisperSelectionToChat.call(this, event, shareControl);
            } else {
              await AdventurersTomeApp._onSendSelectionToChat.call(this, event, shareControl);
            }
          } catch (error) {
            console.error("Adventurer's Tome | Selected-text share failed", error);
            ui.notifications.error("Adventurer's Tome: Could not send the selected text. Check the console for details.");
          }
        }, { capture: true });
      }
      this.element.addEventListener("pointerup", () => setTimeout(updateSelection, 0));
      this.element.addEventListener("keyup", () => setTimeout(updateSelection, 0));
      if (this._selectionChangeHandler) document.removeEventListener("selectionchange", this._selectionChangeHandler);
      this._selectionChangeHandler = () => setTimeout(updateSelection, 0);
      document.addEventListener("selectionchange", this._selectionChangeHandler);
    }

    const profileForm = this.element?.querySelector(".at-profile-form");
    if (profileForm) {
      profileForm.addEventListener("submit", (event) => event.preventDefault());
      profileForm.querySelector("[data-at-add-fact]")?.addEventListener("click", () => this._appendFactRow());
      profileForm.querySelector("[data-at-add-relation]")?.addEventListener("click", () => this._appendRelationRow());
      profileForm.querySelector("[data-at-add-custom-link]")?.addEventListener("click", () => this._appendCustomLinkRow());
      profileForm.addEventListener("click", (event) => {
        const remove = event.target.closest?.("[data-at-remove-row]");
        if (remove) {
          remove.closest(".at-edit-row")?.remove();
          return;
        }
        const move = event.target.closest?.("[data-at-move-row]");
        if (move) this._moveEditorRow(move.closest(".at-edit-row"), move.dataset.atMoveRow);
      });

      const heroInput = profileForm.querySelector('input[name="profileHeroImage"]');
      const preview = profileForm.querySelector("[data-at-profile-preview]");
      heroInput?.addEventListener("input", () => {
        if (!preview) return;
        const value = heroInput.value.trim();
        preview.src = resolveFoundryAssetUrl(value || preview.dataset.fallback || "icons/svg/mystery-man.svg");
      });
    }

    const worldForm = this.element?.querySelector(".at-world-profile-form");
    if (worldForm) {
      worldForm.addEventListener("submit", (event) => event.preventDefault());
      worldForm.querySelector("[data-at-add-world-fact]")?.addEventListener("click", () => this._appendWorldFactRow());
      worldForm.addEventListener("click", (event) => {
        const remove = event.target.closest?.("[data-at-remove-row]");
        if (remove) {
          remove.closest(".at-edit-row")?.remove();
          return;
        }
        const move = event.target.closest?.("[data-at-move-row]");
        if (move) this._moveEditorRow(move.closest(".at-edit-row"), move.dataset.atMoveRow);
      });
      const imageInput = worldForm.querySelector('input[name="worldHeroImage"]');
      const preview = worldForm.querySelector("[data-at-world-preview]");
      imageInput?.addEventListener("input", () => {
        if (!preview) return;
        const value = imageInput.value.trim();
        preview.src = resolveFoundryAssetUrl(value || preview.dataset.fallback || "icons/svg/book.svg");
      });
    }
    globalThis.AdventurersTomeSessionLayout?.restore(this.element);
    this._restoreViewContinuity();
    flushQueuedTomeRefresh();
  }

  _restoreViewContinuity() {
    globalThis.AdventurersTomeViewContinuity?.restoreSettled(this.element, this._viewContinuity);
    this._viewContinuity = null;
  }

  _attachImageFallbacks() {
    for (const img of this.element?.querySelectorAll?.("img") || []) {
      if (img.dataset.atImageGuard === "1") continue;
      img.dataset.atImageGuard = "1";
      img.addEventListener("error", () => {
        rememberTomeImageFailure(img);
        if (img.dataset.atFallbackApplied === "1") {
          img.hidden = true;
          img.closest?.(".at-world-card-art, .at-search-shelf-icon, .at-search-result-icon, .at-profile-art, .at-world-profile-art")?.classList.add("at-image-missing");
          return;
        }
        img.dataset.atFallbackApplied = "1";
        const brand = img.closest?.(".at-brand-logo");
        if (brand) {
          brand.className = "at-brand-icon";
          brand.innerHTML = '<i class="fa-solid fa-book-open"></i>';
          return;
        }
        const explicit = String(img.dataset.fallback || "").trim();
        const actorLike = Boolean(img.closest?.(".at-home-group, .at-character-image, .at-character-grid, .at-actor-option, .at-relation-card"));
        const fallback = explicit || (actorLike ? FALLBACK_ACTOR_IMAGE : FALLBACK_GENERIC_IMAGE);
        const current = String(img.getAttribute("src") || "");
        const fallbackUrl = resolveFoundryAssetUrl(fallback);
        if (current === fallbackUrl || current.endsWith(fallback)) { img.hidden = true; return; }
        img.src = fallbackUrl;
        img.classList.add("at-image-fallback");
      }, { once: false });
      // A detached template can fail before _onRender installs its listeners.
      if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) img.dispatchEvent(new Event('error'));
    }
  }

  async _loadImportFile(file) {
    if (!file || !game.user.isGM) return;
    const allowed = /(?:\.md|\.markdown|\.txt|\.json)$/i.test(file.name || "") || /(?:json|text|markdown)/i.test(file.type || "");
    if (Number(file.size || 0) > MAX_IMPORT_FILE_BYTES) {
      ui.notifications.warn(`Adventurer\'s Tome: Import files are limited to ${Math.round(MAX_IMPORT_FILE_BYTES / 1024 / 1024)} MB.`);
      return;
    }
    if (!allowed) {
      ui.notifications.warn("Adventurer's Tome: Importer supports Markdown, text, and JSON files.");
      return;
    }
    try {
      this.importText = await file.text();
      this.importSourceName = file.name || "Imported file";
      this.importError = "";
      this.importPreview = null;
      this.importLastResult = null;
      if (this.importMode === "auto") this.importMode = detectImportMode(this.importText, this.importSourceName);
      await this.render({ parts: ["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Could not read import file", error);
      ui.notifications.error(`Adventurer's Tome could not read the selected file: ${error.message}`);
    }
  }

  _moveEditorRow(row, direction) {
    if (!row?.parentElement) return;
    if (direction === "up" && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
    if (direction === "down" && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
  }

  _rowControls(label = "entry") {
    return `<span class="at-row-order"><button type="button" data-at-move-row="up" title="Move ${label} up"><i class="fa-solid fa-chevron-up"></i></button><button type="button" data-at-move-row="down" title="Move ${label} down"><i class="fa-solid fa-chevron-down"></i></button></span>`;
  }

  _appendWorldFactRow() {
    const list = this.element?.querySelector("[data-at-world-facts-editor]");
    if (!list) return;
    const row = document.createElement("div");
    row.className = "at-edit-row at-fact-edit-row";
    row.innerHTML = `${this._rowControls("fact")}<input type="text" name="worldFactLabel" placeholder="Label"><input type="text" name="worldFactValue" placeholder="Value"><select name="worldFactVisibility" title="Visibility"><option value="players">Players</option><option value="gm">GM only</option></select><button type="button" class="at-row-remove" data-at-remove-row title="Remove fact"><i class="fa-solid fa-xmark"></i></button>`;
    list.appendChild(row);
    row.querySelector("input")?.focus();
  }

  _appendFactRow() {
    const list = this.element?.querySelector("[data-at-facts-editor]");
    if (!list) return;
    const row = document.createElement("div");
    row.className = "at-edit-row at-fact-edit-row";
    row.innerHTML = `${this._rowControls("fact")}
      <input type="text" name="factLabel" placeholder="Label">
      <input type="text" name="factValue" placeholder="Value">
      <select name="factVisibility" title="Visibility"><option value="players">Players</option><option value="gm">GM only</option></select>
      <button type="button" class="at-row-remove" data-at-remove-row title="Remove fact"><i class="fa-solid fa-xmark"></i></button>`;
    list.appendChild(row);
    row.querySelector("input")?.focus();
  }

  _appendCustomLinkRow() {
    const list = this.element?.querySelector("[data-at-custom-links-editor]");
    if (!list) return;
    const row = document.createElement("div");
    row.className = "at-edit-row at-custom-link-edit-row";
    row.innerHTML = `${this._rowControls("link")}<input type="text" name="customLinkLabel" placeholder="Button label"><input type="text" name="customLinkIcon" value="fa-link" placeholder="Font Awesome icon"><input type="text" name="customLinkTarget" placeholder="Foundry UUID or https://…"><button type="button" class="at-row-remove" data-at-remove-row title="Remove link"><i class="fa-solid fa-xmark"></i></button>`;
    list.appendChild(row);
    row.querySelector("input")?.focus();
  }

  _appendRelationRow() {
    const list = this.element?.querySelector("[data-at-relations-editor]");
    if (!list) return;
    const activeActorId = this.activeActorId;
    const candidates = game.actors.contents
      .filter((actor) => canViewInTome(actor) && actor.id !== activeActorId)
      .sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang, { numeric: true }));

    const row = document.createElement("div");
    row.className = "at-edit-row at-relation-edit-row";

    const select = document.createElement("select");
    select.name = "relationActorId";
    const blank = document.createElement("option");
    blank.value = "";
    blank.textContent = "Choose character / NPC…";
    select.appendChild(blank);
    for (const actor of candidates) {
      const option = document.createElement("option");
      option.value = actor.id;
      option.textContent = actor.name;
      select.appendChild(option);
    }

    const label = document.createElement("input");
    label.type = "text";
    label.name = "relationLabel";
    label.placeholder = "Relation, e.g. Ally";

    const note = document.createElement("input");
    note.type = "text";
    note.name = "relationNote";
    note.placeholder = "Short note";

    const visibility = document.createElement("select");
    visibility.name = "relationVisibility";
    visibility.title = "Visibility";
    visibility.innerHTML = '<option value="players">Players</option><option value="gm">GM only</option>';

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "at-row-remove";
    remove.dataset.atRemoveRow = "";
    remove.title = "Remove relation";
    remove.innerHTML = '<i class="fa-solid fa-xmark"></i>';

    const controls = document.createElement("span");
    controls.className = "at-row-order";
    controls.innerHTML = `<button type="button" data-at-move-row="up" title="Move relation up"><i class="fa-solid fa-chevron-up"></i></button><button type="button" data-at-move-row="down" title="Move relation down"><i class="fa-solid fa-chevron-down"></i></button>`;
    row.append(controls, select, label, note, visibility, remove);
    list.appendChild(row);
    select.focus();
  }

  _applyThemeBackground(settings = {}) {
    const configuredPath = settings?.background || globalThis.ATTestAI.settings.get(MODULE_ID, "background") || DEFAULT_BACKGROUND;
    const configuredUrl = settings?.backgroundUrl || resolveFoundryAssetUrl(configuredPath);
    const fallbackUrl = resolveFoundryAssetUrl(DEFAULT_BACKGROUND);
    const sectionBackgrounds = settings?.sectionBackgrounds || getSectionBackgrounds();
    const sectionKey = this.activeTab === "profile" ? "group"
      : this.activeTab === "worldProfile" ? "world"
      : this.activeTab === "questDetail" ? "quests"
      : this.activeTab === "access" ? "settings"
      : this.activeTab;
    const pagePath = String(sectionBackgrounds?.[sectionKey] || "").trim();
    const pageUrl = pagePath ? resolveFoundryAssetUrl(pagePath) : configuredUrl;

    const shell = this.element?.querySelector?.(".at-shell");
    if (shell) {
      shell.classList.remove(...Object.values(THEME_DEFS).map((meta) => meta.className));
      const themeId = settings?.themeId || globalThis.ATTestAI.settings.get(MODULE_ID, "theme") || "tome";
      shell.classList.add(THEME_DEFS[themeId]?.className || THEME_DEFS.tome.className);
    }

    const apply = (heroUrl, innerUrl = heroUrl) => {
      const imageValue = cssUrl(heroUrl);
      const pageValue = cssUrl(innerUrl);
      const hero = this.element?.querySelector?.(".at-hero");
      const preview = this.element?.querySelector?.(".at-background-preview");
      shell?.style.setProperty("--at-background", imageValue);
      shell?.style.setProperty("--at-page-background", pageValue);
      if (hero) hero.style.backgroundImage = imageValue;
      if (preview) preview.style.backgroundImage = imageValue;
    };

    apply(configuredUrl, pageUrl);

    const heroProbe = new Image();
    heroProbe.onload = () => apply(configuredUrl, pageUrl);
    heroProbe.onerror = () => {
      console.warn(`Adventurer's Tome | Could not load landing background: ${configuredPath}. Falling back to the bundled default hero.`);
      apply(fallbackUrl, pagePath ? pageUrl : fallbackUrl);
    };
    heroProbe.src = configuredUrl;

    if (pagePath) {
      const pageProbe = new Image();
      pageProbe.onerror = () => {
        console.warn(`Adventurer's Tome | Could not load section background: ${pagePath}. Using Home hero.`);
        shell?.style.setProperty("--at-page-background", cssUrl(configuredUrl));
      };
      pageProbe.src = pageUrl;
    }
  }

  static async _onNavigate(_event, target) {
    const nextTab = target.dataset.tab || "home";
    if (nextTab === "campaignToolsAdventures" && (!game.user.isGM || game.system.id !== "genesys-vtt")) return;
    if (nextTab !== this.activeTab) this._pushNavigationState();
    this.activeTab = nextTab;
    if (nextTab === 'sessions') this._sessionReaderOpen=false;
    if (this.activeTab !== "profile") this.profileEditing = false;
    if (this.activeTab !== "worldProfile") this.worldEditing = false;
    if (this.activeTab !== "questDetail") this.activeQuestId = null;
    if (this.activeTab !== "ruleDetail") this.activeRuleId = null;
    await this.render({ parts: ["main"] });
  }

  static async _onSelectAdventureEncounter(_event, target) {
    if (!game.user.isGM || game.system.id !== "genesys-vtt") return;
    this.activeAdventureEncounterId = target.dataset.journalId;
    await this.render({parts: ["main"]});
  }

  static async _onCreateAdventureSideTrack(_event, target) {
    if (!game.user.isGM || game.system.id !== "genesys-vtt" || this.activeTab !== "campaignToolsAdventures") return;
    const {readAdventureWorkspace} = await import("./gap-workspace.mjs");
    const {adventureId, chapterId} = target.dataset;
    const adventure = readAdventureWorkspace(game)?.adventures.find(row => row.id === adventureId);
    const chapter = adventure?.chapters.find(row => row.id === chapterId);
    if (!chapter) return;
    const form = await foundry.applications.api.DialogV2.input({
      window: {title: "Add side track"},
      rejectClose: false,
      content: '<label>Title <input name="name" maxlength="160" required></label><label>GM notes <textarea name="notes" rows="5"></textarea></label>'
    });
    const name = String(form?.name ?? "").trim();
    if (!name || !game.user.isGM || game.system.id !== "genesys-vtt") return;
    const marker = {
      key: JSON.stringify([adventure.id, "side-" + foundry.utils.randomID()]),
      campaignTitle: adventure.title, chapterId, chapterTitle: chapter.title, sideTrack: true
    };
    const escape = foundry.utils.escapeHTML;
    const notes = String(form.notes ?? "").trim().split(/\n+/).filter(Boolean).map(note => "<p>" + escape(note) + "</p>").join("");
    const folder = game.folders.find(row => row.type === "JournalEntry" && row.name === adventure.title && !row.folder)
      ?? await getDocumentClass("Folder").create({type: "JournalEntry", name: adventure.title});
    const brief = await getDocumentClass("JournalEntry").create({
      name, folder: folder.id, ownership: {default: 0},
      flags: {[MODULE_ID]: {gapEncounter: marker, access: {visibility: "gm", discovered: false}}},
      pages: [{name: "GM encounter brief", type: "text", text: {format: 1, content: "<p>" + escape(adventure.title) + "</p><h2>GM notes</h2>" + notes}}]
    });
    this.activeAdventureEncounterId = brief.id;
    await this.render({parts: ["main"]});
  }

  static async _onOpenRc14Library() {
    if (!game.user.isGM || game.system.id !== "genesys-vtt") return;
    try {
      const {rc14ActiveArchives} = await import("./gap-rc14-archive.mjs");
      const entry = rc14ActiveArchives().at(-1);
      if (!entry) throw Error("Unlock Private Vault and import RC14 first.");
      return await (await import("./gap-rc14-workspace.mjs")).openRc14Workspace(entry.id);
    } catch (error) {
      ui.notifications.warn(error.message);
    }
  }

  static async _onOpenGapPrivateSource(_event, target) {
    if (!game.user.isGM || game.system.id !== "genesys-vtt") return;
    const source = target.dataset.actorId ? game.actors.get(target.dataset.actorId) : game.journal.get(target.dataset.journalId);
    if (source) await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVaultUI?.open(source);
  }

  static async _onApproveGapAttack(_event, target) {
    const canReview = () => game.user.isGM && game.users.activeGM?.id === game.user.id &&
      game.system.id === "genesys-vtt" && this.activeTab === "campaignToolsAdventures";
    if (!canReview()) return;
    const vault = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault;
    const actor = game.actors.get(target.dataset.actorId);
    if (!actor || !vault?.allowed()) return;
    const owner = vault.owner();
    const {protectedCombatReview, updateProtectedCombatReview} = await import("./gap-protected-combat.mjs");
    const review = protectedCombatReview(vault.notes(actor), actor.uuid);
    if (!review) return;
    const {reviewKind: kind, noteId: id} = target.dataset;
    const revoke = target.hasAttribute("data-review-revoke");
    const attack = review.attacks.find(row => row.id === id);
    if (kind !== "stats" && (kind !== "attack" || !review.revision || !attack)) return;
    const dialog = foundry.applications.api.DialogV2;
    let equipment;
    try {
      if (kind === "attack" && !revoke) {
        const name = foundry.utils.escapeHTML(attack.title);
        const form = await dialog.input({window: {title: "Approve attack and equipment"}, rejectClose: false, modal: true,
          content: "<p>Use the reviewed attack profile for " + name + " with this equipment state.</p>" +
            '<label>Equipment <select name="equipment"><option value="equipped"' +
            (attack.equipment === "equipped" ? " selected" : "") + '>Equipped</option><option value="stowed"' +
            (attack.equipment === "stowed" ? " selected" : "") + '>Stowed</option></select></label>'});
        if (!form) return;
        equipment = form.equipment;
      } else {
        const yes = await dialog.confirm({window: {title: revoke ? "Revoke approval" : "Approve starting stats"}, rejectClose: false, modal: true,
          content: revoke ? "<p>Return the selected profile to GM review?</p>"
            : "<p>Approve the displayed starting stats. Review each attack and its equipment state after approving stats.</p>"});
        if (!yes) return;
      }
      if (!canReview() || !vault.allowed() || vault.owner() !== owner) return;
      await vault.saveNotes(actor, current => {
        if (!canReview() || !vault.allowed() || vault.owner() !== owner) throw Error("The current GM Vault session changed.");
        return updateProtectedCombatReview(current, actor.uuid, {kind, id, revoke, equipment,
          statsBasis: review.statsBasis, statsRevision: review.revision, attackBasis: attack?.basis,
          attackRevision: attack?.revision, revision: crypto.randomUUID()});
      });
      if (this.activeTab === "campaignToolsAdventures") await this.render({parts: ["main"]});
    } catch (error) {
      ui.notifications.warn(error.message);
    }
  }

  static async _onOpenAdventureDocument(_event, target) {
    if (this.activeTab !== "campaignToolsAdventures" || !game.user.isGM || game.system.id !== "genesys-vtt") return;
    const {openAdventureDocument} = await import("./gap-workspace.mjs");
    const {journalId, documentType, documentId} = target.dataset;
    return openAdventureDocument(game, journalId, documentType, documentId);
  }

  static async _onOpenAdventureMapStudio(_event, target) {
    if (this.activeTab !== "campaignToolsAdventures" || !game.user.isGM || game.system.id !== "genesys-vtt") return;
    try {
      const {openMapStudio} = await import("./gap-map-studio.mjs");
      const imported = await openMapStudio(game, target.dataset.journalId, target.dataset.sceneId, {
        Dialog: foundry.applications.api.DialogV2, newId: () => foundry.utils.randomID()
      });
      if (imported) {
        await this.render({parts: ["main"]});
        ui.notifications.info("Library scene linked. Geometry review required.");
      }
    } catch (error) {
      ui.notifications.error(error.message);
    }
  }

  static async _onGoBack() {
    const state = this._navigationHistory.pop() || this._fallbackBackState();
    this._restoreNavigationState(state);
    await this.render({ parts: ["main"] });
  }

  static async _onToggleFavorite(_event, target) {
    const refKey = String(target.dataset.refKey || "").trim();
    if (!refKey) return;
    const favorites = getFavoriteRefs();
    const exists = favorites.includes(refKey);
    const next = exists ? favorites.filter((ref) => ref !== refKey) : [refKey, ...favorites];
    await setFavoriteRefs(next);
    await this.render({ parts: ["main"] });
  }

  static async _onClearRecent() {
    await globalThis.ATTestAI.settings.set(MODULE_ID, "recentItems", "[]");
    await this.render({ parts: ["main"] });
  }

  static async _onSelectSession(_event, target) {
    const id = String(target.dataset.journalId || "").trim();
    const journal = id ? game.journal.get(id) : null;
    if (!journal || !canViewInTome(journal)) {
      return ui.notifications.warn("Adventurer's Tome: Session not found or not visible.");
    }
    if (this.activeTab !== "sessions" || this.activeSessionId !== journal.id) this._pushNavigationState();
    this.activeSessionId = journal.id;
    this._sessionReaderOpen = true;
    this.activeTab = "sessions";
    await recordRecentRef(`session:${journal.id}`);
    await this.render({ parts: ["main"] });
    if (this.element?.querySelector('.at-shell.at-layout-narrow')) this.element.querySelector('.at-session-detail')?.focus({preventScroll:true});
  }

  static async _onShowSessionList() {
    this._sessionReaderOpen=false;
    await this.render({parts:['main']});
    this.element?.querySelector('.at-session-row.is-selected')?.focus({preventScroll:true});
  }


  static async _onOpenQuestDetail(_event, target) {
    const entry = game.journal.get(target.dataset.journalId);
    if (!entry || !canViewInTome(entry)) return ui.notifications.warn("Adventurer's Tome: Quest not found or not visible.");
    if (this.activeTab !== "questDetail" || this.activeQuestId !== entry.id) this._pushNavigationState();
    this.activeQuestId = entry.id;
    this.activeTab = "questDetail";
    await recordRecentRef(`quest:${entry.id}`);
    await this.render({ parts: ["main"] });
  }

  static async _onChangeQuestStatus(target) {
    if (!game.user.isGM || this.activeTab !== "questDetail" || this.activeQuestId !== target.dataset.journalId) return;
    const entry = resolveTomeRefKey(`quest:${target.dataset.journalId}`);
    if (!entry || target.disabled) return;
    const status = target.value;
    const flags = globalThis.ATTestAI.flags(entry);
    const previous = normalizeQuestStatus(flags.getFlag(MODULE_ID, "status") ?? globalThis.ATTestAI.settings.get(MODULE_ID, "defaultQuestStatus"));
    if (!QUEST_STATUSES.includes(status) || status === previous) return;

    target.disabled = true;
    try {
      await flags.setFlag(MODULE_ID, "status", status);
      ui.notifications.info(`Quest status set to ${displayQuestStatus(status)}.`);
    } catch (error) {
      target.value = previous;
      ui.notifications.error(`Could not change quest status: ${error.message}`);
    } finally {
      target.disabled = false;
    }
  }

  static async _onEditAccess(_event, target) {
    if (!game.user.isGM) return;
    const type = String(target.dataset.documentType || "journal").toLowerCase() === "actor" ? "actor" : "journal";
    const id = String(target.dataset.documentId || target.dataset.journalId || target.dataset.actorId || "").trim();
    const document = type === "actor" ? game.actors.get(id) : game.journal.get(id);
    if (!document) return ui.notifications.warn("Adventurer's Tome: Permission target not found.");
    this._pushNavigationState();
    this.activeAccessType = type;
    this.activeAccessId = id;
    this.activeTab = "access";
    await this.render({ parts: ["main"] });
  }

  static async _onCancelAccess() {
    const state = this._navigationHistory.pop() || { activeTab: "settings" };
    this._restoreNavigationState(state);
    await this.render({ parts: ["main"] });
  }

  static async _onSaveAccess() {
    if (!game.user.isGM || !this.activeAccessType || !this.activeAccessId) return;
    const document = this.activeAccessType === "actor" ? game.actors.get(this.activeAccessId) : game.journal.get(this.activeAccessId);
    const form = this.element?.querySelector(".at-access-form");
    if (!document || !form) return;
    const data = new FormData(form);
    const visibility = TOME_VISIBILITY[String(data.get("accessVisibility") || "inherit")] ? String(data.get("accessVisibility")) : "inherit";
    const now = Date.now();
    const notes = [...form.querySelectorAll("[data-at-gm-note-row]")].map((row) => {
      const originalCreated = Number(row.dataset.createdAt || now) || now;
      const sessionTarget = Number(row.querySelector('[name="noteSessionTarget"]')?.value || 0);
      return normalizeGmNote({
        id: row.dataset.noteId || makeGmNoteId(),
        title: row.querySelector('[name="noteTitle"]')?.value || "GM Note",
        body: row.querySelector('[name="noteBody"]')?.value || "",
        type: row.querySelector('[name="noteType"]')?.value || "reminder",
        status: row.querySelector('[name="noteStatus"]')?.value || "open",
        pinned: Boolean(row.querySelector('[name="notePinned"]')?.checked),
        trigger: row.querySelector('[name="noteTrigger"]')?.value || "",
        sessionTarget: Number.isFinite(sessionTarget) && sessionTarget > 0 ? sessionTarget : null,
        createdAt: originalCreated,
        updatedAt: now
      });
    }).filter((note) => note.body || note.title !== "GM Note");
    const requestedOwnership = Number(data.get("foundryDefaultOwnership"));
    if (Number.isFinite(requestedOwnership) && Number(document.ownership?.default ?? 0) !== requestedOwnership) {
      await document.update({ ownership: { ...(document.ownership || {}), default: requestedOwnership } });
    }
    await saveTomeAccess(document, {
      visibility,
      discovered: Boolean(form.querySelector('input[name="accessDiscovered"]')?.checked),
      notes
    });
    ui.notifications.info(`Adventurer's Tome access saved for ${document.name}.`);
    const state = this._navigationHistory.pop() || { activeTab: "settings" };
    this._restoreNavigationState(state);
    await this.render({ parts: ["main"] });
  }

  static async _onOpenExporter() {
    if (!game.user.isGM) return;
    if (globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.transfer?.open) return globalThis.ATTestAI.modules.get(MODULE_ID).api.transfer.open({tab:"export"});
    this._pushNavigationState();
    this.activeTab = "export";
    await this.render({ parts: ["main"] });
  }

  static async _onDownloadExport(_event, target) {
    if (!game.user.isGM) return;
    const mode = String(target.dataset.exportMode || "portable");
    const data = mode === "backup" ? buildFullTomeBackup() : buildPortableTomeExport({ playerSafe: mode === "player-safe" });
    downloadTextFile(exportFilename(mode), stringifyExport(data));
    ui.notifications.info(`Adventurer's Tome: ${mode === "backup" ? "Full GM archive" : mode === "player-safe" ? "Player-safe package" : "portable package"} exported.`);
  }

  static async _onCopyExport(_event, target) {
    if (!game.user.isGM) return;
    const mode = String(target.dataset.exportMode || "portable");
    const data = mode === "backup" ? buildFullTomeBackup() : buildPortableTomeExport({ playerSafe: mode === "player-safe" });
    try {
      await navigator.clipboard.writeText(stringifyExport(data));
      ui.notifications.info("Adventurer's Tome export copied to clipboard.");
    } catch (error) {
      console.warn("Adventurer's Tome | Clipboard export failed", error);
      ui.notifications.warn("Adventurer's Tome could not access the clipboard. Use Download JSON instead.");
    }
  }

  _currentTomeRef() {
    if (this.activeTab === "sessions" && this.activeSessionId) return `session:${this.activeSessionId}`;
    if (this.activeTab === "questDetail" && this.activeQuestId) return `quest:${this.activeQuestId}`;
    if (this.activeTab === "profile" && this.activeActorId) return `actor:${this.activeActorId}`;
    if (this.activeTab === "worldProfile" && this.activeWorldId) return `world:${this.activeWorldId}`;
    if (this.activeTab === "ruleDetail" && this.activeRuleId) return `rule:${this.activeRuleId}`;
    return "";
  }

  async _openRefKey(refKey, { record = true } = {}) {
    const parsed = parseTomeRefKey(refKey);
    const document = resolveTomeRefKey(refKey);
    if (!parsed || !document || !canViewInTome(document)) return false;
    if (record) await recordRecentRef(refKey);
    if (parsed.type === "actor") {
      this.activeActorId = document.id; this.activeTab = "profile"; this.profileEditing = false;
    } else if (parsed.type === "session") {
      this.activeSessionId = document.id; this.activeTab = "sessions"; this._sessionReaderOpen=true;
    } else if (parsed.type === "quest") {
      this.activeQuestId = document.id; this.activeTab = "questDetail";
    } else if (parsed.type === "world") {
      this.activeWorldId = document.id; this.activeTab = "worldProfile"; this.worldEditing = false;
    } else if (parsed.type === "rule") {
      this.activeRuleId = document.id; this.activeTab = "ruleDetail";
    }
    await this.render({ parts: ["main"] });
    return true;
  }

  static async _onOpenGmDashboard() {
    if (!game.user.isGM) return;
    if (this.activeTab !== "gmDashboard") this._pushNavigationState();
    this.activeTab = "gmDashboard";
    await this.render({ parts: ["main"] });
  }

  static async _onOpenQuickCapture() {
    if (!game.user.isGM) return;
    this._quickCaptureSourceRef = this._currentTomeRef();
    if (this.activeTab !== "quickCapture") this._pushNavigationState();
    this.activeTab = "quickCapture";
    await this.render({ parts: ["main"] });
    requestAnimationFrame(() => this.element?.querySelector('[name="captureTitle"]')?.focus());
  }

  static async _onSaveQuickCapture() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-quick-capture-form");
    if (!form) return;
    const data = new FormData(form);
    const source = String(data.get("captureTarget") || "inbox");
    let document = null;
    if (source !== "inbox") document = resolveTomeRefKey(source);
    if (!document) document = await ensureQuickCaptureInbox();
    const access = getTomeAccess(document);
    const sessionTarget = Number(data.get("captureSessionTarget") || 0);
    const note = normalizeGmNote({
      title: String(data.get("captureTitle") || "Quick Capture").trim() || "Quick Capture",
      body: String(data.get("captureBody") || "").trim(),
      type: String(data.get("captureType") || "reminder"),
      pinned: data.get("capturePinned") === "on",
      trigger: String(data.get("captureTrigger") || "").trim(),
      sessionTarget: Number.isFinite(sessionTarget) && sessionTarget > 0 ? sessionTarget : null,
      status: "open"
    });
    if (!note.body && !note.title) return ui.notifications.warn("Adventurer's Tome: Capture needs a title or note.");
    const notes = [note, ...access.notes];
    await setPrivateOverlay(document, { notes });
    ui.notifications.info(`Captured to ${document.name}.`);
    this.activeTab = "gmDashboard";
    await this.render({ parts: ["main"] });
  }

  static async _onOpenRevealQueue() {
    if (!game.user.isGM) return;
    if (this.activeTab !== "revealQueue") this._pushNavigationState();
    this.activeTab = "revealQueue";
    await this.render({ parts: ["main"] });
  }

  static async _onQueueReveal(_event, target) {
    if (!game.user.isGM) return;
    const refKey = String(target.dataset.refKey || "").trim();
    if (!refKey) return;
    try {
      await queueRevealRef(refKey);
      ui.notifications.info("Added to Reveal Queue.");
      await this.render({ parts: ["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Queue reveal failed", error);
      ui.notifications.warn("Adventurer's Tome: Could not queue that reveal.");
    }
  }

  static async _onShowToPlayers(_event, target) {
    if (!game.user.isGM) return;
    const refKey = String(target.dataset.refKey || "").trim();
    const meta = tomeRefMeta(refKey);
    if (!meta) return ui.notifications.warn("Adventurer's Tome: Reveal target not found.");
    const questAudience = meta.type === 'quest' ? globalThis.ATTestAI.flags(meta.document).getFlag(MODULE_ID, 'questAudienceV1') : null;
    const currentPlayers = game.users?.contents?.filter(user => !user.isGM) || [];
    // Presenting a personal Quest must never widen it to the whole party.
    const existingPersonal = meta.type === 'quest' && Number(meta.document.ownership?.default || 0) < 2
      ? currentPlayers.filter(user => userCanObserveDocument(meta.document, user)).map(user => user.id) : [];
    const audience = questAudience?.mode === 'personal' ? questAudience.userIds || [] : existingPersonal.length ? existingPersonal : null;
    try {
      const documents = new Map([[meta.document.uuid, meta.document]]);
      const authorityUuid = presentationAuthorityUuid(meta.document);
      const match = /^(Actor|Item)\.([^.]+)$/.exec(authorityUuid);
      if (match) {
        const authority = (match[1] === 'Actor' ? game.actors : game.items)?.get(match[2]);
        if (!authority) throw Error('The linked document is no longer available.');
        documents.set(authority.uuid, authority);
      }
      if (['Actor', 'Item'].includes(meta.document.documentName)) {
        const projectionId = campaignWorldProjectionIdForAuthorityUuid(meta.document.uuid);
        const projection = projectionId ? game.journal.get(projectionId) : null;
        if (projection) documents.set(projection.uuid, projection);
      }
      const players = game.users?.contents || [];
      const changes = [...documents.values()].map(document => ({document, patch: playerPresentationUpdate(document, players, {audience})}));
      for (const {document, patch} of changes) {
        if (!game.user.isGM) throw Error('Only a GM can present campaign content.');
        await document.update(patch, {adventurersTomeOwnership: true});
      }
    } catch (error) {
      console.error("Adventurer's Tome | Could not share entry", error);
      return ui.notifications.warn(`Could not share this entry: ${error.message}`);
    }
    const activePlayers = game.users?.contents?.filter((user) => !user.isGM && user.active) || [];
    const eligible = activePlayers.filter((user) => canViewInTome(meta.document, user));
    globalThis.ATTestAI.socket.emit(`module.${MODULE_ID}`, { type: "showTomeRef", refKey, senderId: game.user.id, sentAt: Date.now() });
    await markRevealShown(refKey);
    ui.notifications.info(`Shared ${meta.name} with ${audience ? 'its personal Quest audience' : 'all players'}. Presented to ${eligible.length} active player(s).`);
    await this.render({ parts: ["main"] });
  }

  static async _onRemoveReveal(_event, target) {
    if (!game.user.isGM) return;
    await removeRevealRef(String(target.dataset.refKey || ""));
    await this.render({ parts: ["main"] });
  }

  static async _onClearRevealHistory() {
    if (!game.user.isGM) return;
    await setRevealQueueRaw(getRevealQueueRaw().filter((row) => !row.shownAt));
    await this.render({ parts: ["main"] });
  }

  static async _onOpenPostSession() {
    if (!game.user.isGM) return;
    if (this.activeTab !== "postSession") this._pushNavigationState();
    this.activeTab = "postSession";
    await this.render({ parts: ["main"] });
  }

  static async _onResolveNotebookNote(_event, target) {
    if (!game.user.isGM) return;
    const documentType = String(target.dataset.documentType || "journal");
    const documentId = String(target.dataset.documentId || "");
    const noteId = String(target.dataset.noteId || "");
    if (!noteId) return;
    if (documentType === "workspace") {
      const workspace = getGmWorkspace();
      await setGmWorkspace({ notes: workspace.notes.map((note) => note.id === noteId ? normalizeGmNote({ ...note, status: "resolved", updatedAt: Date.now() }) : note) });
      ui.notifications.info("GM Notebook note marked resolved.");
      return this.render({ parts: ["main"] });
    }
    const document = documentType === "actor" ? game.actors.get(documentId) : game.journal.get(documentId);
    if (!document) return;
    const access = getTomeAccess(document);
    const notes = access.notes.map((note) => note.id === noteId ? normalizeGmNote({ ...note, status: "resolved", updatedAt: Date.now() }) : note);
    await setPrivateOverlay(document, { notes });
    ui.notifications.info("GM Note marked resolved.");
    await this.render({ parts: ["main"] });
  }

  static async _onOpenNotebook() {
    if (!game.user.isGM) return;
    if (this.activeTab !== "campaignToolsAssistant") this._pushNavigationState();
    this.activeTab = "campaignToolsAssistant";
    await this.render({ parts: ["main"] });
    requestAnimationFrame(() => this.element?.querySelector("[data-at-campaign-scratchpad]")?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  }

  static async _onOpenManual() {
    if (this.activeTab !== "manual") this._pushNavigationState();
    this.activeTab = "manual";
    await this.render({ parts: ["main"] });
    requestAnimationFrame(() => this.element?.querySelector("[data-at-manual-search]")?.focus?.());
  }

  static async _onSaveNotebookScratchpad() {
    if (!game.user.isGM) return;
    const input = this.element?.querySelector('[name="gmWorkspaceScratchpad"]');
    if (!input) return;
    await setGmWorkspace({ scratchpad: input.value || "" });
    ui.notifications.info("GM scratchpad saved privately.");
  }

  static async _onToggleNotebookBuilder() {
    if (!game.user.isGM) return;
    const builder = this.element?.querySelector("[data-at-notebook-builder]");
    if (!builder) return;
    builder.hidden = !builder.hidden;
    const editing = !builder.hidden;
    this._notebookEditing = editing;
    const button = this.element?.querySelector('[data-action="toggleNotebookBuilder"]');
    if (button) {
      button.classList.toggle("active", editing);
      const label = button.querySelector("span");
      if (label) label.textContent = editing ? "Finish Layout" : "Customize Workspace";
      else button.title = editing ? "Finish editing workspace layout" : "Customize workspace";
    }
    this.element?.querySelector("[data-at-notebook-workspace]")?.classList.toggle("is-editing", editing);
    if (!builder.hidden) builder.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }

  static async _onMoveNotebookWidget(_event, target) {
    if (!game.user.isGM) return;
    const id = String(target?.dataset?.widgetId || "");
    const direction = String(target?.dataset?.direction || "later");
    const workspace = getGmWorkspace();
    const layout = workspace.layout.map((row) => ({ ...row }));
    const index = layout.findIndex((row) => row.id === id);
    if (index < 0) return;
    const delta = direction === "earlier" ? -1 : 1;
    const nextIndex = clamp(index + delta, 0, layout.length - 1);
    if (nextIndex === index) return;
    const [item] = layout.splice(index, 1);
    layout.splice(nextIndex, 0, item);
    await setGmWorkspace({ layout, preset: "custom" });
    this._notebookEditing = true;
    await this.render({ parts: ["main"] });
  }

  static async _onSetNotebookWidgetSize(_event, target) {
    if (!game.user.isGM) return;
    const id = String(target?.dataset?.widgetId || "");
    const size = String(target?.dataset?.size || "full");
    if (!NOTEBOOK_WIDGET_SIZES[size]) return;
    const workspace = getGmWorkspace();
    const layout = workspace.layout.map((row) => row.id === id ? { ...row, size } : { ...row });
    await setGmWorkspace({ layout, preset: "custom" });
    this._notebookEditing = true;
    await this.render({ parts: ["main"] });
  }

  static async _onToggleNotebookWidgetVisibility(_event, target) {
    if (!game.user.isGM) return;
    const id = String(target?.dataset?.widgetId || "");
    const workspace = getGmWorkspace();
    const layout = workspace.layout.map((row) => row.id === id ? { ...row, visible: row.visible === false } : { ...row });
    await setGmWorkspace({ layout, preset: "custom" });
    this._notebookEditing = true;
    await this.render({ parts: ["main"] });
  }

  static async _onMoveNotebookPad(_event, target) {
    if (!game.user.isGM) return;
    const id = String(target?.dataset?.padId || "");
    const direction = String(target?.dataset?.direction || "later");
    const workspace = getGmWorkspace();
    const pads = workspace.pads.map((pad) => ({ ...pad }));
    const index = pads.findIndex((pad) => pad.id === id);
    if (index < 0) return;
    const delta = direction === "earlier" ? -1 : 1;
    const nextIndex = clamp(index + delta, 0, pads.length - 1);
    if (nextIndex === index) return;
    const [item] = pads.splice(index, 1);
    pads.splice(nextIndex, 0, item);
    await setGmWorkspace({ pads });
    this._notebookEditing = true;
    await this.render({ parts: ["main"] });
  }

  static async _onSetNotebookPadSize(_event, target) {
    if (!game.user.isGM) return;
    const id = String(target?.dataset?.padId || "");
    const size = String(target?.dataset?.size || "half");
    if (!NOTEBOOK_WIDGET_SIZES[size]) return;
    const workspace = getGmWorkspace();
    const pads = workspace.pads.map((pad) => pad.id === id ? normalizeNotebookPad({ ...pad, size, updatedAt: pad.updatedAt }) : pad);
    await setGmWorkspace({ pads });
    this._notebookEditing = true;
    await this.render({ parts: ["main"] });
  }

  static async _onSaveNotebookLayout() {
    if (!game.user.isGM) return;
    const rows = [...(this.element?.querySelectorAll("[data-at-notebook-layout-row]") || [])];
    if (!rows.length) return ui.notifications.warn("Adventurer's Tome: Notebook layout editor is not available.");
    const layout = rows.map((row) => ({
      id: String(row.dataset.notebookWidgetId || ""),
      visible: row.querySelector('input[type="checkbox"]')?.checked !== false,
      size: NOTEBOOK_WIDGET_SIZES[String(row.querySelector('select[name="notebookWidgetSize"]')?.value || "full")]
        ? String(row.querySelector('select[name="notebookWidgetSize"]')?.value || "full")
        : "full"
    })).filter((row) => row.id);
    await setGmWorkspace({ layout, preset: "custom" });
    ui.notifications.info("GM Notebook layout saved for your GM account.");
    await this.render({ parts: ["main"] });
  }

  static async _onApplyNotebookPreset() {
    if (!game.user.isGM) return;
    const select = this.element?.querySelector('[name="notebookPreset"]');
    const preset = String(select?.value || "standard");
    if (!NOTEBOOK_PRESETS[preset]) return ui.notifications.warn("Adventurer's Tome: Unknown Notebook preset.");
    await setGmWorkspace({ layout: defaultNotebookLayout(preset), preset });
    ui.notifications.info(`GM Notebook preset applied: ${NOTEBOOK_PRESETS[preset].label}.`);
    await this.render({ parts: ["main"] });
  }

  static async _onResetNotebookLayout() {
    if (!game.user.isGM) return;
    const ok = await confirmDemoAction({ title: "Reset GM Notebook layout?", content: "<p>This resets only your private Notebook layout to the Standard preset. Notes and notepads are kept.</p>" });
    if (!ok) return;
    await setGmWorkspace({ layout: defaultNotebookLayout("standard"), preset: "standard" });
    ui.notifications.info("GM Notebook layout reset to Standard.");
    await this.render({ parts: ["main"] });
  }

  static async _onAddNotebookPad() {
    if (!game.user.isGM) return;
    const workspace = getGmWorkspace();
    if (workspace.pads.length >= 24) return ui.notifications.warn("Adventurer's Tome: Maximum 24 private notepads per GM workspace.");
    const pad = normalizeNotebookPad({ title: `Notepad ${workspace.pads.length + 1}`, body: "" });
    await setGmWorkspace({ pads: [pad, ...workspace.pads] });
    await this.render({ parts: ["main"] });
    requestAnimationFrame(() => this.element?.querySelector(`[data-at-notebook-pad="${pad.id}"] input[name="notebookPadTitle"]`)?.focus?.());
  }

  static async _onSaveNotebookPad(_event, target) {
    if (!game.user.isGM) return;
    const padId = String(target.dataset.padId || "");
    const card = this.element?.querySelector(`[data-at-notebook-pad="${CSS.escape(padId)}"]`);
    if (!card) return;
    const workspace = getGmWorkspace();
    const existing = workspace.pads.find((pad) => pad.id === padId);
    if (!existing) return ui.notifications.warn("Adventurer's Tome: Notepad no longer exists.");
    const title = String(card.querySelector('[name="notebookPadTitle"]')?.value || "Notepad").trim() || "Notepad";
    const body = String(card.querySelector('[name="notebookPadBody"]')?.value || "");
    const size = String(card.querySelector('[name="notebookPadSize"]')?.value || existing.size || "half");
    const pads = workspace.pads.map((pad) => pad.id === padId ? normalizeNotebookPad({ ...pad, title, body, size, updatedAt: Date.now() }) : pad);
    await setGmWorkspace({ pads });
    ui.notifications.info(`Saved private notepad: ${title}.`);
  }

  static async _onDeleteNotebookPad(_event, target) {
    if (!game.user.isGM) return;
    const padId = String(target.dataset.padId || "");
    const workspace = getGmWorkspace();
    const pad = workspace.pads.find((row) => row.id === padId);
    if (!pad) return;
    const ok = await confirmDemoAction({ title: `Delete ${foundry.utils.escapeHTML?.(pad.title) || pad.title}?`, content: "<p>This permanently removes only this private GM notepad. Campaign documents and GM Notes are not changed.</p>" });
    if (!ok) return;
    await setGmWorkspace({ pads: workspace.pads.filter((row) => row.id !== padId) });
    await this.render({ parts: ["main"] });
  }

  static async _onSaveNotebookCapture() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-notebook-capture-form");
    if (!form) return;
    const value = (name) => form.querySelector(`[name="${name}"]`)?.value ?? "";
    const checked = (name) => form.querySelector(`[name="${name}"]`)?.checked === true;
    const workspace = getGmWorkspace();
    const noteId = String(value("workspaceNoteId") || "").trim();
    const existing = noteId ? workspace.notes.find((note) => note.id === noteId) : null;
    const sessionTarget = Number(value("workspaceSessionTarget") || 0);
    const rawTitle = String(value("workspaceTitle") || "").trim();
    const note = normalizeGmNote({
      ...(existing || {}),
      id: noteId || makeGmNoteId(),
      title: rawTitle || "Quick Capture",
      body: String(value("workspaceBody") || "").trim(),
      type: String(value("workspaceType") || "reminder"),
      status: String(value("workspaceStatus") || "open"),
      pinned: checked("workspacePinned"),
      trigger: String(value("workspaceTrigger") || "").trim(),
      sessionTarget: Number.isFinite(sessionTarget) && sessionTarget > 0 ? Math.floor(sessionTarget) : null,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now()
    });
    if (!note.body && !rawTitle) return ui.notifications.warn("Adventurer's Tome: Add a title or note before saving.");
    const notes = existing
      ? workspace.notes.map((row) => row.id === note.id ? note : row)
      : [note, ...workspace.notes];
    await setGmWorkspace({ notes });
    ui.notifications.info(existing ? "GM Notebook note updated." : "Captured to GM Notebook.");
    await this.render({ parts: ["main"] });
  }

  static async _onEditStandaloneNote(_event, target) {
    if (!game.user.isGM) return;
    const noteId = String(target.dataset.noteId || "");
    const note = getGmWorkspace().notes.find((row) => row.id === noteId);
    const form = this.element?.querySelector(".at-notebook-capture-form");
    if (!note || !form) return;
    const set = (name, value) => { const input = form.querySelector(`[name="${name}"]`); if (input) input.value = value ?? ""; };
    set("workspaceNoteId", note.id); set("workspaceTitle", note.title); set("workspaceBody", note.body); set("workspaceType", note.type); set("workspaceStatus", note.status); set("workspaceTrigger", note.trigger); set("workspaceSessionTarget", note.sessionTarget || "");
    const pin = form.querySelector('[name="workspacePinned"]'); if (pin) pin.checked = note.pinned === true;
    form.dataset.editing = "true";
    form.querySelector("[data-at-workspace-editor-title]")?.replaceChildren(document.createTextNode("Edit Notebook Note"));
    form.scrollIntoView?.({ behavior: "smooth", block: "start" });
    form.querySelector('[name="workspaceTitle"]')?.focus?.();
  }

  static async _onResetStandaloneNoteEditor() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-notebook-capture-form");
    if (!form) return;
    const set = (name, value) => { const input = form.querySelector(`[name="${name}"]`); if (input) input.value = value ?? ""; };
    set("workspaceNoteId", ""); set("workspaceTitle", ""); set("workspaceBody", ""); set("workspaceType", "reminder"); set("workspaceStatus", "open"); set("workspaceTrigger", ""); set("workspaceSessionTarget", String(nextGmSessionNumber() || ""));
    const pin = form.querySelector('[name="workspacePinned"]'); if (pin) pin.checked = false;
    form.dataset.editing = "false";
    form.querySelector("[data-at-workspace-editor-title]")?.replaceChildren(document.createTextNode("Quick Capture"));
  }

  static async _onToggleStandaloneNoteStatus(_event, target) {
    if (!game.user.isGM) return;
    const noteId = String(target.dataset.noteId || "");
    const workspace = getGmWorkspace();
    const notes = workspace.notes.map((note) => note.id === noteId ? normalizeGmNote({ ...note, status: note.status === "resolved" ? "open" : "resolved", updatedAt: Date.now() }) : note);
    await setGmWorkspace({ notes });
    await this.render({ parts: ["main"] });
  }

  static async _onDeleteStandaloneNote(_event, target) {
    if (!game.user.isGM) return;
    const noteId = String(target.dataset.noteId || "");
    if (!noteId) return;
    const ok = await confirmDemoAction({ title: "Delete GM Notebook note?", content: "<p>This removes only this private standalone GM note. Campaign documents are not changed.</p>" });
    if (!ok) return;
    const workspace = getGmWorkspace();
    await setGmWorkspace({ notes: workspace.notes.filter((note) => note.id !== noteId) });
    await this.render({ parts: ["main"] });
  }

  static async _onOpenNoteSource(_event, target) {
    if (!game.user.isGM) return;
    const type = String(target.dataset.documentType || "journal");
    const id = String(target.dataset.documentId || "");
    if (type === "workspace") return this._onOpenNotebook();
    if (type === "actor") return this._onOpenProfile(_event, { dataset: { actorId: id } });
    const entry = game.journal.get(id);
    if (!entry) return ui.notifications.warn("Adventurer's Tome: Note source no longer exists.");
    const ref = inferJournalRefKey(entry).split(":")[0];
    if (ref === "session") return this._onSelectSession(_event, { dataset: { journalId: id } });
    if (ref === "quest") return this._onOpenQuestDetail(_event, { dataset: { journalId: id } });
    if (ref === "world") return this._onOpenWorldProfile(_event, { dataset: { journalId: id } });
    return this._onOpenJournal(_event, { dataset: { journalId: id } });
  }

  static async _onQuickNote(_event, target) {
    if (!game.user.isGM) return;
    await this._onEditAccess(_event, target);
    requestAnimationFrame(() => this.element?.querySelector(".at-gm-note-workbench")?.scrollIntoView?.({ block: "start", behavior: "smooth" }));
  }

  static async _onAddGmNote() {
    const container = this.element?.querySelector("[data-at-gm-note-list]");
    if (!container) return;
    const row = document.createElement("article");
    row.className = "at-gm-note-editor-row";
    row.dataset.atGmNoteRow = "";
    row.dataset.noteId = makeGmNoteId();
    row.dataset.createdAt = String(Date.now());
    row.innerHTML = `<div class="at-gm-note-editor-head"><label>Type<select name="noteType">${Object.entries(GM_NOTE_TYPES).map(([id, meta]) => `<option value="${id}">${meta.label}</option>`).join("")}</select></label><label>Status<select name="noteStatus"><option value="open">Open</option><option value="resolved">Resolved</option></select></label><label class="at-note-pin"><input type="checkbox" name="notePinned"> <span><i class="fa-solid fa-thumbtack"></i> Pin</span></label><span class="at-note-row-actions"><button type="button" data-action="moveGmNote" data-direction="up" title="Move up"><i class="fa-solid fa-chevron-up"></i></button><button type="button" data-action="moveGmNote" data-direction="down" title="Move down"><i class="fa-solid fa-chevron-down"></i></button><button type="button" data-action="removeGmNote" title="Remove"><i class="fa-solid fa-xmark"></i></button></span></div><div class="at-settings-grid"><label>Title<input type="text" name="noteTitle" value="GM Note"></label><label>Target session<input type="number" min="1" name="noteSessionTarget" placeholder="Optional"></label></div><label>Trigger / when it matters<input type="text" name="noteTrigger" placeholder="When the party reaches Greyhaven…"></label><label>Private note<textarea name="noteBody" rows="4" placeholder="Secret, prep, clue, consequence, reminder…"></textarea></label>`;
    container.prepend(row);
    row.querySelector('[name="noteTitle"]')?.focus();
  }

  static async _onRemoveGmNote(_event, target) {
    target.closest("[data-at-gm-note-row]")?.remove();
  }

  static async _onMoveGmNote(_event, target) {
    const row = target.closest("[data-at-gm-note-row]");
    if (!row?.parentElement) return;
    if (target.dataset.direction === "up" && row.previousElementSibling) row.parentElement.insertBefore(row, row.previousElementSibling);
    if (target.dataset.direction === "down" && row.nextElementSibling) row.parentElement.insertBefore(row.nextElementSibling, row);
  }

  static async _onOpenSettings(_event, target) {
    if (!game.user.isGM) return;
    const menu = target?.closest?.("details.at-tools-menu");
    if (menu) menu.open = false;
    const requestedSection = String(target?.dataset?.settingsSection || "").trim();
    if (requestedSection) this.settingsSection = requestedSection;
    this.activeTab = "settings";
    await this.render({ parts: ["main"] });
  }

  static async _onOpenMigration(_event, target) {
    const api = globalThis.ATTestAI.modules.get(MODULE_ID)?.api;
    const transfer = api?.transfer ?? api?.migration;
    try {
      if (typeof transfer?.open !== "function") throw new Error("The transfer tool is unavailable. Reload Foundry and try again.");
      const menu = target?.closest?.("details.at-tools-menu");
      if (menu) menu.open = false;
      return await transfer.open({ tab: target?.dataset?.transferTab || "import", kind: target?.dataset?.transferKind, adventure: target?.dataset?.transferAdventure === "true" });
    } catch (error) {
      console.error("Adventurer's Tome | Import & Export failed to open", error);
      ui.notifications.error("Adventurer's Tome: Could not open Import & Export. " + error.message);
    }
  }

  static async _onOpenDiceSettings(_event, target) {
    const menu = target?.closest?.("details.at-tools-menu");
    if (menu) menu.open = false;
    return game.modules.get(MODULE_ID)?.api?.diceTable?.openSettings?.();
  }

  static async _onOpenGenesysRelationship(_event, target) {
    const actor = game.actors.get(this.activeActorId);
    const genesys = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.genesys;
    if (this.activeTab !== "profile" || !actor || !genesys) return;
    if (!await genesys.openRelationship(actor.uuid, target.dataset.relationshipId)) {
      ui.notifications.warn(game.i18n.localize("AT.Genesys.RelationshipUnavailable"));
    }
  }

  static async _onOpenProfile(_event, target) {
    const actor = game.actors.get(target.dataset.actorId);
    if (!actor || !canViewInTome(actor)) {
      return ui.notifications.warn("Adventurer's Tome: Character not found or not visible.");
    }
    if (this.activeTab !== "profile" || this.activeActorId !== actor.id) this._pushNavigationState();
    this.activeActorId = actor.id;
    this.profileEditing = false;
    this._privateVaultActorId = null;
    this.activeTab = "profile";
    await recordRecentRef(`actor:${actor.id}`);
    await this.render({ parts: ["main"] });
  }

  static async _onEditProfile() {
    if (!game.user.isGM || !this.activeActorId) return;
    this._privateVaultActorId = null;
    this.profileEditing = true;
    this.activeTab = "profile";
    await this.render({ parts: ["main"] });
  }

  static async _onCancelProfileEdit() {
    this.profileEditing = false;
    await this.render({ parts: ["main"] });
  }

  static async _onBrowseProfileImage() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-profile-form");
    const input = form?.querySelector('input[name="profileHeroImage"]');
    const actor = this.activeActorId ? game.actors.get(this.activeActorId) : null;
    const current = input?.value || actor?.img || "";
    const picker = new FilePicker({
      type: "image",
      current,
      callback: (path) => {
        if (input) input.value = path;
        const preview = form?.querySelector("[data-at-profile-preview]");
        if (preview) preview.src = resolveFoundryAssetUrl(path || actor?.img || "icons/svg/mystery-man.svg");
      }
    });
    await picker.render(true);
  }

  static async _onSaveProfile() {
    if (!game.user.isGM) return;
    const actor = this.activeActorId ? game.actors.get(this.activeActorId) : null;
    const form = this.element?.querySelector(".at-profile-form");
    if (!actor || !form) return;

    const data = new FormData(form);
    const facts = [...form.querySelectorAll(".at-fact-edit-row")]
      .map((row) => ({
        label: String(row.querySelector('[name="factLabel"]')?.value || "").trim(),
        value: String(row.querySelector('[name="factValue"]')?.value || "").trim(),
        visibility: factVisibility(row.querySelector('[name="factVisibility"]')?.value || "players")
      }))
      .filter((fact) => fact.label || fact.value);

    const relations = [...form.querySelectorAll(".at-relation-edit-row")]
      .map((row) => ({
        actorId: String(row.querySelector('[name="relationActorId"]')?.value || "").trim(),
        label: String(row.querySelector('[name="relationLabel"]')?.value || "").trim(),
        note: String(row.querySelector('[name="relationNote"]')?.value || "").trim(),
        visibility: factVisibility(row.querySelector('[name="relationVisibility"]')?.value || "players")
      }))
      .filter((relation) => relation.actorId && relation.actorId !== actor.id);

    const customLinks = [...form.querySelectorAll(".at-custom-link-edit-row")].map((row) => normalizeCustomLink({
      label: row.querySelector('[name="customLinkLabel"]')?.value || "",
      icon: row.querySelector('[name="customLinkIcon"]')?.value || "fa-link",
      target: row.querySelector('[name="customLinkTarget"]')?.value || ""
    })).filter((link) => link.label && link.target);

    const publicFacts = facts.filter((fact) => fact.visibility !== "gm");
    const privateFacts = facts.filter((fact) => fact.visibility === "gm");
    const publicRelations = relations.filter((relation) => relation.visibility !== "gm");
    const privateRelations = relations.filter((relation) => relation.visibility === "gm");
    const profile = {
      title: String(data.get("profileTitle") || "").trim(),
      subtitle: String(data.get("profileSubtitle") || "").trim(),
      summary: String(data.get("profileSummary") || "").trim(),
      biography: String(data.get("profileBiography") || "").trim(),
      heroImage: String(data.get("profileHeroImage") || "").trim(),
      motto: String(data.get("profileMotto") || "").trim(),
      firstSessionId: String(data.get("profileFirstSessionId") || "").trim(),
      customLinks,
      facts: publicFacts,
      relations: publicRelations
    };

    if (usesGenesysBackground(actor) && profile.biography === form.elements.profileBiography.defaultValue.trim()) {
      delete profile.biography;
    }
    await saveActorProfile(actor, profile);
    await setPrivateOverlay(actor, { facts: privateFacts, relations: privateRelations });
    ui.notifications.info(`Adventurer's Tome profile saved for ${actor.name}.`);
    this.profileEditing = false;
    await this.render({ parts: ["main"] });
  }


  static async _onOpenWorldProfile(_event, target) {
    const entry = game.journal.get(target.dataset.journalId);
    if (!entry || !canViewInTome(entry)) return ui.notifications.warn("Adventurer's Tome: World entry not found or not visible.");
    if (this.activeTab !== "worldProfile" || this.activeWorldId !== entry.id) this._pushNavigationState();
    this.activeWorldId = entry.id;
    this.worldEditing = false;
    this.activeTab = "worldProfile";
    await recordRecentRef(`world:${entry.id}`);
    await this.render({ parts: ["main"] });
  }

  static async _onEditWorldProfile() {
    if (!game.user.isGM || !this.activeWorldId) return;
    this.worldEditing = true;
    this.activeTab = "worldProfile";
    await this.render({ parts: ["main"] });
  }

  static async _onCancelWorldEdit() {
    this.worldEditing = false;
    await this.render({ parts: ["main"] });
  }

  static async _onBrowseWorldImage() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-world-profile-form");
    const input = form?.querySelector('input[name="worldHeroImage"]');
    const entry = this.activeWorldId ? game.journal.get(this.activeWorldId) : null;
    const current = input?.value || entry?.img || "";
    const picker = new FilePicker({
      type: "image",
      current,
      callback: (path) => {
        if (input) input.value = path;
        const preview = form?.querySelector("[data-at-world-preview]");
        if (preview) preview.src = resolveFoundryAssetUrl(path || entry?.img || "icons/svg/book.svg");
      }
    });
    await picker.render(true);
  }

  static async _onSaveWorldProfile() {
    if (!game.user.isGM) return;
    const entry = this.activeWorldId ? game.journal.get(this.activeWorldId) : null;
    const form = this.element?.querySelector(".at-world-profile-form");
    if (!entry || !form) return;
    const data = new FormData(form);
    const facts = [...form.querySelectorAll(".at-fact-edit-row")]
      .map((row) => ({
        label: String(row.querySelector('[name="worldFactLabel"]')?.value || "").trim(),
        value: String(row.querySelector('[name="worldFactValue"]')?.value || "").trim(),
        visibility: factVisibility(row.querySelector('[name="worldFactVisibility"]')?.value || "players")
      })).filter((fact) => fact.label || fact.value);
    const category = String(data.get("worldCategory") || "lore").trim().toLowerCase();
    const publicFacts = facts.filter((fact) => fact.visibility !== "gm");
    const privateFacts = facts.filter((fact) => fact.visibility === "gm");
    let profile = {
      category: WORLD_CATEGORIES[category] ? category : "lore",
      subtitle: String(data.get("worldSubtitle") || "").trim(),
      summary: String(data.get("worldSummary") || "").trim(),
      heroImage: String(data.get("worldHeroImage") || "").trim(),
      actorId: String(data.get("worldActorId") || "").trim(),
      syncPageId: String(globalThis.ATTestAI.flags(entry).getFlag(MODULE_ID, FLAGS.WORLD_PROFILE)?.syncPageId || "").trim(),
      facts: publicFacts
    };
    const synced = await ensureWorldSyncPage(entry, String(data.get("worldBody") || "").trim(), profile);
    profile = synced.profile;
    await globalThis.ATTestAI.flags(entry).setFlag(MODULE_ID, FLAGS.WORLD_PROFILE, profile);
    await setPrivateOverlay(entry, { facts: privateFacts });
    ui.notifications.info(`Adventurer's Tome entry saved for ${entry.name}.`);
    this.worldEditing = false;
    await this.render({ parts: ["main"] });
  }

  static _onOpenActor(_event, target) {
    const actor = game.actors.get(target.dataset.actorId);
    if (!actor || !canViewInTome(actor)) return ui.notifications.warn("Adventurer's Tome: Actor not found or not visible.");
    if(!game.user.isGM&&!userCanObserveDocument(actor,game.user))return ui.notifications.warn("Adventurer's Tome: Only the public Tome profile is shared with you.");
    actor.sheet.render(true);
  }

  static async _onOpenCustomLink(_event, target) {
    const value = String(target.dataset.linkTarget || "").trim();
    if (!value) return;
    if (/^https?:\/\//i.test(value)) { window.open(value, "_blank", "noopener"); return; }
    try {
      const document = await fromUuid(value);
      if (!document) return ui.notifications.warn(`Adventurer's Tome: Could not resolve ${value}.`);
      if (document.documentName === "JournalEntryPage") document.parent?.sheet?.render(true, { pageId: document.id });
      else if (document.sheet?.render) document.sheet.render(true);
      else if (document.parent?.sheet?.render) document.parent.sheet.render(true);
      else ui.notifications.warn("Adventurer's Tome: The linked Foundry document has no sheet to open.");
    } catch (error) {
      console.error("Adventurer's Tome | Custom link failed", error);
      ui.notifications.error(`Adventurer's Tome: Could not open custom link — ${error.message}`);
    }
  }

  static async _onOpenRuleDetail(_event, target) {
    const journal = game.journal.get(String(target.dataset.journalId || ""));
    if (!journal || !canViewInTome(journal)) return ui.notifications.warn("Adventurer's Tome: Rule not found or not visible.");
    if (this.activeTab !== "ruleDetail" || this.activeRuleId !== journal.id) this._pushNavigationState();
    this.activeRuleId = journal.id; this.activeTab = "ruleDetail";
    await recordRecentRef(`rule:${journal.id}`);
    await this.render({ parts: ["main"] });
  }

  static async _onCreateRule() {
    if (!game.user.isGM) return;
    const input = this.element?.querySelector('[name="newRuleName"]');
    const name = String(input?.value || "").trim();
    if (!name) return ui.notifications.warn("Adventurer's Tome: Enter a rule name first.");
    const root = await createJournalFolder("Adventurer's Tome");
    const folder = await createJournalFolder("Rules", root);
    const journal = await CONFIG.JournalEntry.documentClass.create({
      name, folder: folder?.id ?? null, ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS?.OBSERVER ?? 2 },
      pages: [{ name, type: "text", text: { format: CONST.JOURNAL_ENTRY_PAGE_FORMATS?.HTML ?? 1, content: "<p>Write the rule here.</p>" } }],
      flags: { [MODULE_ID]: { type: "rules" } }
    });
    ui.notifications.info(`Adventurer's Tome: Rule created — ${name}.`);
    journal.sheet.render(true);
    await this.render({ parts: ["main"] });
  }

  static async _onLinkRule() {
    if (!game.user.isGM) return;
    const select = this.element?.querySelector('[name="existingRuleJournalId"]');
    const journal = game.journal.get(String(select?.value || ""));
    if (!journal) return ui.notifications.warn("Adventurer's Tome: Choose an existing Journal first.");
    await globalThis.ATTestAI.flags(journal).setFlag(MODULE_ID, "type", "rules");
    await globalThis.ATTestAI.flags(journal).setFlag(MODULE_ID, FLAGS.RULE_LINK, true);
    ui.notifications.info(`Adventurer's Tome: ${journal.name} is now linked in Rules.`);
    await this.render({ parts: ["main"] });
  }

  static _getSelectedShareText() {
    if(this._selectedSharePrivate&&!game.modules.get(MODULE_ID)?.api?.securePrivateVault?.unlocked())return "";
    return String(this._selectedShareText || globalThis.getSelection?.()?.toString?.() || "").trim();
  }

  static _clearSelectedShareText() {
    this._selectedShareText = "";
    this._selectionShareLockUntil = 0;
    const button = this.element?.querySelector('[data-at-selection-share]');
    if (button) button.hidden = true;
  }

  static _formatSelectedChatContent(text) {
    return `<div class="adventurers-tome-chat-quote"><i class="fa-solid fa-book-open"></i><p>${escapeHtml(text).replace(/\n/g, "<br>")}</p></div>`;
  }

  static async _onSendSelectionToChat() {
    const text = AdventurersTomeApp._getSelectedShareText.call(this);
    if (!text) return ui.notifications.warn("Adventurer's Tome: Select some text first.");
    const speaker = ChatMessage.getSpeaker?.() ?? { alias: game.user?.name || "Adventurer's Tome" };
    await ChatMessage.create({
      user: game.user?.id,
      content: AdventurersTomeApp._formatSelectedChatContent.call(this, text),
      speaker
    });
    AdventurersTomeApp._clearSelectedShareText.call(this);
  }

  static async _onWhisperSelectionToChat() {
    const text = AdventurersTomeApp._getSelectedShareText.call(this);
    if (!text) return ui.notifications.warn("Adventurer's Tome: Select some text first.");

    const users = (game.users?.contents || [])
      .filter((user) => user.id !== game.user.id)
      .sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || String(a.name || "").localeCompare(String(b.name || "")));
    const activeUsers = users.filter((user) => user.active);
    const gmIds = (game.users?.contents || []).filter((user) => user.isGM).map((user) => user.id);

    if (!activeUsers.length && !gmIds.length) {
      return ui.notifications.warn("Adventurer's Tome: No whisper recipients are available.");
    }

    const recipientRows = activeUsers.length
      ? activeUsers.map((user) => `<label class="at-whisper-recipient"><input type="checkbox" name="atWhisperRecipient" value="${escapeHtml(user.id)}"><span>${escapeHtml(user.name || "Player")}${user.isGM ? ' <small>GM</small>' : ''}</span></label>`).join("")
      : '<p class="at-empty">No other connected users.</p>';

    const DialogV2 = foundry.applications.api.DialogV2;
    if (!DialogV2?.wait) return ui.notifications.warn("Adventurer's Tome: Whisper dialog is unavailable in this Foundry build.");

    const result = await DialogV2.wait({
      window: { title: "Whisper selected text" },
      content: `<div class="at-whisper-dialog"><p>Choose who should receive the selected Tome text.</p><div class="at-whisper-recipient-list">${recipientRows}</div></div>`,
      modal: true,
      rejectClose: false,
      buttons: [
        {
          action: "selected",
          label: "Whisper to Selected",
          icon: "fa-solid fa-user-secret",
          default: activeUsers.length > 0,
          callback: (_event, button) => ({
            mode: "selected",
            recipients: Array.from(button.form?.querySelectorAll?.('input[name="atWhisperRecipient"]:checked') || []).map((input) => input.value)
          })
        },
        {
          action: "gms",
          label: "Whisper to GM(s)",
          icon: "fa-solid fa-shield-halved",
          callback: () => ({ mode: "gms", recipients: gmIds })
        },
        { action: "cancel", label: "Cancel", icon: "fa-solid fa-xmark" }
      ]
    });

    if (!result || result === "cancel") return;
    const recipients = Array.isArray(result?.recipients) ? result.recipients.filter(Boolean) : [];
    if (!recipients.length) return ui.notifications.warn("Adventurer's Tome: Choose at least one whisper recipient.");

    const whisper = Array.from(new Set([...recipients, game.user.id]));
    const speaker = ChatMessage.getSpeaker?.() ?? { alias: game.user?.name || "Adventurer's Tome" };
    const encrypted = game.modules.get(MODULE_ID)?.api?.privateWhisper;
    if (!encrypted) throw Error("Encrypted Tome whispers are not ready. Nothing was sent.");
    await encrypted.send({version:1,kind:'text',title:"Shared Tome text",text},whisper,{guard:()=>{
      if(this._selectedSharePrivate&&!game.modules.get(MODULE_ID)?.api?.securePrivateVault?.unlocked())throw Error("Unlock Private Vault before sharing this selection.");
    }});
    AdventurersTomeApp._clearSelectedShareText.call(this);
  }

  static async _onOpenJournal(_event, target) {
    const journal = game.journal.get(target.dataset.journalId);
    if (!journal || !canViewInTome(journal)) return ui.notifications.warn("Adventurer's Tome: Journal not found or not visible.");
    const refKey = String(target.dataset.refKey || inferJournalRefKey(journal) || "").trim();
    if (refKey) await recordRecentRef(refKey);
    journal.sheet.render(true);
  }

  static async _onOpenMentionSource(_event, target) {
    const sourceUuid = String(target.dataset.sourceUuid || "").trim();
    const pageUuid = String(target.dataset.pageUuid || "").trim();

    try {
      const page = pageUuid ? await fromUuid(pageUuid) : null;
      if (page?.documentName === "JournalEntryPage" && page.parent && canViewInTome(page.parent)) {
        const refKey = inferJournalRefKey(page.parent);
        if (refKey) await recordRecentRef(refKey);
        page.parent.sheet.render(true, { pageId: page.id });
        return;
      }

      const source = sourceUuid ? await fromUuid(sourceUuid) : null;
      const journal = source?.documentName === "JournalEntry"
        ? source
        : source?.documentName === "JournalEntryPage"
          ? source.parent
          : null;

      if (!journal || !canViewInTome(journal)) {
        return ui.notifications.warn("Adventurer's Tome: Mention source not found or not visible.");
      }

      const refKey = inferJournalRefKey(journal);
      if (refKey) await recordRecentRef(refKey);
      journal.sheet.render(true);
    } catch (error) {
      console.warn("Adventurer's Tome | Mention source jump failed safely", error);
      ui.notifications.warn("Adventurer's Tome: Could not open this Mention source.");
    }
  }

  static async _onOpenContextEntity(_event, target) {
    const result = await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.entityIntelligence?.open?.(target.dataset.targetUuid, this);
    if (result?.status !== "opened") ui.notifications.warn("Adventurer's Tome: This entity is missing or unavailable to you.");
  }

  static async _onOpenContextSource(_event, target) {
    const result = await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.entityIntelligence?.open?.(target.dataset.sourceUuid, this, {pageUuid:target.dataset.pageUuid || ""});
    if (result?.status !== "opened") ui.notifications.warn("Adventurer's Tome: This source or source page is missing or unavailable to you.");
  }

  static async _onOpenEvidenceTarget(_event, target) {
    const uuid = String(target.dataset.targetUuid || "").trim();
    if (!uuid) return ui.notifications.warn("Adventurer's Tome: This evidence has no resolved target yet.");

    try {
      const projectionId = campaignWorldProjectionIdForAuthorityUuid(uuid);
      if (projectionId && canViewInTome(game.journal.get(projectionId))) {
        if (this.activeTab !== "worldProfile" || this.activeWorldId !== projectionId) this._pushNavigationState();
        this.activeWorldId = projectionId;
        this.activeTab = "worldProfile";
        this.worldEditing = false;
        await recordRecentRef(`world:${projectionId}`);
        await this.render({ parts:["main"] });
        return;
      }

      const document = await fromUuid(uuid);
      if (!document) return ui.notifications.warn("Adventurer's Tome: Evidence target could not be resolved.");

      if (document.documentName === "Actor" && canViewInTome(document)) {
        if (this.activeTab !== "profile" || this.activeActorId !== document.id) this._pushNavigationState();
        this.activeActorId = document.id;
        this.activeTab = "profile";
        this.profileEditing = false;
        await recordRecentRef(`actor:${document.id}`);
        await this.render({ parts:["main"] });
        return;
      }

      if (document.documentName === "JournalEntry" && canViewInTome(document)) {
        const refKey = inferJournalRefKey(document);
        if (refKey && await this._openRefKey(refKey)) return;
        document.sheet.render(true);
        return;
      }

      if (document.sheet?.render) {
        document.sheet.render(true);
        return;
      }

      ui.notifications.warn("Adventurer's Tome: Evidence target has no openable view.");
    } catch (error) {
      console.warn("Adventurer's Tome | Evidence target navigation failed safely", error);
      ui.notifications.warn("Adventurer's Tome: Could not open this evidence target.");
    }
  }

  static async _onOpenSourceAnalysis(_event, target) {
    if (!game.user?.isGM) return;
    const sourceUuid = String(target.dataset.sourceUuid || "").trim();
    if (!sourceUuid) return;
    this._pushNavigationState();
    this._analysisSourceFilter = sourceUuid;
    this.activeTab = "campaignToolsAnalysis";
    await this.render({ parts:["main"] });
  }

  static async _onDecideRelationship(_event, target) {
    if (!game.user.isGM || target.disabled) return;
    target.disabled=true;
    try {
      await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignRelationshipEvidence?.decide?.(target.dataset.evidenceId,target.dataset.relationshipDecision);
      await this.render({parts:["main"]});
    } catch (error) {
      ui.notifications.warn(`Adventurer's Tome: ${error.message}`);
    } finally { target.disabled=false; }
  }

  static async _onLinkExistingCampaignIdentity(_event, target) {
    if (!game.user?.isGM) return;
    const learning = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning;
    const DialogV2 = foundry.applications.api.DialogV2;
    const text = String(target.dataset.decisionText || "").trim();
    const sourceUuid = String(target.dataset.sourceUuid || "").trim();
    if (!text || !sourceUuid || !learning?.linkTargets || !DialogV2) return;
    const hint = target.closest(".at-guided-decision-card")?.querySelector(".at-review-create-type")?.value || "all";
    const catalog = learning.linkTargets().filter(row=>row.uuid !== sourceUuid);
    const types = new Map([["all","All entity types"],["person","Contact / person"],["faction","Faction / organization"],["location","Location"],["item","Item"],["quest","Quest"],["session","Session"],["lore","Lore / Journal"]]);
    for (const row of catalog) if (!types.has(row.kind)) types.set(row.kind,row.kind);
    if (!types.has(hint)) types.set(hint,hint);
    const content = `<div class="at-identity-picker" data-at-identity-picker="${escapeHtml(sourceUuid)}">
      <p>Choose the campaign identity for <strong>${escapeHtml(text)}</strong>.</p>
      <div class="at-identity-picker-filters"><label>Search<input type="search" name="identitySearch" value="${escapeHtml(text)}" placeholder="Name, alias or context"></label>
      <label>Entity type<select name="identityType">${[...types].map(([value,label])=>`<option value="${escapeHtml(value)}" ${value === hint ? "selected" : ""}>${escapeHtml(label)}</option>`).join("")}</select></label></div>
      <p class="at-identity-picker-status" role="status"></p><div class="at-identity-picker-results" role="group" aria-label="Existing identities"></div>
      <label><input type="checkbox" name="identitySourceOnly"> Only remember this name for this source</label>
      <small>Select one identity, then confirm. You can change the type filter to broaden your search.</small></div>`;
    let mounted = null;
    const renderPicker = (_event, app) => {
      const element = app?.element || app;
      const root = element?.querySelector?.("[data-at-identity-picker]");
      if (!root || root.dataset.atIdentityPicker !== sourceUuid || mounted === root) return;
      mounted = root;
      const search = root.querySelector('[name="identitySearch"]');
      const type = root.querySelector('[name="identityType"]');
      const results = root.querySelector(".at-identity-picker-results");
      const confirm = element.querySelector('[data-action="confirm"]');
      const update = () => {
        const matches = learning.searchTargets(catalog,{query:search.value,kind:type.value});
        results.innerHTML = matches.map(row=>{
          const brief = campaignDecisionCandidateMeta({...row,canonicalUuid:row.uuid},text);
          const items = (brief.briefItems || []).slice(0,6).map(item=>`${item.label}: ${String(item.value || "").slice(0,180)}`);
          const context = [items.length ? items.join(" · ") : brief.detail,String(brief.briefSummary || "").slice(0,220)].filter(Boolean).join(" · ");
          return `<label class="at-identity-picker-row"><input type="radio" name="canonicalIdentity" value="${escapeHtml(row.uuid)}"><span><strong>${escapeHtml(row.name)}</strong><small>${escapeHtml(types.get(row.kind) || row.kind)}${row.folder ? ` · ${escapeHtml(row.folder)}` : ""}</small><small>${escapeHtml(context)}</small><code>${escapeHtml(row.uuid)}</code></span></label>`;
        }).join("");
        root.querySelector(".at-identity-picker-status").textContent = matches.length ? `${matches.length} existing identities` : "No matching identities. Change the search or choose All entity types.";
        if (confirm) confirm.disabled = true;
      };
      search.addEventListener("input",update);
      type.addEventListener("change",update);
      results.addEventListener("change",()=>{if (confirm) confirm.disabled = !results.querySelector('input[name="canonicalIdentity"]:checked');});
      update();
      search.focus();
    };
    let confirmTime;
    target.disabled = true;
    try {
      const result = await DialogV2.wait({
        window:{title:"Tome — Link existing identity"},position:{width:580},content,modal:true,rejectClose:false,render:renderPicker,
        buttons:[{action:"confirm",label:"Link selected identity",icon:"fa-solid fa-link",callback:(event,button)=>{confirmTime=event?.timeStamp ?? globalThis.performance?.now?.();const uuid=button.form.querySelector('input[name="canonicalIdentity"]:checked')?.value;return uuid?{uuid,sourceOnly:button.form.elements.identitySourceOnly.checked}:null;}},
          {action:"cancel",label:"Cancel",callback:()=>null}]
      });
      if (!result) return;
      // The decision handler revalidates the UUID; catalog text never authorizes it.
      const selected = catalog.find(row=>row.uuid === result.uuid);
      await this.constructor._onResolveCampaignDecision.call(this,{timeStamp:confirmTime,dialogClosedAt:globalThis.performance?.now?.()},{disabled:false,dataset:{decisionMode:"choose",decisionText:text,sourceUuid,targetUuid:result.uuid,targetName:selected?.name || "selected identity",sourceOnly:String(result.sourceOnly)}});
    } catch (error) {
      ui.notifications.error(`Adventurer's Tome: ${error?.message || "Could not link this identity."}`);
    } finally {
      target.disabled = false;
    }
  }

  static async _onResolveCampaignDecision(_event, target) {
    if (!game.user?.isGM) return;
    const mode = String(target.dataset.decisionMode || "").trim();
    const text = String(target.dataset.decisionText || "").trim();
    const sourceUuid = String(target.dataset.sourceUuid || "").trim();
    let targetUuid = String(target.dataset.targetUuid || "").trim();
    if (!mode || !text || !sourceUuid) return;

    const links = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignEntityLinks || null;
    const learning = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning || null;
    const evidence = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionEvidence || null;

    if (this._campaignDecisionPending || globalThis.AdventurersTomeReviewDecision?.isActive?.()) return;
    this._campaignDecisionPending = true;
    const review = globalThis.AdventurersTomeReviewDecision;
    const profile = review?.begin(mode,this,_event);
    const measure=(phase,work)=>review?.measure ? review.measure(phase,work) : work();
    target.disabled = true;
    const beforeDecision = learning?.decisionSnapshot?.(text,sourceUuid);
    try {
      if (mode === "create") {
        const creation = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignEntityCreation;
        const semanticType = target.closest(".at-guided-decision-card")?.querySelector(".at-review-create-type")?.value;
        if (!creation?.apply || !learning?.confirm || !semanticType) throw new Error("Select an entity type before creation.");
        await measure("decision-save",()=>learning.confirm({ text, sourceUuid, kind:semanticType }));
        const result = await measure("identity-create",()=>creation.apply({ text, sourceUuid, semanticType }));
        if (!result.created) return;
        this._lastCampaignDecision={mode:"create",text,sourceUuid,targetUuid:result.targetUuid,hadLinkBefore:false,label:`Created ${text}`};
        ui.notifications.info(`Tome: created ${text}.`);
      } else if (mode === "choose") {
        if (!targetUuid || !links?.linkCanonical || !learning?.chooseForSource) throw new Error("A canonical target is required.");
        const selected = await measure("selection",()=>learning.canonicalTarget(targetUuid));
        targetUuid = selected.uuid;
        const hadLinkBefore = links.hasCanonicalLink?.({ sourceUuid, targetUuid }) === true;
        const previousChoice = learning?.decisionFor?.(text, { sourceUuid });
        await measure("canonical-write",()=>links.linkCanonical({ sourceUuid, targetUuid }));
        const sourceOnly = target.dataset.sourceOnly === 'true' || target.closest?.('.at-guided-decision-card')?.querySelector('[data-at-source-only]')?.checked === true;
        try { await measure("decision-save",()=>learning.chooseForSource({ text, sourceUuid, targetUuid, rememberAlias:!sourceOnly })); }
        catch (error) {
          if (!hadLinkBefore) await links.unlinkCanonical?.({sourceUuid,targetUuid});
          throw error;
        }
        this._lastCampaignDecision = {
          mode,
          text,
          sourceUuid,
          targetUuid,
          hadLinkBefore,
          previousChoice:previousChoice?.sourceChoice ? previousChoice : null,
          previousIgnore:previousChoice?.action === "source-ignored" ? previousChoice : null,
          label:`${text} → ${String(target.dataset.targetName || "selected identity")}`
        };
        ui.notifications.info(`Tome: linked ${text} to ${selected.name}.${sourceOnly ? '' : ' Name remembered for this campaign.'}`);
      } else if (mode === "keep" || mode === "mention-only") {
        if (!learning?.ignoreOnce) throw new Error("Campaign learning is unavailable.");
        await measure("decision-save",()=>learning.ignoreOnce({ text, sourceUuid }));
        this._lastCampaignDecision = {
          mode,
          text,
          sourceUuid,
          targetUuid:"",
          hadLinkBefore:false,
          label:mode === "mention-only" ? `${text} kept as Mention only` : `${text} left unresolved for this source`
        };
        ui.notifications.info(mode === "mention-only"
          ? `Tome: ${text} will remain Mention-only for this source.`
          : `Tome: ${text} will stay unresolved for this source.`);
      } else if (mode === "never-ask") {
        if (!learning?.neverAsk) throw Error("Campaign learning is unavailable.");
        const owner=game.user.id, world=game.world?.id;
        const source=game.journal.get(/^JournalEntry\.([^.]+)$/.exec(sourceUuid)?.[1]);
        if (!source) throw Error("The campaign source is no longer available.");
        const reason=await foundry.applications.api.DialogV2.prompt({
          window:{title:"Never ask about this again"},rejectClose:false,
          content:`<p>Stop asking about <strong>${foundry.utils.escapeHTML(text)}</strong> across this campaign. You can restore the question in Memory.</p>
            <label>Reason<textarea name="reason" maxlength="500" rows="4" required autofocus></textarea></label>`,
          ok:{label:"Save decision",callback:(_event,button)=>button.form.elements.reason.value.trim()}
        });
        if (reason==null || reason===false) return;
        if (!game.user.isGM || game.user.id!==owner || game.world?.id!==world || game.journal.get(source.id)!==source) {
          throw Error("The world, account or source changed. Open the decision again.");
        }
        await measure("decision-save",()=>learning.neverAsk({text,reason,sourceUuid,sourceName:source.name}));
        ui.notifications.info("Tome: question ignored for this campaign. You can undo this in Memory.");
      } else {
        return;
      }

      if (mode !== "never-ask" && learning?.rememberDecision && this._lastCampaignDecision) {
        try {
          const sourceId = /^JournalEntry\.([^.]+)/.exec(sourceUuid)?.[1];
          this._lastCampaignDecision = await learning.rememberDecision({...this._lastCampaignDecision,
            sourceName:game.journal.get(sourceId)?.name || 'Campaign source'},beforeDecision);
        } catch(error) {ui.notifications.warn('Decision saved, but recent history could not be saved.');}
      }
      try {
        // Re-resolve known mentions against the saved GM choice; the narrative
        // candidates already exist. Source edits retain their own invalidation.
        if(!campaignQueueDerivedRefresh('gm-decision')) {
          const scope=mode === "never-ask" ? {} : {sourceUuid};
          await measure("memory-refresh",()=>evidence?.sync?.({ reason:"guided-gm-decision", rescan:mode !== "keep" && mode !== "mention-only", reuseDiscovery:mode !== "never-ask", ...scope, silent:true }));
          await measure("relationship-refresh",()=>globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignRelationshipEvidence?.sync?.(scope));
        }
      } catch(error) {
        console.warn("Adventurer's Tome | Decision saved; derived refresh needs retry",error);
        ui.notifications.warn("Decision saved. Derived views need refresh; reanalyse this source to retry.");
      }
      if(profile) await review.render();
      else await this.render({ parts:["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Guided GM decision failed", error);
      ui.notifications.error(`Adventurer's Tome: ${error?.message || "Could not apply this decision."}`);
    } finally {
      review?.finish(profile);
      this._campaignDecisionPending = false;
      target.disabled = false;
    }
  }

  static async _onEditIdentityAliases(_event,target) {
    const learning=globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning;
    if(!game.user?.isGM||!learning)return;
    try {
      const identity=await learning.canonicalTarget(target.dataset.targetUuid);
      const names=learning.identityAliases().get(identity.uuid)||[];
      const value=await foundry.applications.api.DialogV2.wait({
        window:{title:`Alternative names · ${identity.name}`},rejectClose:false,
        content:`<label>Campaign names, one per line<textarea name="identityAliases" rows="7" autofocus>${escapeHtml(names.join('\n'))}</textarea></label>`,
        buttons:[{action:'save',label:'Save names',callback:(_event,button)=>({names:button.form.elements.identityAliases.value.split(/\r?\n/)})},
          {action:'cancel',label:'Cancel',callback:()=>null}]
      });
      if(!value)return;
      await learning.setIdentityAliases({targetUuid:identity.uuid,names:value.names,expected:names});
      ui.notifications.info('Alternative names saved for this campaign.');
      await this.render({parts:['main']});
    }catch(error){ui.notifications.error(error.message);}
  }

  static async _onMatchingPreferences(event,target) {
    if(!game.user?.isGM || this._campaignDecisionPending)return;
    const api=globalThis.ATTestAI.modules.get(MODULE_ID)?.api,learning=api?.campaignReviewLearning;
    const escape=value=>String(value||'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const {targetUuid,targetName,decisionText}=target.dataset;
    let selection;
    if(targetUuid) {
      const count=learning.choiceCount(decisionText,targetUuid),paused=learning.isPaused(targetUuid);
      selection=await foundry.applications.api.DialogV2.wait({window:{title:'Matching preferences'},rejectClose:false,
        content:`<p><strong>${escape(targetName)}</strong> for “${escape(decisionText)}”</p>${count?`<p>Chosen in ${count} sessions.${count>=3?' You can make this your campaign default.':''}</p>`:''}<p>A campaign default applies to future mentions of this name. Choices made for a particular session take precedence.</p><p>Pausing keeps the identity and its existing links. You can still select it manually with Link existing.</p>`,
        buttons:[...(!paused?[{action:'default',label:'Use as campaign default',callback:()=>({mode:'default',text:decisionText,targetUuid})}]:[]),
          {action:'pause',label:paused?'Resume automatic matching':'Pause automatic matching',callback:()=>({mode:paused?'resume':'pause',text:decisionText,targetUuid})},
          {action:'cancel',label:'Cancel',callback:()=>null}]});
    }else {
      const prefs=learning.matchingPreferences(),choices=[...Object.entries(prefs.nameDefaults).map(([key,row])=>({mode:'clear-default',text:key,targetUuid:row.targetUuid,label:`Remove default: ${row.text} → ${row.targetName}`})),
        ...Object.entries(prefs.pausedIdentities).map(([uuid,row])=>({mode:'resume',targetUuid:uuid,text:row.text,label:`Resume automatic matching: ${row.targetName}`}))];
      if(!choices.length){ui.notifications.info('No campaign defaults or paused identities. Open a Review candidate to set matching preferences.');return;}
      selection=await foundry.applications.api.DialogV2.wait({window:{title:'Campaign matching preferences'},rejectClose:false,
        content:`<p>Remove a campaign default or resume automatic matching. Existing session choices and links are kept.</p><select aria-label="Matching preference">${choices.map((row,index)=>`<option value="${index}">${escape(row.label)}</option>`).join('')}</select>`,
        buttons:[{action:'apply',label:'Apply selected change',callback:(_event,_button,dialog)=>choices[Number(dialog.element.querySelector('select').value)]},{action:'cancel',label:'Cancel',callback:()=>null}]});
    }
    if(!selection || this._campaignDecisionPending)return;
    this._campaignDecisionPending=true;
    try {
      this._lastCampaignDecision=await learning.setMatchingPolicy(selection);
      try {if(!campaignQueueDerivedRefresh('gm-decision'))await api.campaignMentionEvidence?.sync?.({rescan:true,sourceUuid:this._analysisSourceFilter || undefined,silent:true});}
      catch(error){ui.notifications.warn('Preference saved. Run analysis again to refresh the queue.');}
      await this.render({parts:['main']});ui.notifications.info('Matching preference saved. Undo is available in recent decisions.');
    }catch(error){ui.notifications.error(`Tome: ${error.message}`);}
    finally{this._campaignDecisionPending=false;}
  }

  static async _onRemoveHistoricalLink(event,target) {
    if(!game.user?.isGM || this._campaignDecisionPending)return;
    const {sourceUuid,targetUuid,sourceName,targetName}=target.dataset,api=globalThis.ATTestAI.modules.get(MODULE_ID)?.api;
    const escape=value=>String(value||'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const confirmed=await foundry.applications.api.DialogV2.wait({window:{title:'Remove mistaken session link'},rejectClose:false,
      content:`<p>Remove <strong>${escape(targetName)}</strong> from <strong>${escape(sourceName)}</strong>?</p><p>The identity and session text are kept. This association will no longer support historical matching or automatic linking. You can undo this in Recent GM decisions.</p>`,
      buttons:[{action:'remove',label:'Remove this source link',callback:()=>true},{action:'cancel',label:'Cancel',callback:()=>false}]});
    if(!confirmed || this._campaignDecisionPending)return;
    this._campaignDecisionPending=true;target.disabled=true;
    const review=globalThis.AdventurersTomeReviewDecision,profile=review?.begin('unlink',this,event);
    try {
      this._lastCampaignDecision=await api.campaignReviewLearning.removeHistoricalLink({sourceUuid,targetUuid});
      try {
        if(!campaignQueueDerivedRefresh('gm-decision'))for(const source of new Set([sourceUuid,this._analysisSourceFilter].filter(Boolean))) {
          await api.campaignMentionEvidence?.sync?.({rescan:true,sourceUuid:source,silent:true});
          await api.campaignRelationshipEvidence?.sync?.({sourceUuid:source});
        }
      }catch(error){ui.notifications.warn('Link removed. Derived views need a refresh.');}
      if(profile)await review.render();else await this.render({parts:['main']});
      ui.notifications.info('Tome: source association removed. Undo is available in Recent GM decisions.');
    }catch(error){ui.notifications.error(`Tome: ${error.message}`);}
    finally{review?.finish(profile);this._campaignDecisionPending=false;target.disabled=false;}
  }

  static async _onRestoreNeverAsk(_event,target) {
    if (!game.user?.isGM || this._campaignDecisionPending) return;
    const api=globalThis.ATTestAI.modules.get(MODULE_ID)?.api;
    if (!api?.campaignReviewLearning?.restoreNeverAsk) return;
    this._campaignDecisionPending=true;
    target.disabled=true;
    try {
      await api.campaignReviewLearning.restoreNeverAsk({text:target.dataset.decisionText,id:target.dataset.neverAskId});
      try {
        if (!campaignQueueDerivedRefresh('gm-decision')) {
          await api.campaignMentionEvidence?.sync?.({reason:'never-ask-undo',rescan:true,silent:true});
          await api.campaignRelationshipEvidence?.sync?.({});
        }
      } catch { ui.notifications.warn('Decision undone. Derived views need a refresh.'); }
      await this.render({parts:["main"]});
      ui.notifications.info("Tome can ask about this again.");
    } catch(error) { ui.notifications.error(`Tome: ${error.message}`); }
    finally { target.disabled=false;this._campaignDecisionPending=false; }
  }

  static async _onUndoCampaignDecision(event, target) {
    if (!game.user?.isGM) return;
    const learningApi = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning;
    let historyId = target?.dataset?.undoDecisionId;
    if (event && !historyId && learningApi?.decisionHistory) {
      const rows=learningApi.decisionHistory();
      const escape=value=>String(value ?? '').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
      historyId=await foundry.applications.api.DialogV2.wait({
        window:{title:'Recent GM decisions'},position:{width:720},rejectClose:false,
        content:`<form><p>Select a decision to undo. Created documents are kept.</p>${rows.map(row=>`<label style="display:block;padding:10px;border-bottom:1px solid #665333"><input type="radio" name="decision" value="${escape(row.id)}" ${row.blocked?'disabled':''}> <strong>${escape(row.label)}</strong><br><small>${escape(row.sourceName)} · ${escape(new Date(row.at).toLocaleString())}${row.blocked?` · ${escape(row.blocked)}`:''}</small></label>`).join('') || '<p>No recent decisions.</p>'}</form>`,
        buttons:[{action:'undo',label:'Undo selected decision',callback:(_event,button)=>button.form.querySelector('input[name="decision"]:checked')?.value || null},{action:'cancel',label:'Cancel',callback:()=>null}]
      });
      if(!historyId)return;
    }
    historyId ||= !event ? this._lastCampaignDecision?.id : null;
    if(historyId && learningApi?.undoDecision) {
      if(this._campaignDecisionPending || globalThis.AdventurersTomeReviewDecision?.isActive?.())return;
      this._campaignDecisionPending=true;
      const review=globalThis.AdventurersTomeReviewDecision,profile=review?.begin('undo',this,event);
      try {
        const decision=await learningApi.undoDecision(historyId);
        this._lastCampaignDecision=learningApi.decisionHistory().find(row=>!row.undone) || null;
        try {
          if(decision.mode!=='correction' && !campaignQueueDerivedRefresh('gm-decision')) {
            await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionEvidence?.sync?.({reason:'guided-gm-decision-undo',rescan:true,sourceUuid:decision.sourceUuid});
            await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignRelationshipEvidence?.sync?.({sourceUuid:decision.sourceUuid});
          }
        }catch(error){ui.notifications.warn('Decision undone. Derived views need a refresh.');}
        if(profile)await review.render();else await this.render({parts:['main']});
        ui.notifications.info('Tome: selected decision undone.');
      } catch(error) {ui.notifications.error(`Tome: ${error.message}`);}
      finally {review?.finish(profile);this._campaignDecisionPending=false;}
      return;
    }
    if (!game.user?.isGM || !this._lastCampaignDecision) return;
    const decision = { ...this._lastCampaignDecision };
    const links = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignEntityLinks || null;
    const learning = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignReviewLearning || null;
    const evidence = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignMentionEvidence || null;

    try {
      if (["choose","create"].includes(decision.mode) && decision.targetUuid && decision.hadLinkBefore !== true) {
        await links?.unlinkCanonical?.({ sourceUuid:decision.sourceUuid, targetUuid:decision.targetUuid });
      } else if (decision.mode === "keep" || decision.mode === "mention-only") {
        await learning?.clear?.({ text:decision.text, sourceUuid:decision.sourceUuid, scope:"source" });
      }
      if (decision.mode === "choose") {
        if (decision.previousChoice) await learning?.chooseForSource?.({ text:decision.text, sourceUuid:decision.sourceUuid, targetUuid:decision.previousChoice.targetUuid, rememberAlias:decision.previousChoice.rememberAlias });
        else await learning?.clear?.({ text:decision.text, sourceUuid:decision.sourceUuid, scope:"choice" });
        if (decision.previousIgnore) await learning?.ignoreOnce?.({text:decision.text,sourceUuid:decision.sourceUuid});
      }
      if (decision.mode === "create") {
        // Undo the source decision, preserving the authored canonical document.
        await learning?.clear?.({text:decision.text,scope:"global"});
        await learning?.ignoreOnce?.({text:decision.text,sourceUuid:decision.sourceUuid});
      }
      this._lastCampaignDecision = null;
      if(!campaignQueueDerivedRefresh('gm-decision')) {
        await evidence?.sync?.({ reason:"guided-gm-decision-undo", rescan:true,sourceUuid:decision.sourceUuid });
        await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.campaignRelationshipEvidence?.sync?.({sourceUuid:decision.sourceUuid});
      }
      ui.notifications.info("Tome: last GM decision undone.");
      await this.render({ parts:["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Guided GM decision undo failed", error);
      ui.notifications.error(`Adventurer's Tome: ${error?.message || "Could not undo the last decision."}`);
    }
  }

  static async _onReviewSourceFacts(_event,target) {
    if(!game.user?.isGM)return;
    const api=globalThis.ATTestAI.modules.get(MODULE_ID)?.api,review=api?.sourceFactReview;
    const targetUuid=target.dataset.targetUuid;
    let sourceUuid=target.dataset.sourceUuid;
    const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    try {
      if(!sourceUuid) {
        const sources=new Map((api.campaignMentionEvidence?.recordsForTarget?.(targetUuid)||[]).map(row=>[row.sourceUuid,row.sourceName||row.sourceUuid]));
        if(!sources.size){ui.notifications.info('No source evidence is recorded for this identity.');return;}
        sourceUuid=await foundry.applications.api.DialogV2.wait({window:{title:'Select source for fact review'},rejectClose:false,
          content:`<form><select name="source">${[...sources].map(([uuid,name])=>`<option value="${escape(uuid)}">${escape(name)}</option>`).join('')}</select></form>`,
          buttons:[{action:'review',label:'Review source',callback:(_event,button)=>button.form.elements.source.value},{action:'cancel',label:'Cancel',callback:()=>null}]});
        if(!sourceUuid)return;
      }
      const plan=await review.plan({targetUuid,sourceUuid,text:target.dataset.decisionText});
      if(!plan.rows.length){ui.notifications.info('No supported field corrections found in this source.');return;}
      const keys=await foundry.applications.api.DialogV2.wait({window:{title:`Review source facts — ${plan.targetName}`},position:{width:820},rejectClose:false,
        content:`<form><p>${escape(plan.sourceName)}. Existing fields may include your edits. Only checked fields will change; other notes are kept.</p>${plan.rows.map(row=>`<label style="display:block;margin:12px 0"><input type="checkbox" name="correction" value="${escape(row.key)}"> <strong>${escape(row.label)}</strong><br>Current: ${escape(row.before)}<br>Proposal: ${row.removal?'Remove misleading field; keep the source evidence':escape(row.after)}</label>`).join('')}<details open><summary>Source evidence</summary>${plan.evidence.map(text=>`<p>${escape(text)}</p>`).join('')}</details></form>`,
        buttons:[{action:'apply',label:'Apply checked corrections',callback:(_event,button)=>[...button.form.querySelectorAll('input[name="correction"]:checked')].map(node=>node.value)},{action:'cancel',label:'Cancel',callback:()=>null}]});
      if(!keys?.length)return;
      await review.apply(plan,keys);
      this._lastCampaignDecision=api.campaignReviewLearning?.decisionHistory?.().find(row=>!row.undone) || null;
      await this.render({parts:['main']});
      ui.notifications.info('Selected source corrections saved. Other notes were kept.');
    }catch(error){ui.notifications.error(`Tome: ${error.message}`);}
  }

  static async _onBrowseBackground() {
    if (!game.user.isGM) return;
    const input = this.element?.querySelector('input[name="background"]');
    const current = input?.value || DEFAULT_BACKGROUND;
    const picker = new FilePicker({
      type: "image",
      current,
      callback: (path) => {
        if (input) input.value = path;
      }
    });
    await picker.render(true);
  }

  static _onResetBackground() {
    const input = this.element?.querySelector('input[name="background"]');
    if (input) input.value = DEFAULT_BACKGROUND;
  }

  static async _onBrowseSettingImage(_event, target) {
    if (!game.user.isGM) return;
    const inputName = String(target?.dataset?.inputName || "").trim();
    if (!inputName) return;
    const input = this.element?.querySelector(`[name="${CSS.escape(inputName)}"]`);
    const picker = new FilePicker({
      type: "image",
      current: input?.value || "",
      callback: (path) => { if (input) input.value = path; }
    });
    await picker.render(true);
  }

  _readSettingsForm() {
    const form = this.element?.querySelector(".at-settings-form");
    if (!form) return null;
    const data = new FormData(form);
    const nav = defaultNavConfig();
    for (const [id] of NAV_SECTION_DEFS) nav[id] = Boolean(form.querySelector(`input[name="nav_${id}"]`)?.checked);
    const homeLayout = [...form.querySelectorAll("[data-at-home-config-row]")].map((row) => ({
      id: String(row.dataset.homeBlockId || ""),
      visible: Boolean(row.querySelector('input[type="checkbox"]')?.checked),
      size: HOME_WIDGET_SIZES[String(row.querySelector('select[data-at-home-widget-size]')?.value || "normal")] ? String(row.querySelector('select[data-at-home-widget-size]')?.value || "normal") : "normal"
    })).filter((item) => HOME_BLOCK_DEFS.some(([id]) => id === item.id));
    const sectionBackgrounds = {};
    for (const key of SECTION_BACKGROUND_KEYS) sectionBackgrounds[key] = String(data.get(`sectionBackground_${key}`) || "").trim();
    return {
      campaignTitle: String(data.get("campaignTitle") || "").trim() || "Your Campaign",
      campaignSubtitle: String(data.get("campaignSubtitle") || "").trim(),
      background: String(data.get("background") || "").trim() || DEFAULT_BACKGROUND,
      campaignLogo: String(data.get("campaignLogo") || "").trim(),
      theme: THEME_DEFS[String(data.get("theme") || "tome")] ? String(data.get("theme")) : "tome",
      currentLocation: String(data.get("currentLocation") || "").trim(),
      sessionLabel: String(data.get("sessionLabel") || "").trim() || "Session",
      welcomeTitle: String(data.get("welcomeTitle") || "").trim(),
      welcomeText: String(data.get("welcomeText") || "").trim(),
      defaultLanding: String(data.get("defaultLanding") || "home").trim(),
      nav,
      homeLayout: homeLayout.length ? homeLayout : defaultHomeLayout(),
      homeMode: HOME_MODES[String(data.get("homeMode") || "dashboard")] ? String(data.get("homeMode")) : "dashboard",
      homeHeroLayout: ["classic", "centered", "immersive"].includes(String(data.get("homeHeroLayout") || "classic")) ? String(data.get("homeHeroLayout")) : "classic",
      homeHeroHeight: ["standard", "tall", "full"].includes(String(data.get("homeHeroHeight") || "standard")) ? String(data.get("homeHeroHeight")) : "standard",
      homeHeroShade: ["soft", "balanced", "strong"].includes(String(data.get("homeHeroShade") || "balanced")) ? String(data.get("homeHeroShade")) : "balanced",
      homeHeroFocus: ["left", "center", "right"].includes(String(data.get("homeHeroFocus") || "center")) ? String(data.get("homeHeroFocus")) : "center",
      homeShowEnterButton: Boolean(form.querySelector('input[name="homeShowEnterButton"]')?.checked),
      homeEnterTarget: String(data.get("homeEnterTarget") || "sessions"),
      homeAtGlance: Boolean(form.querySelector('input[name="homeAtGlance"]')?.checked),
      homeSidebarCampaign: Boolean(form.querySelector('input[name="homeSidebarCampaign"]')?.checked),
      homeSidebarQuickLinks: Boolean(form.querySelector('input[name="homeSidebarQuickLinks"]')?.checked),
      groupHomeLimit: clamp(Number(data.get("groupHomeLimit") || 3), 1, 8),
      groupSort: ["manual", "name"].includes(String(data.get("groupSort") || "manual")) ? String(data.get("groupSort")) : "manual",
      defaultQuestStatus: normalizeQuestStatus(String(data.get("defaultQuestStatus") || "active")),
      defaultWorldCategory: WORLD_CATEGORIES[String(data.get("defaultWorldCategory") || "lore")] ? String(data.get("defaultWorldCategory")) : "lore",
      defaultTomeVisibility: TOME_VISIBILITY[String(data.get("defaultTomeVisibility") || "inherit")] ? String(data.get("defaultTomeVisibility")) : "inherit",
      defaultTomeDiscovered: Boolean(form.querySelector('input[name="defaultTomeDiscovered"]')?.checked),
      sectionBackgrounds,
      selectedActorIds: [...form.querySelectorAll('input[name="groupActor"]:checked')].map((element) => element.value)
    };
  }

  static async _onPreviewSettings() {
    if (!game.user.isGM) return;
    const values = this._readSettingsForm();
    if (!values) return;
    const shell = this.element?.querySelector(".at-shell");
    if (shell) {
      shell.classList.remove(...Object.values(THEME_DEFS).map((meta) => meta.className));
      shell.classList.add(THEME_DEFS[values.theme]?.className || THEME_DEFS.tome.className);
    }
    const backgroundUrl = resolveFoundryAssetUrl(values.background);
    const settingsBackground = values.sectionBackgrounds?.settings ? resolveFoundryAssetUrl(values.sectionBackgrounds.settings) : backgroundUrl;
    shell?.style.setProperty("--at-background", cssUrl(backgroundUrl));
    shell?.style.setProperty("--at-page-background", cssUrl(settingsBackground));
    const preview = this.element?.querySelector(".at-background-preview");
    if (preview) preview.style.backgroundImage = cssUrl(backgroundUrl);
    const logoUrl = values.campaignLogo ? resolveFoundryAssetUrl(values.campaignLogo) : "";
    const logoPreview = this.element?.querySelector("[data-at-logo-preview]");
    if (logoPreview) { logoPreview.src = logoUrl; logoPreview.hidden = !values.campaignLogo; }
    const brand = this.element?.querySelector(".at-brand");
    const existingLogo = brand?.querySelector(".at-brand-logo, .at-brand-icon");
    if (brand && existingLogo) {
      const replacement = document.createElement("span");
      if (logoUrl) {
        replacement.className = "at-brand-logo";
        const image = document.createElement("img");
        image.src = logoUrl;
        image.alt = "Campaign logo";
        replacement.appendChild(image);
      } else { replacement.className = "at-brand-icon"; replacement.innerHTML = '<i class="fa-solid fa-book-open"></i>'; }
      existingLogo.replaceWith(replacement);
    }
    ui.notifications.info("Adventurer's Tome: Visual preview applied locally. Save to apply layout/navigation changes to the campaign.");
  }

  static async _onResetSettingsDefaults() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-settings-form");
    if (!form) return;
    const set = (name, value) => { const input = form.querySelector(`[name="${CSS.escape(name)}"]`); if (input) input.value = value; };
    set("campaignTitle", "Your Campaign");
    set("campaignSubtitle", "A living record of your adventures");
    set("background", DEFAULT_BACKGROUND);
    set("campaignLogo", "");
    set("theme", "tome");
    set("currentLocation", "Greyhaven");
    set("sessionLabel", "Session");
    set("welcomeTitle", "The story continues…");
    set("welcomeText", "The road leads onward. Allies await, mysteries deepen, and legends are born.");
    set("defaultLanding", "home");
    set("homeMode", "dashboard");
    set("homeHeroLayout", "classic");
    set("homeHeroHeight", "standard");
    set("homeHeroShade", "balanced");
    set("homeHeroFocus", "center");
    set("homeEnterTarget", "sessions");
    { const input = form.querySelector('input[name="homeShowEnterButton"]'); if (input) input.checked = false; }
    set("groupHomeLimit", "3");
    set("groupSort", "manual");
    set("defaultQuestStatus", "active");
    set("defaultWorldCategory", "lore");
    set("defaultTomeVisibility", "inherit");
    { const input = form.querySelector('input[name="defaultTomeDiscovered"]'); if (input) input.checked = true; }
    for (const [id] of NAV_SECTION_DEFS) { const input = form.querySelector(`input[name="nav_${id}"]`); if (input) input.checked = true; }
    for (const name of ["homeAtGlance", "homeSidebarCampaign", "homeSidebarQuickLinks"]) { const input = form.querySelector(`input[name="${name}"]`); if (input) input.checked = true; }
    for (const [id, _label, _icon, defaultVisible = true, defaultSize = "normal"] of HOME_BLOCK_DEFS) {
      const row = form.querySelector(`[data-home-block-id="${id}"]`);
      if (!row) continue;
      const input = row.querySelector('input[type="checkbox"]');
      const size = row.querySelector('select[data-at-home-widget-size]');
      if (input) input.checked = defaultVisible;
      if (size) size.value = defaultSize;
    }
    const homeList = form.querySelector("[data-at-home-layout-list]");
    if (homeList) for (const [id] of HOME_BLOCK_DEFS) { const row = homeList.querySelector(`[data-home-block-id="${id}"]`); if (row) homeList.appendChild(row); }
    for (const key of SECTION_BACKGROUND_KEYS) set(`sectionBackground_${key}`, "");
    await AdventurersTomeApp._onPreviewSettings.call(this);
  }

  static async _onSaveSettings() {
    if (!game.user.isGM) return;
    const values = this._readSettingsForm();
    if (!values) return;
    const selectedSet = new Set(values.selectedActorIds);

    const updates = {
      campaignTitle: values.campaignTitle,
      campaignSubtitle: values.campaignSubtitle,
      background: values.background,
      campaignLogo: values.campaignLogo,
      theme: values.theme,
      sectionBackgrounds: JSON.stringify(values.sectionBackgrounds),
      currentLocation: values.currentLocation,
      sessionLabel: values.sessionLabel,
      welcomeTitle: values.welcomeTitle,
      welcomeText: values.welcomeText,
      homeLayout: JSON.stringify(values.homeLayout),
      homeMode: values.homeMode,
      homeHeroLayout: values.homeHeroLayout,
      homeHeroHeight: values.homeHeroHeight,
      homeHeroShade: values.homeHeroShade,
      homeHeroFocus: values.homeHeroFocus,
      homeShowEnterButton: values.homeShowEnterButton,
      homeEnterTarget: values.homeEnterTarget,
      homeAtGlance: values.homeAtGlance,
      homeSidebarCampaign: values.homeSidebarCampaign,
      homeSidebarQuickLinks: values.homeSidebarQuickLinks,
      navConfig: JSON.stringify(values.nav),
      defaultLanding: values.defaultLanding === "home" || values.nav[values.defaultLanding] ? values.defaultLanding : "home",
      groupHomeLimit: values.groupHomeLimit,
      groupSort: values.groupSort,
      defaultQuestStatus: values.defaultQuestStatus,
      defaultWorldCategory: values.defaultWorldCategory,
      defaultTomeVisibility: values.defaultTomeVisibility,
      defaultTomeDiscovered: values.defaultTomeDiscovered
    };

    for (const [key, value] of Object.entries(updates)) await globalThis.ATTestAI.settings.set(MODULE_ID, key, value);

    // Membership is Tome-owned metadata on the Actor document. This is generic
    // Foundry Document data and does not touch the active game's system schema.
    let nextOrder = 10;
    for (const actor of game.actors.contents) {
      const shouldBeMember = selectedSet.has(actor.id);
      const currentMember = globalThis.ATTestAI.flags(actor).getFlag(MODULE_ID, FLAGS.GROUP_MEMBER);
      if (currentMember !== shouldBeMember) await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.GROUP_MEMBER, shouldBeMember);
      if (shouldBeMember && globalThis.ATTestAI.flags(actor).getFlag(MODULE_ID, FLAGS.GROUP_ORDER) == null) await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.GROUP_ORDER, nextOrder);
      if (shouldBeMember) nextOrder += 10;
    }

    // Keep the old setting in sync for backwards compatibility with v0.1.0.
    await globalThis.ATTestAI.settings.set(MODULE_ID, "groupActors", JSON.stringify(values.selectedActorIds));

    ui.notifications.info("Adventurer's Tome settings saved.");
    this.activeTab = values.defaultLanding === "home" || values.nav[values.defaultLanding] ? values.defaultLanding : "home";
    await this.render({ parts: ["main"] });
  }

  static async _onOpenQuickNpc() {
    if (!game.user.isGM) return;
    const quickNpc = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.quickNpc;
    if (!quickNpc?.open) return ui.notifications.warn("Adventurer's Tome: Quick NPC is unavailable.");
    await quickNpc.open();
  }

  static async _onOpenImporter(_event, target) {
    if (!game.user.isGM) return;
    if (globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.transfer?.open) return globalThis.ATTestAI.modules.get(MODULE_ID).api.transfer.open({tab:"import",mode:target?.dataset?.importMode||"auto"});
    const mode = String(target?.dataset?.importMode || "auto");
    this.importMode = IMPORT_MODES[mode] ? mode : "auto";
    this.importError = "";
    this.importPreview = null;
    this.importLastResult = null;
    this.activeTab = "import";
    await this.render({ parts: ["main"] });
  }

  static async _onPreviewImport() {
    if (!game.user.isGM) return;
    const form = this.element?.querySelector(".at-import-form");
    if (!form) return;
    const data = new FormData(form);
    this.importMode = String(data.get("importMode") || "auto");
    this.importSourceName = String(data.get("importSourceName") || "").trim();
    this.importText = String(data.get("importText") || "");
    this.importError = "";
    this.importLastResult = null;
    try {
      this.importPreview = buildImportPreview({
        text: this.importText,
        mode: this.importMode,
        sourceName: this.importSourceName
      });
      ui.notifications.info(`Adventurer's Tome: Preview ready — ${this.importPreview.entries.length} item(s), no data changed yet.`);
    } catch (error) {
      this.importPreview = null;
      this.importError = error.message;
      console.warn("Adventurer's Tome | Import preview failed", error);
    }
    await this.render({ parts: ["main"] });
  }

  static async _onClearImport() {
    if (!game.user.isGM) return;
    this.importText = "";
    this.importSourceName = "";
    this.importPreview = null;
    this.importError = "";
    this.importLastResult = null;
    await this.render({ parts: ["main"] });
  }

  static async _onApplyImport() {
    if (!game.user.isGM || !this.importPreview?.entries?.length) return;
    const selections = {};
    for (const select of this.element?.querySelectorAll?.("[data-at-import-action]") || []) {
      selections[select.dataset.importKey] = select.value;
    }
    const linkSelections = {};
    for (const select of this.element?.querySelectorAll?.("[data-at-import-link-action]") || []) {
      linkSelections[select.dataset.importLinkKey] = select.value;
    }
    const createCount = Object.values(selections).filter((value) => value === "create").length;
    const updateCount = Object.values(selections).filter((value) => value === "update").length;
    const skipCount = Object.values(selections).filter((value) => value === "skip").length;
    const linkCount = Object.values(linkSelections).filter((value) => value === "apply").length;
    const proceed = await confirmDemoAction({
      title: "Apply Adventurer's Tome Import",
      content: `<p>Apply this import?</p><p><strong>${createCount}</strong> create · <strong>${updateCount}</strong> update · <strong>${skipCount}</strong> skip · <strong>${linkCount}</strong> cross-links</p><p>The preview itself has not changed any Foundry data. This transaction can be undone from Import History until another import is applied.</p>`
    });
    if (!proceed) return;

    this._bulkUpdating = true;
    try {
      const preview = this.importPreview;
      const result = await applyImportPreview(preview, selections, linkSelections);
      this.importLastResult = {
        ...result,
        sourceName: preview.sourceName,
        modeLabel: preview.modeLabel,
        hasFailures: Boolean(result.failed || result.linksFailed)
      };
      this.importPreview = null;
      this.importText = "";
      this.importSourceName = "";
      this.importError = "";
      const message = `Import complete: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped, ${result.linksApplied} cross-links${result.failed || result.linksFailed ? `, ${result.failed + result.linksFailed} failed` : ""}.`;
      if (result.failed) ui.notifications.warn(`Adventurer's Tome: ${message}`);
      else ui.notifications.info(`Adventurer's Tome: ${message}`);
      await this.render({ parts: ["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Import failed", error);
      this.importError = error.message;
      ui.notifications.error(`Adventurer's Tome import failed: ${error.message}`);
      await this.render({ parts: ["main"] });
    } finally {
      this._bulkUpdating = false;
    }
  }

  static async _onClearImportHistory() {
    if (!game.user.isGM || !getImportHistory().length) return;
    const proceed = await confirmDemoAction({
      title: "Clear Import History",
      content: "<p>Clear the Adventurer's Tome import audit history?</p><p>This does <strong>not</strong> delete any imported Journals.</p>"
    });
    if (!proceed) return;
    await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_HISTORY_SETTING, "[]");
    await this.render({ parts: ["main"] });
  }

  static async _onUndoLastImport() {
    if (!game.user.isGM || !getLastImportUndo()?.transactionId) return;
    const proceed = await confirmDemoAction({
      title: "Undo Last Tome Import",
      content: "<p>Undo the most recent Adventurer's Tome import transaction?</p><p>Newly created import Journals will be deleted and Tome-managed fields, text, and cross-links changed by that import will be restored.</p><p><strong>This only applies to the latest import transaction.</strong></p>"
    });
    if (!proceed) return;
    this._bulkUpdating = true;
    try {
      const result = await undoLastImport();
      this.importLastResult = null;
      ui.notifications.info(`Adventurer's Tome: Import undone — ${result.deleted} created entries removed, ${result.restored} existing documents restored.`);
      await this.render({ parts: ["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Undo import failed", error);
      ui.notifications.error(`Adventurer's Tome undo failed: ${error.message}`);
    } finally {
      this._bulkUpdating = false;
    }
  }

  static async _onGenerateSmallDemo() {
    if (!game.user.isGM) return;
    if (getDemoSummary().active) return ui.notifications.warn("Adventurer's Tome: Remove the current demo before generating another one.");
    const proceed = await confirmDemoAction({
      title: "Generate Small Ashen Road Demo",
      content: "<p>This creates a compact <strong>The Ashen Road</strong> original test dataset with Actors, sessions, quests, World entries, rules, facts, and relations.</p><p>Your current Tome presentation settings are saved and restored when the demo is removed.</p>"
    });
    if (!proceed) return;
    ui.notifications.info("Adventurer's Tome: Generating the Small Ashen Road Demo…");
    try {
      const result = await generateDemoCampaign("small");
      ui.notifications.info(`Small Ashen Road Demo ready: ${result.actors} Actors and ${result.journals} Journals.`);
      this.activeTab = "home";
      await this.render({ parts: ["main"] });
    } catch (error) {
      ui.notifications.error(`Adventurer's Tome demo generation failed: ${error.message}`);
    }
  }

  static async _onGenerateFullDemo() {
    if (!game.user.isGM) return;
    if (getDemoSummary().active) return ui.notifications.warn("Adventurer's Tome: Remove the current demo before generating another one.");
    const proceed = await confirmDemoAction({
      title: "Generate Full Ashen Road Demo",
      content: "<p>This creates a larger <strong>The Ashen Road</strong> stress-test dataset: party members, relation NPCs, many sessions, quests, locations, factions, items, lore entries, and demo rules.</p><p>Generation can take a few seconds. Existing non-demo Actors and Journals are not changed.</p>"
    });
    if (!proceed) return;
    ui.notifications.info("Adventurer's Tome: Generating the Full Ashen Road Demo…");
    try {
      const result = await generateDemoCampaign("full");
      ui.notifications.info(`Full Ashen Road Demo ready: ${result.actors} Actors and ${result.journals} Journals.`);
      this.activeTab = "home";
      await this.render({ parts: ["main"] });
    } catch (error) {
      ui.notifications.error(`Adventurer's Tome demo generation failed: ${error.message}`);
    }
  }

  static async _onRemoveDemo() {
    if (!game.user.isGM || !getDemoSummary().active) return;
    const proceed = await confirmDemoAction({
      title: "Remove Demo Campaign",
      content: "<p>Remove all documents and folders generated by Adventurer's Tome Demo Tools?</p><p><strong>Only data carrying the Tome demo flag is deleted.</strong> Your previous campaign presentation settings are restored.</p>"
    });
    if (!proceed) return;
    try {
      await removeDemoCampaign({ restoreSettings: true });
      ui.notifications.info("Adventurer's Tome demo data removed and previous presentation settings restored.");
      this.activeActorId = null;
      this.activeWorldId = null;
      this.profileEditing = false;
      this.worldEditing = false;
      this.activeTab = "settings";
      await this.render({ parts: ["main"] });
    } catch (error) {
      console.error("Adventurer's Tome | Demo cleanup failed", error);
      ui.notifications.error(`Adventurer's Tome demo cleanup failed: ${error.message}`);
    }
  }

  static async _onRunHealthCheck() {
    if (!game.user.isGM) return;
    this._healthReport = buildTomeHealthReport();
    const report = this._healthReport;
    if (report.healthy) ui.notifications.info(`Adventurer's Tome health check: ${report.summary}`);
    else ui.notifications.warn(`Adventurer's Tome health check: ${report.summary}`);
    this.settingsSection = "developer";
    await this.render({ parts: ["main"] });
  }

  static async _onRepairHealthIssues() {
    if (!game.user.isGM) return;
    const initial = this._healthReport || buildTomeHealthReport();
    if (!initial.repairable) {
      ui.notifications.info("Adventurer's Tome: No safe repairs are currently needed.");
      return;
    }
    const proceed = await confirmDemoAction({
      title: "Repair Adventurer's Tome",
      content: `<p>Apply ${initial.repairable} safe repair${initial.repairable === 1 ? "" : "s"}?</p><p>This removes stale references, broken links, invalid relation targets, and normalizes malformed Tome-owned metadata. It does not delete campaign Journals or Actors.</p>`
    });
    if (!proceed) return;
    this._bulkUpdating = true;
    try {
      const result = await repairTomeHealthIssues();
      this._healthReport = result.after;
      ui.notifications.info(`Adventurer's Tome: Repair complete. ${result.repaired} record change${result.repaired === 1 ? "" : "s"} applied.`);
    } catch (error) {
      console.error("Adventurer's Tome | Health repair failed", error);
      ui.notifications.error(`Adventurer's Tome health repair failed: ${error.message}`);
    } finally {
      this._bulkUpdating = false;
    }
    this.settingsSection = "developer";
    await this.render({ parts: ["main"] });
  }

  static async _onInitializeStructure() {
    if (!game.user.isGM) return;
    const bootstrap = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.folderQuickCreate?.bootstrap;
    if (bootstrap) {
      const result = await bootstrap();
      if (!result) return;
    } else {
      const root = await createJournalFolder("Adventurer's Tome");
      const worldFolder = await createJournalFolder("World", root);
      for (const name of ["Sessions", "Quests", "Rules"]) await createJournalFolder(name, root);
      for (const name of ["NPC", "NPC Groups", "Contacts", "Factions", "Items", "Locations", "Lore"]) {
        await createJournalFolder(name, worldFolder);
      }
    }
    ui.notifications.info("Adventurer's Tome standard campaign folders are ready.");
    await this.render({ parts: ["main"] });
  }
}

function registerSettings() {
  registerSetting("campaignTitle", { type: String, default: "Your Campaign" });
  registerSetting("campaignSubtitle", { type: String, default: "A living record of your adventures" });
  registerSetting("background", { type: String, default: DEFAULT_BACKGROUND });
  registerSetting("currentLocation", { type: String, default: "Greyhaven" });
  registerSetting("sessionLabel", { type: String, default: "Session" });
  registerSetting("welcomeTitle", { type: String, default: "The story continues…" });
  registerSetting("welcomeText", { type: String, default: "The road leads onward. Allies await, mysteries deepen, and legends are born." });

  // v0.12 GM / Campaign configuration. These settings affect Tome presentation only.
  registerSetting("campaignLogo", { type: String, default: "" });
  registerSetting("theme", { type: String, default: "tome" });
  registerSetting("sectionBackgrounds", { type: String, default: "{}" });
  registerSetting("homeLayout", { type: String, default: JSON.stringify(defaultHomeLayout()) });
  registerSetting("homeMode", { type: String, default: "dashboard" });
  registerSetting("homeHeroLayout", { type: String, default: "classic" });
  registerSetting("homeHeroHeight", { type: String, default: "standard" });
  registerSetting("homeHeroShade", { type: String, default: "balanced" });
  registerSetting("homeHeroFocus", { type: String, default: "center" });
  registerSetting("homeShowEnterButton", { type: Boolean, default: false });
  registerSetting("homeEnterTarget", { type: String, default: "sessions" });
  registerSetting("homeAtGlance", { type: Boolean, default: true });
  registerSetting("homeSidebarCampaign", { type: Boolean, default: true });
  registerSetting("homeSidebarQuickLinks", { type: Boolean, default: true });
  registerSetting("navConfig", { type: String, default: JSON.stringify(defaultNavConfig()) });
  registerSetting("defaultLanding", { type: String, default: "home" });
  registerSetting("groupHomeLimit", { type: Number, default: 3 });
  registerSetting("groupSort", { type: String, default: "manual" });
  registerSetting("defaultQuestStatus", { type: String, default: "active" });
  registerSetting("defaultWorldCategory", { type: String, default: "lore" });
  registerSetting("defaultTomeVisibility", { type: String, default: "inherit" });
  registerSetting("defaultTomeDiscovered", { type: Boolean, default: true });

  // Client-scoped: each user keeps their own Tome size, position, favorites, and navigation recents.
  registerSetting("windowState", { scope: "client", type: String, default: "" });
  registerSetting("favorites", { scope: "client", type: String, default: "[]" });
  registerSetting("recentItems", { scope: "client", type: String, default: "[]" });
  registerSetting("tomeTransparency", { scope: "client", type: Number, default: 0 });
  registerSetting("launcherPosition", { scope: "client", type: String, default: "" });

  // GM-private V13 user settings. These are intentionally not world-scoped:
  // other users get their own empty values rather than the GM's private data.
  registerSetting(PRIVATE_VAULT_SETTING, { scope: "user", type: String, default: "{}" });
  registerSetting(PRIVATE_REVEAL_SETTING, { scope: "user", type: String, default: "[]" });
  registerSetting(PRIVATE_IMPORT_HISTORY_SETTING, { scope: "user", type: String, default: "[]" });
  registerSetting(PRIVATE_IMPORT_UNDO_SETTING, { scope: "user", type: String, default: "" });
  registerSetting(PRIVATE_GM_WORKSPACE_SETTING, { scope: "user", type: String, default: "{\"scratchpad\":\"\",\"notes\":[],\"pads\":[],\"layout\":[],\"preset\":\"standard\"}" });

  // Legacy v0.1.0 storage. Hidden from Foundry settings and retained only so
  // existing worlds migrate cleanly when the GM next saves Campaign Settings.
  registerSetting("groupActors", { type: String, default: "[]" });

  // World-scoped state for the optional demo/test data generator.
  registerSetting("demoState", { type: String, default: "" });

  // Lightweight GM audit trail for Session / Quest imports.
  registerSetting("importHistory", { type: String, default: "[]" });
  registerSetting("lastImportUndo", { type: String, default: "" });
  registerSetting("revealQueue", { type: String, default: "[]" });
}

let tomeApp;

function getApp() {
  tomeApp ??= new AdventurersTomeApp();
  return tomeApp;
}

function installLauncher() {
  if (document.getElementById("adventurers-tome-launcher")) return;

  const button = document.createElement("button");
  button.id = "adventurers-tome-launcher";
  button.type = "button";
  button.title = `${game.i18n.localize("AT.Launch")} · Drag to move`;
  button.innerHTML = '<i class="fa-solid fa-book-open"></i><span>Adventurer\'s Tome</span>';
  document.body.appendChild(button);

  const defaultPos = () => ({ left: 14, top: Math.max(14, window.innerHeight - button.offsetHeight - 118) });
  const clampLauncher = (pos = {}) => {
    const width = button.offsetWidth || 150;
    const height = button.offsetHeight || 38;
    return {
      left: clamp(Number(pos.left ?? 14), 4, Math.max(4, window.innerWidth - width - 4)),
      top: clamp(Number(pos.top ?? defaultPos().top), 4, Math.max(4, window.innerHeight - height - 4))
    };
  };

  // Keep the launcher on a compositor transform while dragging. Updating
  // top/left forces layout on every pointer event and felt like the button was
  // trailing behind the cursor on some Foundry clients.
  let currentPos = { left: 14, top: defaultPos().top };
  const applyPos = (pos) => {
    currentPos = clampLauncher(pos);
    button.style.left = "0px";
    button.style.top = "0px";
    button.style.bottom = "auto";
    button.style.transform = `translate3d(${Math.round(currentPos.left)}px, ${Math.round(currentPos.top)}px, 0)`;
    globalThis.AdventurersTomeWindowDock?.launcherMoved(button);
    return { ...currentPos };
  };
  button._atRefreshPosition = () => applyPos(currentPos);

  const saved = safeJSONParse(globalThis.ATTestAI.settings.get(MODULE_ID, "launcherPosition"), null);
  applyPos(saved && typeof saved === "object" ? saved : defaultPos());

  let drag = null;
  let suppressNextClick = false;
  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: currentPos.left,
      originTop: currentPos.top,
      moved: false
    };
    button.classList.add("is-pointer-active");
    try { button.setPointerCapture?.(event.pointerId); } catch (_err) {}
  });

  button.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    event.preventDefault();
    button.classList.add("is-dragging");
    applyPos({ left: drag.originLeft + dx, top: drag.originTop + dy });
  });

  const finish = async (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const moved = drag.moved;
    drag = null;
    button.classList.remove("is-pointer-active", "is-dragging");
    try { button.releasePointerCapture?.(event.pointerId); } catch (_err) {}
    if (moved) {
      suppressNextClick = true;
      const pos = applyPos(currentPos);
      await globalThis.ATTestAI.settings.set(MODULE_ID, "launcherPosition", JSON.stringify(pos));
    }
  };

  button.addEventListener("pointerup", finish);
  button.addEventListener("pointercancel", finish);
  button.addEventListener("click", (event) => {
    if (suppressNextClick) {
      suppressNextClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    getApp().render(true);
  });
  button.addEventListener("contextmenu", async (event) => {
    event.preventDefault();
    await globalThis.ATTestAI.settings.set(MODULE_ID, "launcherPosition", "");
    applyPos(defaultPos());
    ui.notifications.info("Adventurer's Tome launcher position reset.");
  });
  window.addEventListener("resize", () => applyPos(currentPos));
  Hooks.callAll('adventurersTomeLauncherReady', button);
}

Hooks.once("init", () => {
  Handlebars.registerHelper('atImageSrc', tomeImageSource);
  document.addEventListener('error', event => rememberTomeImageFailure(event.target), true);
  registerSettings();
});

Hooks.once("ready", async () => {
  const atReadyToken = globalThis.AdventurersTomeStartup?.begin("tome-ready");
  try {
  if (game.user?.isGM) {
    try {
      const migration = await migrateLegacyPrivateData();
      if (migration.migrated) console.info(`Adventurer's Tome | Migrated ${migration.migrated} private GM record(s) into the V13 user vault.`);
    } catch (error) {
      console.error("Adventurer's Tome | Private data migration failed", error);
      ui.notifications.error("Adventurer's Tome: GM private-data migration failed. Your legacy data was not intentionally deleted; check the console before editing GM Notes.");
    }
  }
  const module = globalThis.ATTestAI.modules.get(MODULE_ID);
  if (!module) throw new Error("Adventurer's Tome module package was not found during ready.");
  if (!module.api || typeof module.api !== "object") module.api = {};
  const coreApi = {
    migratePrivateVaultSources: migrateLegacyPrivateData,
    privateFactStore:Object.freeze({
      read:(document)=>getPrivateOverlay(document).facts,
      write:(document,facts)=>setPrivateOverlay(document,{facts})
    }),
    open: () => getApp().render(true),
    openAdventure: async encounterId => {
      if (!game.user.isGM || game.system.id !== "genesys-vtt") return false;
      const app = getApp();
      if (app.activeTab !== "campaignToolsAdventures") app._pushNavigationState();
      app.activeAdventureEncounterId = encounterId;
      app.activeTab = "campaignToolsAdventures";
      await app.render({force: true, parts: ["main"]});
      return true;
    },
    app: () => getApp(),
    getGroup: () => getGroupActors(),
    getActorProfile: (actorOrId) => { const actor = typeof actorOrId === "string" ? game.actors.get(actorOrId) : actorOrId; return actor && canViewInTome(actor) ? getActorProfile(actor) : null; },
    getWorldProfile: (entryOrId) => { const entry = typeof entryOrId === "string" ? game.journal.get(entryOrId) : entryOrId; return entry && canViewInTome(entry) ? getWorldProfile(entry) : null; },
    getLinks: (document) => {
      if (!document || (!game.user.isGM && !canViewInTome(document))) return { sessions: [], quests: [], world: [], actors: [] };
      const links = getTomeLinks(document);
      if (game.user.isGM) return links;
      return {
        sessions: links.sessions.filter((id) => { const d = game.journal.get(id); return d && canViewInTome(d); }),
        quests: links.quests.filter((id) => { const d = game.journal.get(id); return d && canViewInTome(d); }),
        world: links.world.filter((id) => { const d = game.journal.get(id); return d && canViewInTome(d); }),
        actors: links.actors.filter((id) => { const d = game.actors.get(id); return d && canViewInTome(d); })
      };
    },
    getAccess: (document) => getTomeAccess(document),
    canView: (document, user = game.user) => canViewInTome(document, user),
    isRuleJournal: document => document?.documentName === "JournalEntry" && journalInSection(document,"rules"),
    ruleSearchText: page => stripMarkup(page.text?.content || page.text?.markdown || ""),
    imageSource: tomeImageSource,
    usesTomeAccess: (document) => {
      const flags = globalThis.ATTestAI.flags(document);
      return Boolean((document?.documentName === "JournalEntry" && inferJournalRefKey(document)) ||
        [FLAGS.ACCESS, "vaultInboxV1", "chronicleV1", "semanticProjection"].some(key => flags?.getFlag?.(MODULE_ID, key)));
    },
    resolveEntry: (refKey) => {
      const document = resolveTomeRefKey(refKey);
      return canViewInTome(document) ? document : null;
    },
    setAccess: async (document, access = {}) => {
      if (!game.user.isGM) throw new Error("Only a GM can change Adventurer's Tome access metadata.");
      if (!globalThis.ATTestAI.flags(document)?.setFlag) throw new Error("A Foundry Document is required.");
      const notes = Array.isArray(access.notes) ? access.notes.map(normalizeGmNote) : normalizeGmNotes(access);
      const result = await saveTomeAccess(document, { visibility: access.visibility, discovered: access.discovered !== false, notes });
      if (tomeApp?.rendered) await tomeApp.render({ parts: ["main"] });
      return result;
    },
    currentContext: () => {
      const app = getApp();
      const refKey = String(app?._currentTomeRef?.() || "");
      const meta = tomeRefMeta(refKey);
      if (!meta) return null;
      return {
        refKey,
        uuid: String(meta.document?.uuid || ""),
        documentName: String(meta.document?.documentName || ""),
        name: String(meta.name || meta.document?.name || ""),
        category: String(meta.category || ""),
        icon: String(meta.icon || "fa-book"),
        img: String(meta.img || "")
      };
    },
    refForDocument: (documentOrUuid) => {
      let document = documentOrUuid;
      if (typeof documentOrUuid === "string") {
        try { document = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.universalDocuments?.resolve?.(documentOrUuid) || fromUuidSync?.(documentOrUuid) || null; }
        catch (_err) { document = globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.universalDocuments?.resolve?.(documentOrUuid) || null; }
      }
      return tomeRefForDocument(document);
    },
    getRefMeta: (refKey) => {
      const meta = tomeRefMeta(refKey);
      if (!meta) return null;
      return {
        refKey: meta.refKey,
        type: meta.type,
        id: meta.id,
        uuid: String(meta.document?.uuid || ""),
        documentName: String(meta.document?.documentName || ""),
        name: String(meta.name || ""),
        category: String(meta.category || ""),
        icon: String(meta.icon || "fa-book"),
        summary: String(meta.summary || ""),
        img: String(meta.img || "")
      };
    },
    openRef: async (refKey, { record = true } = {}) => {
      const app = getApp();
      if (!app.rendered) await app.render(true);
      return app._openRefKey(String(refKey || ""), { record });
    },
    openGmDashboard: async () => {
      if (!game.user.isGM) throw new Error("Only a GM can open Tome GM tools.");
      const app = getApp();
      if (!app.rendered) await app.render(true);
      if (app.activeTab !== "gmDashboard") app._pushNavigationState?.();
      app.activeTab = "gmDashboard";
      await app.render({ parts: ["main"] });
      return true;
    },
    openQuickCapture: async () => {
      if (!game.user.isGM) throw new Error("Only a GM can open Quick Capture.");
      const app = getApp();
      if (!app.rendered) await app.render(true);
      app._quickCaptureSourceRef = app._currentTomeRef?.() || "";
      if (app.activeTab !== "quickCapture") app._pushNavigationState?.();
      app.activeTab = "quickCapture";
      await app.render({ parts: ["main"] });
      requestAnimationFrame(() => app.element?.querySelector('[name="captureTitle"]')?.focus?.());
      return true;
    },
    openRevealQueue: async () => {
      if (!game.user.isGM) throw new Error("Only a GM can open Reveal Queue.");
      const app = getApp();
      if (!app.rendered) await app.render(true);
      if (app.activeTab !== "revealQueue") app._pushNavigationState?.();
      app.activeTab = "revealQueue";
      await app.render({ parts: ["main"] });
      return true;
    },
    openNotebook: async () => {
      if (!game.user.isGM) throw new Error("Only a GM can open the GM workspace.");
      const app = getApp();
      if (!app.rendered) await app.render(true);
      if (app.activeTab !== "campaignToolsAssistant") app._pushNavigationState?.();
      app.activeTab = "campaignToolsAssistant";
      await app.render({ parts: ["main"] });
      requestAnimationFrame(() => app.element?.querySelector("[data-at-campaign-scratchpad]")?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
      return true;
    },
    openPrivateVault: async (actorOrId) => {
      const notesUI=globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVaultUI;
      if(notesUI){const actor=typeof actorOrId==="string"?game.actors.get(actorOrId):actorOrId;return notesUI.open(actor);}
      if (!game.user.isGM) throw new Error("Only a GM can open the Private Vault.");
      const actor = typeof actorOrId === "string" ? game.actors.get(actorOrId) : actorOrId;
      if (!actor) throw new Error("Private Vault Actor not found.");
      const app = getApp();
      if (!app.rendered) await app.render(true);
      app._pushNavigationState?.();
      app.activeActorId = actor.id;
      app._privateVaultActorId = actor.id;
      app.activeTab = "profile";
      app.profileEditing = true;
      await app.render({ parts: ["main"] });
      ui.notifications.info(`Private Vault opened for ${actor.name}. GM-only Facts and Relations are marked in the profile editor; GM Notes remain private.`);
      return true;
    },
    quickCapture: async ({ refKey = "", title = "", body = "", type = "reminder", pinned = false, trigger = "", sessionTarget = null } = {}) => {
      if (!game.user.isGM) throw new Error("Only a GM can use Quick Capture.");
      const rawTitle = String(title || "").trim();
      const rawBody = String(body || "").trim();
      if (!rawTitle && !rawBody) throw new Error("Quick Capture needs a title or note.");

      let document = refKey ? resolveTomeRefKey(String(refKey)) : null;
      if (!document) document = await ensureQuickCaptureInbox();

      const access = getTomeAccess(document);
      const targetSession = Number(sessionTarget || 0);
      const note = normalizeGmNote({
        title: rawTitle || "Quick Capture",
        body: rawBody,
        type: String(type || "reminder"),
        pinned: Boolean(pinned),
        trigger: String(trigger || "").trim(),
        sessionTarget: Number.isFinite(targetSession) && targetSession > 0 ? Math.floor(targetSession) : null,
        status: "open"
      });
      const shared=globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault;
      if(shared)await shared.addNote(document,note);
      else await setPrivateOverlay(document, { notes: [note, ...access.notes] });
      if (tomeApp?.rendered) await tomeApp.render({ parts: ["main"] });
      const payload = {
        documentUuid: String(document.uuid || ""),
        documentName: String(document.name || "GM Quick Capture Inbox"),
        refKey: tomeRefForDocument(document),
        noteId: note.id
      };
      Hooks.callAll("adventurersTomeQuickCaptureSaved", payload);
      return payload;
    },
    getFavorites: () => getFavoriteRefs(),
    getRecentItems: () => getRecentRefs(),
    setLinks: async (document, links = {}) => {
      if (!game.user.isGM) throw new Error("Only a GM can change Adventurer's Tome links.");
      if (!globalThis.ATTestAI.flags(document)?.setFlag) throw new Error("A Foundry Document is required.");
      await globalThis.ATTestAI.flags(document).setFlag(MODULE_ID, FLAGS.LINKS, links);
      if (tomeApp?.rendered) await tomeApp.render({ parts: ["main"] });
      return getTomeLinks(document);
    },
    setActorProfile: async (actorOrId, profile = {}) => {
      if (!game.user.isGM) throw new Error("Only a GM can change Adventurer's Tome profiles.");
      const actor = typeof actorOrId === "string" ? game.actors.get(actorOrId) : actorOrId;
      if (!actor) throw new Error("Actor not found.");
      const facts = Array.isArray(profile.facts) ? profile.facts : [];
      const relations = Array.isArray(profile.relations) ? profile.relations : [];
      await saveActorProfile(actor, {
        ...profile,
        facts: facts.filter((fact) => factVisibility(fact?.visibility) !== "gm"),
        relations: relations.filter((relation) => factVisibility(relation?.visibility) !== "gm")
      });
      await setPrivateOverlay(actor, { facts: facts.filter((fact) => factVisibility(fact?.visibility) === "gm"), relations: relations.filter((relation) => factVisibility(relation?.visibility) === "gm") });
      if (tomeApp?.rendered) await tomeApp.render({ parts: ["main"] });
      return getActorProfile(actor);
    },
    setWorldProfile: async (entryOrId, profile = {}) => {
      if (!game.user.isGM) throw new Error("Only a GM can change Adventurer's Tome world profiles.");
      const entry = typeof entryOrId === "string" ? game.journal.get(entryOrId) : entryOrId;
      if (!entry) throw new Error("Journal entry not found.");
      const facts = Array.isArray(profile.facts) ? profile.facts : [];
      await globalThis.ATTestAI.flags(entry).setFlag(MODULE_ID, FLAGS.WORLD_PROFILE, { ...profile, facts: facts.filter((fact) => factVisibility(fact?.visibility) !== "gm") });
      await setPrivateOverlay(entry, { facts: facts.filter((fact) => factVisibility(fact?.visibility) === "gm") });
      if (tomeApp?.rendered) await tomeApp.render({ parts: ["main"] });
      return getWorldProfile(entry);
    },
    previewImport: ({ text = "", mode = "auto", sourceName = "" } = {}) => { if (!game.user.isGM) throw new Error("Only a GM can preview Tome imports."); return buildImportPreview({ text, mode, sourceName }); },
    applyImport: async (preview, selections = {}, linkSelections = {}, options = {}) => applyImportPreview(preview, selections, linkSelections, options),
    undoLastImport: async () => undoLastImport(),
    getImportHistory: () => { if (!game.user.isGM) return []; return getImportHistory(); },
    getImportHistoryView: () => { if (!game.user.isGM) return []; return getImportHistoryView(); },
    hasImportUndo: () => Boolean(game.user.isGM && getLastImportUndo()?.transactionId),
    clearImportHistory: async () => { if (!game.user.isGM) throw new Error("Only a GM can clear import history."); await globalThis.ATTestAI.settings.set(MODULE_ID, PRIVATE_IMPORT_HISTORY_SETTING, "[]"); },
    exportPortable: ({ playerSafe = false } = {}) => { if (!game.user.isGM) throw new Error("Only a GM can export Tome campaign data."); return buildPortableTomeExport({ playerSafe }); },
    exportBackup: () => { if (!game.user.isGM) throw new Error("Only a GM can export a private Tome backup."); return buildFullTomeBackup(); },
    getGmNextSession: () => game.user.isGM ? nextGmSessionNumber() : 0,
    getGmNotebook: () => { if (!game.user.isGM) return { rows: [], nextSession: 0, stats: {} }; return buildGmNotebookRows(); },
    getRevealQueue: () => { if (!game.user.isGM) return { queued: [], recent: [], queuedCount: 0, recentCount: 0 }; return buildRevealQueueView(); },
    queueReveal: async (refKey) => { if (!game.user.isGM) throw new Error("Only a GM can queue reveals."); return queueRevealRef(refKey); },
    quickCaptureInbox: () => game.user.isGM ? getQuickCaptureInbox() : null,
    generateDemo: async (variant = "small") => generateDemoCampaign(variant === "full" ? "full" : "small"),
    removeDemo: async () => removeDemoCampaign({ restoreSettings: true }),
    getDemoSummary: () => getDemoSummary(),
    healthCheck: ({ repair = false } = {}) => { if (!game.user.isGM) throw new Error("Only a GM can run Tome health diagnostics."); return repair ? repairTomeHealthIssues() : buildTomeHealthReport(); },
    setGroupMember: async (actorOrId, enabled = true) => {
      if (!game.user.isGM) throw new Error("Only a GM can change Adventurer's Tome group membership.");
      const actor = typeof actorOrId === "string" ? game.actors.get(actorOrId) : actorOrId;
      if (!actor) throw new Error("Actor not found.");
      await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.GROUP_MEMBER, Boolean(enabled));
      if (enabled && globalThis.ATTestAI.flags(actor).getFlag(MODULE_ID, FLAGS.GROUP_ORDER) == null) {
        await globalThis.ATTestAI.flags(actor).setFlag(MODULE_ID, FLAGS.GROUP_ORDER, (getGroupActors().length + 1) * 10);
      }
      if (tomeApp?.rendered) await tomeApp.render({ parts: ["main"] });
      return actor;
    },
    moduleId: MODULE_ID
  };
  Object.assign(module.api, coreApi);
  Hooks.callAll?.("adventurersTomeCoreApiReady", module.api);

  installLauncher();
  globalThis.AdventurersTomeStartup?.count("tome-ready","coreApiPublished");

  // qa.36 — token UX: Private Vault access belongs at the token, not in a
  // monolithic GM workspace. The HUD action is GM-only and opens the canonical
  // Actor-backed Tome profile editor where GM-only facts/relations and notes
  // are stored in the private user vault.
  Hooks.on("renderTokenHUD", (_hud, html) => {
    if (!game.user?.isGM) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    if (!root || root.querySelector?.("[data-at-token-private-vault]")) return;
    const token = _hud?.object || canvas?.tokens?.placeables?.find?.((entry) => entry?.id === _hud?.object?.id) || null;
    const actor = token?.actor || token?.document?.actor || null;
    if (!actor) return;
    const column = root.querySelector?.(".col.left") || root.querySelector?.(".left") || root;
    const control = document.createElement("div");
    control.className = "control-icon";
    control.dataset.atTokenPrivateVault = "true";
    control.title = `Private Vault — ${actor.name}`;
    control.innerHTML = '<i class="fa-solid fa-vault"></i>';
    control.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      try { await globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.openPrivateVault?.(actor); }
      catch (error) {
        console.error("Adventurer's Tome | Could not open token Private Vault", error);
        ui.notifications.warn("Adventurer's Tome: Could not open Private Vault for this token.");
      }
    });
    column.appendChild(control);
  });

  globalThis.ATTestAI.socket.on(`module.${MODULE_ID}`, async (payload = {}) => {
    if (payload?.type !== "showTomeRef" || game.user.isGM) return;
    const sender = game.users?.get?.(String(payload.senderId || ""));
    if (!sender?.isGM) return;
    const refKey = String(payload.refKey || "").trim();
    let targetDocument = resolveTomeRefKey(refKey);
    // Permission changes can make a previously absent Document arrive here.
    // Wait for normal Foundry synchronization before opening the presentation.
    for (let attempt = 0; attempt < 5 && (!targetDocument || !canViewInTome(targetDocument)); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      targetDocument = resolveTomeRefKey(refKey);
    }
    if (!targetDocument || !canViewInTome(targetDocument)) return;
    const app = getApp();
    if (!app.rendered) await app.render(true);
    await app._openRefKey(refKey, { record: true });
    ui.notifications.info(`${targetDocument.name} was revealed by the GM.`);
  });
  console.log(`Adventurer's Tome | v${globalThis.ATTestAI.modules.get(MODULE_ID)?.version || "?"} ready for Foundry VTT ${game.version}`);
  } finally { globalThis.AdventurersTomeStartup?.end(atReadyToken); }
});

// Keep an open Tome in sync with generic Foundry document changes. Debounce
// external bulk edits so a large import or another module cannot trigger a
// render storm across dozens of create/update hooks.
//
// IMPORTANT: autosave must never end a live authoring session. Journal updates
// can fan out through Registry -> Discovery -> Campaign refresh hooks. While any
// Tome rich-text editor owns focus, queue that refresh instead of replacing the
// DOM under the caret. The queued refresh runs once editing has genuinely ended.
let tomeRefreshTimer = null;
let tomeRefreshPending = false;
let tomeFullRefreshPending = false;
let tomeRefreshRunning = false;

function tomeHasActiveAuthoring() {
  if (tomeApp?.profileEditing || tomeApp?.worldEditing || Number(tomeApp?._atRichEditingCount || 0) > 0) return true;
  const root = document.querySelector("#adventurers-tome-app");
  return Boolean(root?.querySelector(
    "[data-at-af-editing='true'], [data-at-ep-editing='true'], [data-at-wie-rich-editing='true'], .at-wie-rich-editor[contenteditable='true'], [data-at-ep-editor][contenteditable='true']"
  ));
}

function scheduleTomeRefresh(document,changes,options={}) {
  if(options.adventurersTomeReviewDecision || document?.reviewDecision) return;
  if (!tomeApp?.rendered) return;
  tomeRefreshPending = true;
  tomeFullRefreshPending ||= !options.adventurersTomeDerivedLinks;
  if(tomeRefreshRunning)return;

  if (tomeApp._bulkUpdating || tomeHasActiveAuthoring()) {
    tomeRefreshPending = true;
    clearTimeout(tomeRefreshTimer);
    tomeRefreshTimer = null;
    return;
  }

  clearTimeout(tomeRefreshTimer);
  tomeRefreshTimer = setTimeout(() => {
    tomeRefreshTimer = null;

    if (!tomeApp?.rendered) {
      tomeRefreshPending = tomeFullRefreshPending = false;
      return;
    }

    if (tomeApp._bulkUpdating || tomeHasActiveAuthoring()) {
      tomeRefreshPending = true;
      return;
    }

    const full=tomeFullRefreshPending;
    tomeRefreshPending = tomeFullRefreshPending = false;
    tomeRefreshRunning=true;
    tomeApp._refreshIndexRegions({checkView:full})
      .catch(error=>console.error("Adventurer's Tome | Background refresh failed",error))
      .finally(()=>{tomeRefreshRunning=false;flushQueuedTomeRefresh();});
  }, 90);
}

function flushQueuedTomeRefresh() {
  if (!tomeRefreshPending || !tomeApp?.rendered) return;
  if (tomeApp._bulkUpdating || tomeHasActiveAuthoring()) return;
  scheduleTomeRefresh(null,null,{adventurersTomeDerivedLinks:!tomeFullRefreshPending});
}

function scheduleIndexViewRefresh() {scheduleTomeRefresh(null,null,{adventurersTomeDerivedLinks:true});}
for (const hook of ["adventurersTomeVaultLockChanged", "adventurersTomePrivateNotesChanged", "updateUser", "updateWorld"]) {
  Hooks.on(hook, () => {
    if (game.system?.id !== "genesys-vtt" || !tomeApp?.rendered) return;
    if (!game.user?.isGM || !globalThis.ATTestAI.modules.get(MODULE_ID)?.api?.privateVault?.allowed()) {
      tomeApp.element?.querySelectorAll("[data-gap-private-biography], [data-gap-private-extension]").forEach(node => node.remove());
    }
    if (["profile", "worldProfile", "campaignToolsAdventures"].includes(tomeApp.activeTab)) scheduleTomeRefresh();
  });
}

Hooks.on("genesysVttRelationshipsChanged", () => {
  if (game.system?.id === "genesys-vtt" && tomeApp?.rendered && tomeApp.activeTab === "profile" && !tomeApp.profileEditing) {
    scheduleTomeRefresh(null, null, {adventurersTomeDerivedLinks:true});
  }
});

for (const hookName of ["createActor", "updateActor", "deleteActor", "createJournalEntry", "updateJournalEntry", "deleteJournalEntry", "createJournalEntryPage", "updateJournalEntryPage", "deleteJournalEntryPage"]) {
  Hooks.on(hookName, scheduleTomeRefresh);
}
Hooks.on("adventurersTomeCampaignDiscoveryUpdated", scheduleIndexViewRefresh);
Hooks.on("adventurersTomeContactProjectionUpdated", scheduleIndexViewRefresh);
Hooks.on("adventurersTomeRelationshipEvidenceUpdated", scheduleIndexViewRefresh);
Hooks.on('adventurersTomeIndexViewChanged',scheduleIndexViewRefresh);
Hooks.on("adventurersTomePartyTravelChanged", () => {
  if (!tomeApp?.rendered) return;
  if (tomeApp.activeTab === "home") refreshHomePartyLocation(tomeApp.element);
  else scheduleTomeRefresh();
});
Hooks.on("adventurersTomeAuthoringEditingChanged", ({ active } = {}) => {
  if (!active) window.setTimeout(flushQueuedTomeRefresh, 0);
});
Hooks.on("adventurersTomeAuthoringSaveSettled", () => window.setTimeout(flushQueuedTomeRefresh, 0));


// Invalidate before the next view prepares, including review writes and hidden-app edits.
for (const event of ["createActor", "updateActor", "deleteActor", "createJournalEntry", "updateJournalEntry", "deleteJournalEntry", "createJournalEntryPage", "updateJournalEntryPage", "deleteJournalEntryPage", "createFolder", "updateFolder", "deleteFolder", "updateUser", "updateSetting", "updateWorld", "adventurersTomeCampaignDiscoveryUpdated", "adventurersTomeContactProjectionUpdated", "adventurersTomeRelationshipEvidenceUpdated"]) Hooks.on(event, (...args) => {if(event === 'updateSetting' && tomePresentationOnlySetting(args[0]))return;invalidateTomeViewRows();});
