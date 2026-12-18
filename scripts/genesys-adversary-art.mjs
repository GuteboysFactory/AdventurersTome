const SYSTEM = "genesys-vtt";
const ROOT = "modules/adventurers-tome/assets/genesys-adversaries";
const roles = new Set(["minion", "rival", "nemesis"]);
const groups = {
  artisan: "artisan blacksmith",
  archer: "archer deepwood-archer viper-legion-archer",
  militia: "town-guard militia soldier lorimor-marine",
  barmaid: "barmaid tavern-server",
  necromancer: "necromancer witch-and-warlock",
  dragon: "young-dragon feral-dragon ancient-dragon",
  farmer: "farmer",
  villager: "villager laborer",
  merchant: "merchant tamalir-guildmaster",
  innkeeper: "innkeeper",
  healer: "healer priest-of-kellos",
  scholar: "scholar gnome-minstrel",
  noble: "noble",
  knight: "veteran guard-captain baronial-knight lost-knight sword-poet",
  scout: "scout",
  outlaw: "bandit thief smuggler bandit-leader assassin thieves-guild-cutpurse",
  pirate: "pirate",
  goblin: "goblin goblin-witcher splig-king-of-all-goblins",
  dwarf: "dwarf-guilder kennsir-dwarf",
  hound: "barghest",
  mount: "beast-of-burden riding-beast war-mount",
  snake: "giant-snake",
  griffin: "flying-mount",
  scorpion: "scorpion-swarm",
  manticore: "manticore",
  mage: "court-mage greyhaven-wizard storm-sorceress",
  shaman: "orc-spiritspeaker onoit-shaman naga-priestess",
  fae: "true-fae",
  elemental: "lava-elemental djinn minor-elemental",
  construct: "ironbound rune-golem dimora",
  flora: "carnivorous-flora",
  orc: "orc-outrider berserker weik-warrior",
  ogre: "ogre",
  beastfolk: "ferrox beastman makhim singhara-hunter singhara-pridelord wendigo",
  elf: "deep-elf ice-blood-warrior",
  kobold: "kobold dragon-hybrid",
  siren: "siren",
  reanimate: "death-knight reanimate",
  wraith: "wraith specter dwarf-ancestral-specter shade bloodsister-and-nightseer",
  infernal: "flesh-ripper grotesque spined-thresher",
  guardian: "aymhelin-scion forest-guardian",
  wyrm: "ice-wyrm",
  giant: "giant",
  "sea-beast": "wyrm-of-the-deep merriod",
  "cat-mount": "leonx leonx-rider",
  salamander: "salamander gurak-tol",
  "dragon-hunter": "dwarven-dragon-hunter",
  vampire: "lord-of-bilehall"
};
const exact = new Map(Object.entries(groups).flatMap(([art, names]) => names.split(" ").map(name => [name, art])));
const categoryArt = {
  "guards-soldiers": "militia", outlaws: "outlaw", specialists: "mage", townsfolk: "villager",
  "beasts-mounts": "mount", constructs: "construct", dragons: "dragon", elementals: "elemental",
  fae: "fae", "people-humanoids": "villager", "plants-forest-beings": "guardian", undead: "wraith",
  "ynfernael-creatures": "infernal"
};
const titlePatterns = [
  ["archer", /archer|bowman|marksman/], ["knight", /knight|captain|paladin/], ["militia", /guard|militia|soldier|sentry|marine/],
  ["scout", /hunt|ranger|scout/], ["artisan", /artisan|smith|carpenter/], ["barmaid", /barmaid|servant|waitress/],
  ["innkeeper", /innkeep|tavern|bartender/], ["farmer", /farmer|herder/], ["merchant", /merchant|trader|guilder|peddler/],
  ["healer", /healer|cleric|priest/], ["noble", /noble|mayor|aristocrat/], ["scholar", /scholar|scribe|librarian/],
  ["necromancer", /necromancer/], ["mage", /mage|wizard|sorcer|warlock/], ["shaman", /shaman|spiritspeak/],
  ["pirate", /pirate|corsair/], ["outlaw", /bandit|thief|assassin|outlaw|smuggl/],
  ["goblin", /goblin/], ["dwarf", /dwar/], ["orc", /orc/], ["kobold", /kobold/], ["ogre", /ogre/],
  ["wyrm", /ice-wyrm/], ["dragon", /dragon|drake|wyvern|wyrm/],
  ["snake", /snake|serpent|cobra/], ["siren", /siren|mermaid/], ["hound", /wolf|hound|dog/],
  ["scorpion", /scorpion|spider|crab/], ["giant", /giant|troll/],
  ["elemental", /elemental|djinn/], ["construct", /golem|construct/], ["reanimate", /skeleton|zombie|ghoul/],
  ["wraith", /wraith|ghost|specter|wight/], ["flora", /plant|flora|flytrap/], ["mount", /horse|mount/]
];

function slug(value) {
  return String(value ?? "").normalize("NFKD").toLowerCase().replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function defaultAdversaryArt({name, category, sourceId, role} = {}) {
  const title = slug(name);
  const template = exact.get(String(sourceId ?? "").split(":").at(-1)) ?? exact.get(title);
  const byName = titlePatterns.find(([, pattern]) => pattern.test(title))?.[0];
  const art = template ?? byName ?? categoryArt[slug(category)] ?? (role === "minion" ? "militia" : "villager");
  return ROOT + "/" + art + ".webp";
}

export function isDefaultAdversaryImage(path) {
  return !path || /(?:^|\/)icons\/svg\/mystery-man\.svg$/.test(path) ||
    /(?:^|\/)systems\/genesys-vtt\/assets\/items\/v1775\/actor-human\.svg$/.test(path);
}

export function fillAdversaryCardArt(dialog) {
  const cards = dialog?.querySelector("main[data-cards]");
  if (!cards) return;
  const refresh = () => {
    for (const card of cards.querySelectorAll(".adversary-card")) {
      const img = card.querySelector("img");
      if (!img || !isDefaultAdversaryImage(img.getAttribute("src"))) continue;
      const name = card.querySelector("strong")?.textContent;
      const [role, category] = (card.querySelector("span")?.textContent ?? "").split(" · ");
      img.src = defaultAdversaryArt({name, role, category});
      img.dataset.atDefaultAdversaryArt = "";
    }
  };
  refresh();
  return cards;
}

export function applyForgeActorArt(actor) {
  const flags = actor.flags?.[SYSTEM];
  if (!flags?.adversaryForge || !roles.has(actor.system?.role) || !isDefaultAdversaryImage(actor.img)) return;
  const source = flags.adversarySource;
  const img = defaultAdversaryArt({name: actor.name, role: actor.system.role, sourceId: source?.id, category: source?.category});
  const data = {img};
  if (isDefaultAdversaryImage(actor.prototypeToken?.texture?.src)) data["prototypeToken.texture.src"] = img;
  actor.updateSource(data);
}

export function applyForgeTokenArt(token) {
  const actor = token.actor ?? token.baseActor;
  if (!actor || !roles.has(actor.system?.role) || !isDefaultAdversaryImage(actor.img) ||
      !isDefaultAdversaryImage(token.texture?.src)) return;
  const flags = actor.flags?.[SYSTEM];
  const source = flags?.adversarySource ?? flags?.adversaryTemplate;
  token.updateSource({"texture.src": defaultAdversaryArt({
    name: actor.name, role: actor.system.role, sourceId: source?.id, category: source?.category
  })});
}
