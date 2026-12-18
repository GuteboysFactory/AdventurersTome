import {applyForgeActorArt, applyForgeTokenArt, fillAdversaryCardArt} from "./genesys-adversary-art.mjs";

const GENESYS_ID = "genesys-vtt";
const TOME_ID = "adventurers-tome";

export function installGenesysAdversaries(game, target, warn) {
  const mod = game.modules.get(TOME_ID);
  if (!mod?.active || game.system.id !== GENESYS_ID || !mod.api) return null;
  if (mod.api.genesysAdversaries) return mod.api.genesysAdversaries;

  const provider = () => {
    const service = game.genesysAdversaries;
    return service?.version === 1 && ["openLibrary", "acceptsDrop", "openPortraitDrop"]
      .every(method => typeof service[method] === "function") ? service : null;
  };
  const observedCards = new WeakSet();
  function decorateLibrary() {
    const dialog = target.querySelector?.("dialog.genesys-adversary-library");
    const cards = fillAdversaryCardArt(dialog);
    if (!cards || observedCards.has(cards)) return;
    observedCards.add(cards);
    const observer = new MutationObserver(() => {
      if (cards.isConnected) fillAdversaryCardArt(dialog);
      else observer.disconnect();
    });
    observer.observe(cards, {childList: true});
  }
  const canOpen = () => mod.active && game.system.id === GENESYS_ID && Boolean(
    provider() && game.user?.isGM && game.user.id === game.users?.activeGM?.id
  );
  const api = Object.freeze({
    version: 1,
    canOpen,
    get handlesCanvasDrop() {
      return mod.api?.genesysAdversaries === api && canOpen();
    },
    acceptsCanvasDrop(event) {
      return api.handlesCanvasDrop && provider().acceptsDrop(event) === true;
    },
    async openLibrary() {
      if (!canOpen()) throw Error("Adversary Library is available to the active Genesys GM.");
      const result = await provider().openLibrary();
      decorateLibrary();
      return result;
    }
  });

  target.addEventListener("dragover", event => {
    if (!api.acceptsCanvasDrop(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, true);
  target.addEventListener("drop", async event => {
    if (!api.acceptsCanvasDrop(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const [file] = event.dataTransfer.files;
    if (event.dataTransfer.files.length !== 1) {
      warn("Drop one portrait at a time.");
      return;
    }
    try {
      await provider().openPortraitDrop({file, clientX: event.clientX, clientY: event.clientY});
      decorateLibrary();
    } catch (error) {
      warn(error.message);
    }
  }, true);
  mod.api.genesysAdversaries = api;
  return api;
}

function mountDirectoryButton(app, html) {
  const api = game.modules.get(TOME_ID)?.api?.genesysAdversaries;
  const root = html?.[0] ?? html ?? app?.element;
  const header = root?.querySelector?.(".directory-header");
  if (!api?.canOpen() || !header || header.querySelector("[data-gv-library], [data-at-genesys-library]")) return;
  const button = header.ownerDocument.createElement("button");
  button.type = "button";
  button.dataset.atGenesysLibrary = "";
  button.textContent = "Adversary Library";
  button.addEventListener("click", () => api.openLibrary().catch(error => ui.notifications.warn(error.message)));
  header.append(button);
}

if (globalThis.Hooks) {
  Hooks.once("adventurersTomeCoreApiReady", () => {
    if (installGenesysAdversaries(game, document, message => ui.notifications.warn(message))) {
      Hooks.on("renderActorDirectory", mountDirectoryButton);
      Hooks.on("preCreateActor", applyForgeActorArt);
      Hooks.on("preCreateToken", applyForgeTokenArt);
    }
  });
  Hooks.once("ready", () => queueMicrotask(() => mountDirectoryButton(ui.actors)));
}
