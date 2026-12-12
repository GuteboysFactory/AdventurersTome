const ID = "adventurers-tome";
const directory = `modules/${ID}/assets/dice/`;
const recordings = ["roll-2.wav", "roll-3.wav", "roll-1.wav"];
const voiceDelay = .075;
const voiceGain = .62;
const banks = new Map();
const voiceBags = new Map();
let localContext;
let unlockRegistered = false;
let lastPlayback;

async function unlockAudio() {
  if (!globalThis.AudioContext) return;
  if (!localContext) {
    localContext = new AudioContext();
    for (const file of banks.keys()) void loadBank(file);
  }
  if (localContext.state !== "running") await localContext.resume();
}

export function initializeDiceAudio() {
  if (unlockRegistered || !globalThis.AudioContext) return;
  unlockRegistered = true;
  const unlock = event => {
    if (!event.isTrusted || globalThis.navigator?.userActivation?.isActive === false ||
        !game.settings.get(ID, "diceSound")) return;
    void unlockAudio().catch(() => {});
  };
  window.addEventListener("pointerup", unlock, {capture: true, passive: true});
  window.addEventListener("keydown", unlock, {capture: true, passive: true});
  for (const recording of recordings) void loadBank(directory + recording);
  void loadBank(directory + "token.wav");
}

function loadBank(file) {
  if (!globalThis.AudioContext) return Promise.resolve(null);
  let bank = banks.get(file);
  if (!bank) {
    const route = /^(https?:\/\/|\/)/i.test(file) ? file : foundry.utils.getRoute(file);
    bank = {bytes: fetch(route).then(response => response.ok ? response.arrayBuffer() : null).catch(() => null)};
    banks.set(file, bank);
  }
  // Prefetch file bytes at startup and decode only once the browser has accepted input.
  const context = localContext;
  if (!context) return Promise.resolve(null);
  return bank.decoded ??= bank.bytes.then(bytes => bytes && context.decodeAudioData(bytes))
    .then(buffer => (bank.buffer = buffer)).catch(() => null);
}

function play(file, gain, {offset = 0, duration, rate = 1, pan = 0, maxDelay = 120, delay = 0} = {}) {
  if (localContext?.state !== "running" || gain <= 0) return Promise.resolve(false);
  const requested = performance.now();
  return loadBank(file).then(buffer => {
    if (!buffer || localContext.state !== "running" || performance.now() - requested > maxDelay || offset >= buffer.duration) return false;
    const source = localContext.createBufferSource();
    const volume = localContext.createGain();
    const stereo = localContext.createStereoPanner();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    volume.gain.value = gain;
    stereo.pan.value = pan;
    source.connect(volume).connect(stereo).connect(localContext.destination);
    const start = localContext.currentTime + delay;
    if (duration) source.start(start, offset, duration);
    else source.start(start, offset);
    return true;
  }).catch(() => false);
}

export const builtInDiceVoice = (group, index) => directory + `voice-${group}-${index}.wav`;
export const latestDiceVoicePlayback = () => lastPlayback;
function reportPlayback(voice, file, reason) {
  lastPlayback = {voice, file, reason};
  globalThis.Hooks?.callAll?.("adventurersTomeDiceVoicePlayback", lastPlayback);
}

export async function previewDiceVoice(file) {
  await unlockAudio();
  return play(file, voiceGain, {maxDelay: Infinity});
}

export function primeVoices(group) {
  for (const file of voiceSlots(group).flat()) void loadBank(file);
}

export function primeDiceReaction(file) {
  if (typeof file === "string" && file.trim()) void loadBank(file.trim());
}

function voiceSlots(group) {
  if (group !== "male" && group !== "female") return [];
  const suffix = group === "male" ? "Male" : "Female";
  return [1, 2, 3].map(index => {
    const builtin = builtInDiceVoice(group, index);
    const override = index > 1 ? game.settings.get(ID, `diceVoice${suffix}${index}`)?.trim() : "";
    return override && override !== builtin ? [override, builtin] : [builtin];
  });
}

function nextVoice(group, ready, random) {
  const key = JSON.stringify(ready);
  let bag = voiceBags.get(group);
  if (bag?.key !== key || !bag.remaining.length) {
    bag = {key, remaining: [...ready], last: bag?.last};
    voiceBags.set(group, bag);
  }
  const choices = bag.remaining.length > 1 ? bag.remaining.filter(file => file !== bag.last) : bag.remaining;
  const file = choices[Math.floor(random() * choices.length)];
  bag.remaining.splice(bag.remaining.indexOf(file), 1);
  bag.last = file;
  return file;
}

function playVoice(group, customSound, volume, pan, random) {
  const slots = group === "custom" && customSound ? [[customSound]] : voiceSlots(group);
  if (!slots.length || localContext?.state !== "running" || volume <= 0) {
    reportPlayback(group, null, slots.length || group === "custom" ? "VoiceUnavailable" : "NoVoice");
    return false;
  }
  for (const file of slots.flat()) void loadBank(file);
  const ready = [...new Set(slots.map(slot => slot.find(file => banks.get(file)?.buffer)).filter(Boolean))];
  const file = ready.length ? nextVoice(group, ready, random) : slots[0][0];
  // Let the sharp plastic transient pass before the short vocal onset.
  const options = {pan, maxDelay: 240, delay: voiceDelay};
  void (async () => {
    let played = await play(file, volume * voiceGain, options);
    let actual = file;
    if (!played && ready.length > 1) {
      actual = ready.find(candidate => candidate !== file);
      played = await play(actual, volume * voiceGain, options);
    }
    reportPlayback(group, played ? actual : null, played ? null : "VoiceUnavailable");
  })();
  return true;
}

export function contactAudio(preferences, random) {
  const startedDice = new Set();
  let playedOccasionalVoice = false;
  return (contact, count) => {
    if (!preferences.sound) return;
    const interfaceVolume = game.settings.get("core", "globalInterfaceVolume");
    const volume = Number.isFinite(interfaceVolume) ? interfaceVolume : 1;
    const loudness = volume * (.15 + contact.power * .7) / Math.sqrt(Math.max(1, count / 2));
    const pan = (contact.index % 5 - 2) * .15;
    if (contact.kind === "token") {
      const choice = Math.floor(random() * 3);
      const impactGain = volume * (.55 + contact.power * .4) / Math.sqrt(Math.max(1, count / 4));
      play(directory + "token.wav", impactGain, {offset: choice * .12, duration: .12, pan});
      const occasional = preferences.voiceFrequency === "occasional" && !playedOccasionalVoice;
      if (preferences.voiceFrequency === "every" || occasional && random() < .105) {
        const customSound = typeof contact.sound === "string" ? contact.sound.trim() : "";
        if (playVoice(contact.voice, customSound, volume, pan, random)) playedOccasionalVoice = occasional;
      } else reportPlayback(contact.voice, null, "VoiceSkipped");
    } else if (!startedDice.has(contact.index)) {
      startedDice.add(contact.index);
      const recording = recordings[contact.index % recordings.length];
      play(directory + recording, loudness * .65, {pan});
    }
  };
}
