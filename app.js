import {
  db, ref, get, set, update, remove, push, onValue, onChildAdded,
  onDisconnect, serverTimestamp, runTransaction, joinRandomRoom as claimRandomRoom
} from "./oracle_adapter.js";
const $ = (selector, parent = document) => parent.querySelector(selector);
const escapeHTML = (value = "") => String(value).replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));
const now = () => Date.now();
const randomId = () => (crypto.randomUUID ? crypto.randomUUID() : `web_${Date.now()}_${Math.random().toString(36).slice(2)}`);
const START_OPERATION_TIMEOUT_MS = 20000;
const adsenseScriptUrl = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js";
let adsenseScriptPromise;

function adsConfig() {
  const config = window.APP_CONFIG?.ads;
  if (config?.provider !== "adsense" || config.enabled !== true) return null;
  if (!/^ca-pub-\d{10,}$/.test(config.client || "")) return null;
  return config;
}

function adSlot(slotName, label = "Advertisement") {
  const config = adsConfig();
  const slot = config?.slots?.[slotName];
  if (!config || !/^\d{6,}$/.test(String(slot || ""))) return "";
  return `<aside class="ad-slot" aria-label="${escapeHTML(label)}"><ins class="adsbygoogle" style="display:block" data-ad-client="${escapeHTML(config.client)}" data-ad-slot="${escapeHTML(slot)}" data-ad-format="auto" data-full-width-responsive="true"></ins></aside>`;
}

function loadAdsense() {
  if (adsenseScriptPromise) return adsenseScriptPromise;
  window.adsbygoogle = window.adsbygoogle || [];
  const existingScript = document.querySelector(`script[src^="${adsenseScriptUrl}"]`);
  if (existingScript) {
    adsenseScriptPromise = Promise.resolve();
    return adsenseScriptPromise;
  }
  adsenseScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.src = `${adsenseScriptUrl}?client=${encodeURIComponent(adsConfig().client)}`;
    script.addEventListener("load", resolve, { once: true });
    script.addEventListener("error", reject, { once: true });
    document.head.append(script);
  });
  return adsenseScriptPromise;
}

function hydrateAds() {
  if (!adsConfig()) return;
  loadAdsense().then(() => {
    document.querySelectorAll(".adsbygoogle:not([data-ad-initialized])").forEach((slot) => {
      slot.dataset.adInitialized = "true";
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (_) { slot.dataset.adInitialized = ""; }
    });
  }).catch(() => {});
}

function withTimeout(operation, timeoutMs = START_OPERATION_TIMEOUT_MS) {
  let timer;
  return Promise.race([
    Promise.resolve(operation),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Starting the game took too long.")), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

const state = {
  view: "home", roomCode: "", playerId: localStorage.getItem("playerId") || randomId(),
  players: {}, host: "", maxScore: 2000, gameStarted: false, startingGame: false,
  isPublic: false,
  lotSelectionActive: false, lotSelectionRound: "", lots: {}, lotReveals: {}, mySelectedLotId: "", pendingLotId: "", lotSelectionBusy: false, locallyRevealedLots: new Set(),
  isShuffling: false, result: null, winner: null, messages: {}, chatOpen: false, chatDraft: "",
  scoreboardOpen: false, theme: localStorage.getItem("theme") || "light", unsubscribers: [], messageKeys: new Set(), messagesReady: false,
  timer: 60, timerInterval: null, roundStartedAt: null, timeoutRoundKey: "", botTurnTimer: null, queuedBotRoundKey: "", busy: false, creatingRoom: false, randomBusy: false, reactionCutoff: 0, reactionKeys: new Set(), resultReady: false,
};
const audioState = { id: `web_${randomId()}`, stream: null, peers: new Map(), connectionAttempts: new Map(), pendingCandidates: new Map(), makingOffers: new Map(), signalQueues: new Map(), seenSignals: new Set(), subscriptions: [], mic: false, speaker: true, initialized: false };
localStorage.setItem("playerId", state.playerId);

function materialIcon(name, className = "") {
  return `<span class="material-symbols-rounded ${className}" aria-hidden="true">${name}</span>`;
}

const roles = ["Police", "Thief", "King", "Minister", "Queen", "Soldier", "Villager", "Hunter", "Prince", "Princess"];
const roleMalayalam = { Police: "പോലീസ്", Thief: "കള്ളൻ", King: "രാജാവ്", Minister: "മന്ത്രി", Queen: "രാജ്ഞി", Soldier: "സൈനികൻ", Villager: "ഗ്രാമവാസി", Hunter: "വേട്ടക്കാരൻ", Prince: "രാജകുമാരൻ", Princess: "രാജകുമാരി" };
const botNames = ["Arjun", "Meera", "Ravi", "Ananya", "Vikram", "Diya", "Kiran", "Nikhil", "Isha", "Aarav", "Aadhya", "Kabir", "Tara", "Rohan", "Neha", "Aditya", "Priya", "Varun", "Ishita", "Manav", "Sana", "Rahul", "Kavya", "Dev"];
const emojis = ["😍", "😂", "🔥", "👍", "❤️", "👏", "🎉", "😎", "😢", "🤔", "🥳", "🤯", "👀", "🙌", "💯", "💔", "🎯", "😡", "😭", "😆", "🤗", "😲", "🤩", "🙈", "🤪", "😴", "👻", "🌟", "👋", "🤝"];
const stickerCatalogUrl = "https://raw.githubusercontent.com/pjithin512/police_theif_game_assets/main/assets/";
const playStoreUrl = "https://play.google.com/store/apps/details?id=com.devkerala.policetheifgame";
const playStoreAppUrl = "market://details?id=com.devkerala.policetheifgame";
const fallbackAudioStickers = [
  ["🕵️‍♂️", "CBI", "stickers/cbi.png", "movie_dialogues/cbi.mp3"],
  ["👴", "Anjooran", "stickers/anjooran.png", "movie_dialogues/anjooran.mp3"],
  ["🤥", "Cheating", "stickers/cheating.png", "movie_dialogues/cheating.mp3"],
  ["💡", "I Am the Answer", "stickers/iamthe_answer.png", "movie_dialogues/iamthe answer.mp3"],
  ["🎬", "Nadeshan", "stickers/nadeshan.png", "movie_dialogues/nadeshan.mp3"],
  ["👉", "Ramabadrane Thalliyavan", "stickers/ramabadrane_thalliyavan.png", "movie_dialogues/ramabadrane_thalliyavan.mp3"],
  ["👮", "Varanam Induchhodan", "stickers/varanam_induchhodan.png", "movie_dialogues/varanam_induchhodan.mp3"],
  ["💍", "Kalyana Raman", "stickers/kalyana_raman.png", "movie_dialogues/kalyana_raman.mp3"],
  ["🌸", "Nandanam", "stickers/nandanam.png", "movie_dialogues/nandanam.mp3"],
  ["💕", "Premam", "stickers/premam.png", "movie_dialogues/premam.mp3"],
  ["🎉", "Innu Vishu", "stickers/innuvishu.png", "movie_dialogues/innuvishu.mp3"],
  ["🥁", "Beat 1", "stickers/beat1.png", "movie_dialogues/beat1.mp3"],
  ["🎭", "Mohanlal 1", "stickers/mohanlal1.png", "movie_dialogues/mohanlal1.mp3"],
  ["😎", "Madhvan 1", "stickers/madhvan1.png", "movie_dialogues/madhvan1.mp3"],
  ["🕺", "Punjab 2", "stickers/punjab2.png", "movie_dialogues/punjab2.mp3"],
  ["🎶", "Punjabi 1", "stickers/punjabi1.png", "movie_dialogues/punjabi1.mp3"],
  ["🎤", "Madhvan", "stickers/madhvan.png", "movie_dialogues/madhvan.mp3"],
  ["👑", "Kuberan", "stickers/kuberan.png", "movie_dialogues/kuberan.mp3"],
  ["🐯", "Pulival", "stickers/pulival1.png", "movie_dialogues/pulival1.mp3"],
  ["🏡", "Vellanakalude Naadu 2", "stickers/vellanakalude_naadu_2.png", "movie_dialogues/vellanakalude_naadu_2.mp3"],
  ["🏠", "Vellanakalude Naadu 1", "stickers/vellanakalude_naadu_1.png", "movie_dialogues/vellanakalude_naadu_1.mp3"],
  ["🔊", "Dialogue 1", "stickers/dialogue1.png", "movie_dialogues/dialogue1.mp3"],
  ["✨", "Thilakkam", "stickers/thilakkam.png", "movie_dialogues/thilakkam.mp3"],
  ["😄", "Nagendran", "stickers/nagendran.png", "movie_dialogues/nagendran.mp3"],
  ["🎙️", "Pyari", "stickers/malayalam_dialog_18.png", "movie_dialogues/malayalam_dialog_18.mp3"],
  ["🎙️", "Ramanan", "stickers/malayalam_dialog_15.png", "movie_dialogues/malayalam_dialog_15.mp3"],
  ["🎙️", "Leelakrishna", "stickers/malayalam_dialog_13.png", "movie_dialogues/malayalam_dialog_13.mp3"],
  ["🎙️", "Srank", "stickers/malayalam_dialog_11.png", "movie_dialogues/malayalam_dialog_11.mp3"]
].map(([emoji, label, image, audio]) => ({ emoji, label, image, audio }));
let audioStickers = fallbackAudioStickers;
let stickerCatalogPromise;

function roomRef(path = "") { return ref(db, `rooms/${state.roomCode}${path ? `/${path}` : ""}`); }
function playerList() { return Object.values(state.players || {}); }
function me() { return state.players[state.playerId]; }
function isHost() { return state.host === state.playerId; }
function displayName(player, fallback = "Guest") {
  const name = player?.name?.toString().trim();
  return name || fallback;
}
function initials(name = "?") { return name.trim() ? name.trim().slice(0, 1).toUpperCase() : "?"; }
function shuffled(items) {
  const values = [...items];
  for (let index = values.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [values[index], values[swapIndex]] = [values[swapIndex], values[index]];
  }
  return values;
}
function isBotPlayer(player) {
  return player?.playerType?.toString().toLowerCase() === "bot" || player?.id?.toString().toLowerCase().startsWith("bot_");
}
function isFinalResult(result = state.result) {
  return /^(🏁|🏆)/.test(result || "");
}
function roleRoundScore(role) {
  return {
    King: 1000,
    Minister: 700,
    Queen: 900,
    Soldier: 600,
    Prince: 800,
    Princess: 800,
    Villager: 400,
    Hunter: 300,
  }[role] || 0;
}
function roundRoles(players, { humanOnly = false } = {}) {
  const shuffledPlayers = shuffled(players);
  const humanPlayers = shuffledPlayers.filter((player) => !isBotPlayer(player));
  if (shuffledPlayers.length < 2 || (humanOnly && humanPlayers.length < 2)) return null;

  const otherRoles = roles.filter((role) => role !== "Police" && role !== "Thief");
  const assignedRoles = humanOnly
    ? []
    : ["Police", "Thief", ...shuffled(otherRoles).slice(0, Math.max(0, shuffledPlayers.length - 2))];
  while (assignedRoles.length < shuffledPlayers.length) assignedRoles.push(...shuffled(otherRoles));

  if (humanOnly) {
    const policeIndex = shuffledPlayers.findIndex((player) => !isBotPlayer(player));
    const thiefIndex = shuffledPlayers.findIndex((player, index) => !isBotPlayer(player) && index !== policeIndex);
    assignedRoles[policeIndex] = "Police";
    assignedRoles[thiefIndex] = "Thief";
  }
  return { players: shuffledPlayers, roles: assignedRoles.slice(0, shuffledPlayers.length) };
}
function roleDeckForLots(players, publicRoom) {
  const shuffledPlayers = shuffled(players);
  const additionalRoles = roles.filter((role) => role !== "Police" && role !== "Thief");
  const assignedRoles = ["Police", "Thief", ...shuffled(additionalRoles).slice(0, Math.max(0, shuffledPlayers.length - 2))];
  while (assignedRoles.length < shuffledPlayers.length) assignedRoles.push(...shuffled(additionalRoles));
  const roleDeck = shuffled(assignedRoles).slice(0, shuffledPlayers.length);

  // Private rooms have only real users, so guarantee both special roles are
  // available to real players. Public rooms may assign either special role to
  // a bot, matching the mobile random-room experience.
  if (!publicRoom) {
    const policeIndex = shuffledPlayers.findIndex((player) => !isBotPlayer(player));
    const thiefIndex = shuffledPlayers.findIndex((player, index) => !isBotPlayer(player) && index !== policeIndex);
    if (policeIndex >= 0 && thiefIndex >= 0) {
      const otherRoles = roleDeck.filter((role) => role !== "Police" && role !== "Thief");
      let otherIndex = 0;
      for (let index = 0; index < roleDeck.length; index += 1) {
        roleDeck[index] = index === policeIndex ? "Police" : index === thiefIndex ? "Thief" : (otherRoles[otherIndex++] || "Villager");
      }
    }
  }
  return { players: shuffledPlayers, roles: roleDeck };
}
function toastRegion() {
  let region = $("#toast-region");
  if (!region) {
    region = document.createElement("div");
    region.id = "toast-region";
  }
  // Keep the toast host outside the rendered app so a screen re-render cannot
  // hide it inside a clipped or transformed game panel.
  if (region.parentElement !== document.body) document.body.append(region);
  region.className = "toast-region";
  region.setAttribute("aria-live", "polite");
  return region;
}
function notify(message, type = "") {
  const region = toastRegion();
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  const icon = document.createElement("span");
  icon.textContent = type === "error" ? "⚠️" : type === "success" ? "✓" : "💬";
  const copy = document.createElement("span");
  copy.className = "toast-copy";
  copy.textContent = String(message ?? "");
  toast.append(icon, copy);
  region.append(toast);
  setTimeout(() => toast.remove(), 4200);
}
async function loadAudioStickerCatalog() {
  if (!stickerCatalogPromise) {
    stickerCatalogPromise = fetch(`${stickerCatalogUrl}sticker_catalog.json`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("Sticker catalog unavailable")))
      .then((catalog) => {
        const remoteStickers = Array.isArray(catalog) ? catalog.map((item) => ({
          emoji: item.emoji?.toString() || "🎙️",
          label: item.label?.toString() || "Audio sticker",
          image: item.image?.toString() || "",
          audio: item.audio?.toString() || ""
        })).filter((sticker) => sticker.audio) : [];
        if (remoteStickers.length) audioStickers = remoteStickers;
        return audioStickers;
      })
      .catch(() => audioStickers);
  }
  return stickerCatalogPromise;
}
function setTheme(theme) {
  state.theme = theme;
  localStorage.setItem("theme", theme);
  document.documentElement.classList.toggle("dark", theme === "dark");
  render();
}
function closeSubscriptions() {
  state.unsubscribers.forEach((unsubscribe) => unsubscribe?.());
  state.unsubscribers = [];
  clearInterval(state.timerInterval);
  clearTimeout(state.botTurnTimer);
  state.botTurnTimer = null;
  state.queuedBotRoundKey = "";
  stopAudio();
}
function showModal(content) {
  $("#modal-root").innerHTML = `<div class="modal-backdrop" data-close-modal><section class="modal">${content}</section></div>`;
  $(".modal-backdrop").addEventListener("click", (event) => { if (event.target.dataset.closeModal !== undefined) closeModal(); });
}
function closeModal() { $("#modal-root").innerHTML = ""; }

async function showAppearance() {
  showModal(`<div class="modal-head"><div><h2>Appearance</h2><p class="helper">Choose how Police • Thief looks on your device.</p></div><button class="icon-button" data-action="close-modal">×</button></div><div class="stack">
    <button class="theme-choice ${state.theme === "light" ? "active" : ""}" data-theme="light"><span>☀️ <strong>Light mode</strong><small>Bright and warm</small></span><b></b></button>
    <button class="theme-choice ${state.theme === "dark" ? "active" : ""}" data-theme="dark"><span>🌙 <strong>Dark mode</strong><small>Easy on the eyes at night</small></span><b></b></button>
  </div>`);
}

async function initAudio() {
  if (audioState.initialized) {
    audioState.mic = !audioState.mic;
    audioState.stream?.getAudioTracks().forEach((track) => { track.enabled = audioState.mic; });
    notify(audioState.mic ? "Microphone on." : "Microphone muted.", "success");
    render();
    return;
  }
  if (!window.isSecureContext) return notify("Microphone access requires the HTTPS version of this website.", "error");
  if (!navigator.mediaDevices?.getUserMedia) return notify("This browser does not support microphone access.", "error");
  try {
    audioState.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    audioState.initialized = true; audioState.mic = true;
    audioState.stream.getAudioTracks().forEach((track) => { track.enabled = true; });
    const usersRef = ref(db, `rooms/${state.roomCode}/users/${audioState.id}`);
    await set(usersRef, true);
    onDisconnect(usersRef).remove();
    const peersRef = ref(db, `rooms/${state.roomCode}/users`);
    audioState.subscriptions.push(onValue(peersRef, (snapshot) => {
      const peerIds = new Set(Object.keys(snapshot.val() || {}).filter((peerId) => peerId !== audioState.id));
      peerIds.forEach((peerId) => {
        ensurePeer(peerId, audioState.id < peerId).catch(() => {});
      });
      audioState.peers.forEach((peer, peerId) => { if (!peerIds.has(peerId)) removePeer(peerId); });
    }));
    const signalRoot = ref(db, `rooms/${state.roomCode}/signals/${audioState.id}`);
    audioState.subscriptions.push(onChildAdded(signalRoot, (peerSnapshot) => {
      const peerId = peerSnapshot.key;
      if (!peerId) return;
      const peerSignals = ref(db, `rooms/${state.roomCode}/signals/${audioState.id}/${peerId}`);
      audioState.subscriptions.push(onChildAdded(peerSignals, (signalSnapshot) => {
        const signalKey = `${peerId}/${signalSnapshot.key}`;
        if (audioState.seenSignals.has(signalKey)) return;
        audioState.seenSignals.add(signalKey);
        queueSignal(peerId, signalSnapshot.val());
      }));
    }));
    notify("Microphone connected. You joined room audio.", "success");
    render();
  } catch (error) {
    stopAudio();
    const message = error.name === "NotAllowedError" || error.name === "SecurityError" ? "Microphone permission was denied. Allow microphone access and try again." : error.name === "NotFoundError" ? "No microphone was found on this device." : "Could not start room audio. Try again.";
    notify(message, "error");
  }
}
async function ensurePeer(peerId, shouldOffer = false) {
  if (audioState.peers.has(peerId) || !audioState.stream) return audioState.peers.get(peerId);
  const activeAttempt = audioState.connectionAttempts.get(peerId);
  if (activeAttempt) return activeAttempt;

  const attempt = (async () => {
    const peer = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      bundlePolicy: "max-bundle",
      rtcpMuxPolicy: "require",
      iceCandidatePoolSize: 10
    });
    audioState.peers.set(peerId, peer);
    audioState.pendingCandidates.set(peerId, []);
    audioState.makingOffers.set(peerId, false);
    audioState.stream.getTracks().forEach((track) => peer.addTrack(track, audioState.stream));
    peer.onicecandidate = (event) => {
      if (event.candidate) {
        set(push(ref(db, `rooms/${state.roomCode}/signals/${peerId}/${audioState.id}`)), {
          type: "candidate", candidate: event.candidate.toJSON()
        }).catch(() => {});
      }
    };
    peer.ontrack = (event) => {
      let audio = document.querySelector(`audio[data-peer-audio="${peerId}"]`);
      if (!audio) { audio = document.createElement("audio"); audio.dataset.peerAudio = peerId; audio.autoplay = true; audio.playsInline = true; document.body.append(audio); }
      audio.srcObject = event.streams[0]; audio.muted = !audioState.speaker;
      if (audioState.speaker) audio.play().catch(() => {});
    };
    peer.onconnectionstatechange = () => { if (["failed", "closed"].includes(peer.connectionState)) removePeer(peerId); };
    if (shouldOffer) {
      audioState.makingOffers.set(peerId, true);
      try {
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        await set(push(ref(db, `rooms/${state.roomCode}/signals/${peerId}/${audioState.id}`)), { type: "offer", sdp: offer.sdp });
      } finally { audioState.makingOffers.set(peerId, false); }
    }
    return peer;
  })();
  audioState.connectionAttempts.set(peerId, attempt);
  try { return await attempt; }
  finally { if (audioState.connectionAttempts.get(peerId) === attempt) audioState.connectionAttempts.delete(peerId); }
}
function removePeer(peerId) {
  const peer = audioState.peers.get(peerId);
  peer?.close();
  audioState.peers.delete(peerId); audioState.connectionAttempts.delete(peerId); audioState.pendingCandidates.delete(peerId); audioState.makingOffers.delete(peerId); audioState.signalQueues.delete(peerId);
  document.querySelector(`audio[data-peer-audio="${peerId}"]`)?.remove();
}
async function flushCandidates(peerId, peer) {
  const candidates = audioState.pendingCandidates.get(peerId) || [];
  audioState.pendingCandidates.set(peerId, []);
  for (const candidate of candidates) {
    try { await peer.addIceCandidate(candidate); } catch (_) {}
  }
}
async function handleSignal(peerId, signal) {
  const peer = await ensurePeer(peerId, false); if (!peer || !signal) return;
  if (signal.type === "offer") {
    const polite = audioState.id > peerId;
    const offerCollision = audioState.makingOffers.get(peerId) || peer.signalingState !== "stable";
    if (!polite && offerCollision) return;
    if (offerCollision && polite && peer.signalingState !== "stable") await peer.setLocalDescription({ type: "rollback" });
    await peer.setRemoteDescription({ type: "offer", sdp: signal.sdp });
    await flushCandidates(peerId, peer);
    const answer = await peer.createAnswer(); await peer.setLocalDescription(answer);
    await set(push(ref(db, `rooms/${state.roomCode}/signals/${peerId}/${audioState.id}`)), { type: "answer", sdp: answer.sdp });
  } else if (signal.type === "answer" && peer.signalingState !== "stable") {
    await peer.setRemoteDescription({ type: "answer", sdp: signal.sdp });
    await flushCandidates(peerId, peer);
  } else if (signal.type === "candidate" && signal.candidate) {
    if (peer.remoteDescription) { try { await peer.addIceCandidate(signal.candidate); } catch (_) {} } else audioState.pendingCandidates.get(peerId)?.push(signal.candidate);
  }
}
function queueSignal(peerId, signal) {
  if (!signal) return;
  const previous = audioState.signalQueues.get(peerId) || Promise.resolve();
  const queued = previous
    .catch(() => {})
    .then(() => handleSignal(peerId, signal))
    .catch(() => {});
  audioState.signalQueues.set(peerId, queued);
  queued.finally(() => {
    if (audioState.signalQueues.get(peerId) === queued) audioState.signalQueues.delete(peerId);
  });
}
function stopAudio() {
  audioState.subscriptions.forEach((unsubscribe) => unsubscribe?.()); audioState.subscriptions = [];
  audioState.peers.forEach((peer) => peer.close()); audioState.peers.clear(); audioState.stream?.getTracks().forEach((track) => track.stop());
  document.querySelectorAll("audio[data-peer-audio]").forEach((audio) => audio.remove());
  if (state.roomCode && audioState.initialized) remove(ref(db, `rooms/${state.roomCode}/users/${audioState.id}`)).catch(() => {});
  audioState.stream = null; audioState.initialized = false; audioState.mic = false; audioState.seenSignals.clear(); audioState.connectionAttempts.clear(); audioState.pendingCandidates.clear(); audioState.makingOffers.clear(); audioState.signalQueues.clear();
}
function toggleSound() { audioState.speaker = !audioState.speaker; document.querySelectorAll("audio[data-peer-audio]").forEach((audio) => { audio.muted = !audioState.speaker; if (audioState.speaker) audio.play().catch(() => {}); }); notify(audioState.speaker ? "Room audio on." : "Room audio muted.", "success"); render(); }
function enableSound() { audioState.speaker = true; document.querySelectorAll("audio[data-peer-audio]").forEach((audio) => { audio.muted = false; audio.play().catch(() => {}); }); notify("Room audio on.", "success"); render(); }

async function createRoom() {
  if (state.busy) return;
  state.busy = true;
  state.creatingRoom = true;
  render();
  try {
    let roomCode;
    for (let i = 0; i < 8; i += 1) {
      const candidate = `ROOM${Math.floor(Math.random() * 10000).toString().padStart(4, "0")}`;
      const timestamp = now();
      const result = await runTransaction(ref(db, `rooms/${candidate}`), (currentRoom) => {
        if (currentRoom != null) return;
        return {
          host: state.playerId, maxScore: 2000, gameStarted: false, startingGame: false,
          createdAt: timestamp, createdReadable: new Date(timestamp).toISOString(),
          players: { [state.playerId]: playerRecord(timestamp) },
        };
      });
      if (result.committed) { roomCode = candidate; break; }
    }
    if (!roomCode) throw new Error("Could not create a unique room. Try again.");
    localStorage.setItem("lastRoom", roomCode);
    await enterRoom(roomCode);
  } catch (error) { notify(error.message || "Could not create a room.", "error"); }
  finally { state.busy = false; state.creatingRoom = false; render(); }
}
function playerRecord(timestamp = now(), name = localStorage.getItem("playerName") || "") {
  return { id: state.playerId, name, role: "", playerType: "", score: 0, isReady: false, isOnline: true, lastSeen: timestamp, joinedAt: timestamp };
}
function botRecord(id, name, timestamp) {
  return { id, name, role: "", playerType: "Bot", score: 0, isReady: true, isOnline: true, lastSeen: timestamp, joinedAt: timestamp };
}
function botNamesForRoom(roomCode) {
  let seed = 2166136261;
  for (const character of roomCode) seed = ((seed ^ character.charCodeAt(0)) * 16777619) & 0x7fffffff;
  return [...botNames].sort(() => { seed = (seed * 1664525 + 1013904223) & 0x7fffffff; return (seed % 3) - 1; }).slice(0, 9);
}
async function registerPlayerInRoom(code, knownRoom = null) {
  // The room transaction makes the join check and player write one operation.
  // If the host wins the start transaction first, this callback retries and
  // then aborts instead of adding a player to a game that is being started.
  const targetRoomRef = ref(db, `rooms/${code}`);
  // REST discovery above does not populate the modular SDK cache. Prime it so
  // the first transaction callback receives the current room instead of null.
  const roomSnapshot = await get(targetRoomRef);
  if (!roomSnapshot.exists()) return false;
  const result = await runTransaction(targetRoomRef, (currentRoom) => {
    // A new browser context invokes the first transaction callback with its
    // empty local cache. The room was fetched above, so use that snapshot only
  // to seed the transaction; Oracle backend retries against the authoritative
    // server value before committing if it is stale.
    const seedRoom = currentRoom && typeof currentRoom === "object"
      ? currentRoom
      : (knownRoom && typeof knownRoom === "object" ? knownRoom : null);
    if (!seedRoom) return;
    const room = { ...seedRoom };
    const players = { ...(room.players || {}) };
    const existingPlayer = players[state.playerId];
    // Existing members may reconnect to an active or finished room. Only a
    // new player is blocked by the game-start/final-score state.
    if (!existingPlayer && (room.gameStarted === true || room.startingGame === true || isFinalResult(room.result) || room.winner)) return;
    if (existingPlayer) {
      players[state.playerId] = { ...players[state.playerId], id: state.playerId, isOnline: true, lastSeen: now() };
    } else {
      if (Object.keys(players).length >= 10) {
        const botId = Object.keys(players).find((id) => players[id]?.playerType === "Bot");
        if (!botId) return;
        delete players[botId];
      }
      if (Object.keys(players).length >= 10) return;
      players[state.playerId] = playerRecord();
    }
    room.players = players;
    return room;
  });

  return result.committed && result.snapshot.child(`players/${state.playerId}`).exists();
}

async function joinRoom(roomCode) {
  const trimmedCode = roomCode.trim();
  const code = trimmedCode.toLowerCase().startsWith("room_") ? trimmedCode : trimmedCode.toUpperCase();
  if (!code) return notify("Please enter a room code.", "error");
  if (state.busy) return;
  state.busy = true;
  try {
    const room = await fetchDatabaseValue(`rooms/${encodeURIComponent(code)}`);
    if (!room) throw new Error("Room does not exist.");
    const players = room.players || {};
    if (room.quitPlayers?.[state.playerId]) throw new Error("You have quit this room. You cannot rejoin.");
    if (!players[state.playerId] && room.gameStarted) throw new Error("Game already started. Cannot join.");
    const realUsers = Object.values(players).filter((player) => player?.playerType !== "Bot").length;
    if (!players[state.playerId] && realUsers >= 10) throw new Error("Room is full. Maximum 10 real users allowed.");
    if (!await registerPlayerInRoom(code, room)) throw new Error(room.gameStarted === true || room.startingGame === true ? "Game already started. You cannot join this game." : "Could not join this room. Please try again.");
    localStorage.setItem("lastRoom", code);
    await enterRoom(code);
  } catch (error) { notify(error.message || "Could not join this room. Please try again.", "error"); }
  finally { state.busy = false; }
}

async function fetchDatabaseValue(path) {
  return (await get(ref(db, path))).val();
}

async function loadPublicRandomRooms() {
  const rooms = await fetchDatabaseValue("rooms");
  const roomCodes = Object.keys(rooms || {})
    .filter((code) => code.startsWith("room_"))
    .sort((first, second) => Number(second.slice(5)) - Number(first.slice(5)));
  return roomCodes.map((code) => {
    const room = rooms[code] || {};
    const quitPlayer = room.quitPlayers?.[state.playerId];
    return [code, { isPublic: room.isPublic === true, gameStarted: room.gameStarted, startingGame: room.startingGame, result: room.result, winner: room.winner, createdAt: room.createdAt, players: room.players || {}, quitPlayers: quitPlayer ? { [state.playerId]: quitPlayer } : {} }];
  });
}

async function joinRandomRoomWithLegacyServer() {
  const rooms = Object.fromEntries(await loadPublicRandomRooms());
  const candidates = Object.entries(rooms).filter(([, room]) => {
    const players = Object.values(room?.players || {});
    const realUsers = players.filter((player) => !isBotPlayer(player)).length;
    const hasBots = players.some((player) => isBotPlayer(player));
    return room?.isPublic === true &&
      room?.gameStarted !== true &&
      room?.startingGame !== true &&
      !isFinalResult(room?.result) &&
      !room?.winner &&
      realUsers < 10 &&
      (players.length < 10 || hasBots) &&
      !room?.quitPlayers?.[state.playerId];
  }).sort(([, firstRoom], [, secondRoom]) => Number(secondRoom?.createdAt || 0) - Number(firstRoom?.createdAt || 0));

  for (const [code, room] of candidates) {
    if (await registerPlayerInRoom(code, room)) return code;
  }

  const roomCode = `room_${Date.now()}`;
  const timestamp = now();
  const players = { [state.playerId]: playerRecord(timestamp) };
  botNamesForRoom(roomCode).forEach((name, index) => {
    const id = `bot_${timestamp}_${index}`;
    players[id] = botRecord(id, name, timestamp);
  });
  await set(ref(db, `rooms/${roomCode}`), {
    isPublic: true,
    gameStarted: false,
    startingGame: false,
    host: state.playerId,
    maxScore: 2000,
    players,
    createdAt: timestamp,
    createdReadable: new Date(timestamp).toISOString(),
  });
  return roomCode;
}

async function joinRandomRoom() {
  if (state.busy || state.randomBusy) return;
  state.busy = true; state.randomBusy = true; render();
  try {
    // The server owns random-room discovery and claiming. Web and mobile now
    // use the same atomic operation, so they cannot both miss a waiting room.
    let roomCode;
    try {
      const result = await claimRandomRoom({
        playerId: state.playerId,
        playerName: localStorage.getItem("playerName") || "",
        botNames: botNamesForRoom("random"),
      });
      roomCode = result?.code;
    } catch (error) {
      // Older Oracle services do not know room:random-join and otherwise make
      // the button wait for the full request timeout. Keep the web client
      // usable while that service is being upgraded.
      console.debug("Shared random matchmaking unavailable; using legacy flow.", error);
      roomCode = await joinRandomRoomWithLegacyServer();
    }
    if (!roomCode) throw new Error("The random room service returned no room.");
    localStorage.setItem("lastRoom", roomCode);
    await enterRoom(roomCode);
  } catch (error) { notify(error.message || "Could not join a room. Please try again.", "error"); }
  finally { state.busy = false; state.randomBusy = false; if (state.view === "home") render(); }
}

async function enterRoom(code) {
  closeSubscriptions();
  state.roomCode = code; state.view = "room"; state.isPublic = false; state.lotSelectionActive = false; state.lotSelectionRound = ""; state.lots = {}; state.lotReveals = {}; state.mySelectedLotId = ""; state.pendingLotId = ""; state.lotSelectionBusy = false; state.locallyRevealedLots = new Set(); state.chatOpen = false; state.chatDraft = ""; state.result = null; state.winner = null; state.resultReady = false; state.roundStartedAt = null; state.timeoutRoundKey = ""; state.messageKeys = new Set(); state.messagesReady = false;
  state.reactionCutoff = now(); state.reactionKeys = new Set();
  subscribeToRoom();
  render();
  await updatePresence(true);
}
function subscribeToRoom() {
  state.unsubscribers.push(onValue(roomRef(), (snapshot) => {
    if (!snapshot.exists()) { notify("Room no longer exists.", "error"); leaveRoom(false); return; }
    const room = snapshot.val() || {};
    state.players = room.players || {}; state.host = room.host || ""; state.maxScore = Number(room.maxScore || 2000); state.isPublic = room.isPublic === true;
    if (state.view === "room" && !state.players[state.playerId]) {
      notify("You were removed from this room.", "error");
      leaveRoom(false);
      return;
    }
    const nextLotRound = room.lotSelectionRound?.toString() || "";
    if (nextLotRound !== state.lotSelectionRound) {
      state.locallyRevealedLots = new Set();
      state.pendingLotId = "";
      state.lotSelectionBusy = false;
    }
    const nextLots = {};
    Object.entries(room.lotSelection || {}).forEach(([lotId, lot]) => {
      if (lot && typeof lot === "object") nextLots[lotId] = { ...lot };
    });
    state.lotSelectionRound = nextLotRound;
    state.lots = nextLots;
    state.lotReveals = room.lotReveals && typeof room.lotReveals === "object" ? { ...room.lotReveals } : {};
    state.mySelectedLotId = Object.entries(nextLots).find(([, lot]) => lot.playerId?.toString() === state.playerId)?.[0] || "";
    if (state.mySelectedLotId) {
      state.pendingLotId = "";
      state.lotSelectionBusy = false;
    }
    state.lotSelectionActive = room.lotSelectionActive === true;
    state.gameStarted = room.gameStarted === true; state.startingGame = room.startingGame === true;
    const nextResult = room.result || null;
    if (state.resultReady && nextResult !== state.result && /^(✅|❌|⚠️)/.test(nextResult)) notify(nextResult, nextResult.startsWith("✅") ? "success" : "error");
    state.result = nextResult; state.resultReady = true; state.isShuffling = room.isShuffling === true; state.winner = room.winner || null;
    const nextRoundStartedAt = room.roundStartedAt || null;
    if (state.gameStarted && !state.isShuffling && nextRoundStartedAt !== state.roundStartedAt) {
      state.roundStartedAt = nextRoundStartedAt;
      state.timeoutRoundKey = "";
      startTimer(nextRoundStartedAt);
    }
    if (state.gameStarted && !state.isShuffling && nextRoundStartedAt) queueBotTurn(nextRoundStartedAt);
    if (!state.gameStarted || state.isShuffling) {
      clearInterval(state.timerInterval);
      clearTimeout(state.botTurnTimer);
      state.botTurnTimer = null;
      state.queuedBotRoundKey = "";
    }
    render();
  }));
  state.unsubscribers.push(onValue(roomRef("messages"), (snapshot) => {
    const nextMessages = snapshot.val() || {};
    const newMessages = state.messagesReady ? Object.entries(nextMessages).filter(([key]) => !state.messageKeys.has(key)).map(([, message]) => message) : [];
    state.messages = nextMessages;
    state.messageKeys = new Set(Object.keys(nextMessages));
    state.messagesReady = true;
    const incomingMessages = newMessages.filter((message) => message.senderId !== state.playerId);
    const incomingMessage = incomingMessages[incomingMessages.length - 1];
    // Keep the notification visible even when the chat panel is open. A new
    // message can arrive while the user is reading or typing, and the toast
    // is still useful feedback that the room received it.
    if (incomingMessage) {
      const sender = incomingMessage.sender?.toString().trim() || "New message";
      const text = incomingMessage.message?.toString().trim() || "";
      const preview = text.length > 75 ? `${text.slice(0, 75)}…` : text;
      notify(`${sender}\n${preview}`, "message");
    }
    render();
  }));
  state.unsubscribers.push(onChildAdded(roomRef("reactions"), (snapshot) => {
    const key = snapshot.key;
    if (!key || state.reactionKeys.has(key)) return;
    const reaction = snapshot.val() || {};
    const timestamp = Number(reaction.timestamp || 0);
    if (timestamp && timestamp < state.reactionCutoff) return;
    state.reactionKeys.add(key);
    const sender = reaction.sender?.toString() || "Player";
    if (reaction.type === "voiceSticker" && reaction.audioAsset) {
      showAudioSticker(reaction, sender);
    } else if (reaction.emoji) {
      showReaction(reaction.emoji, sender);
    }
  }));
  onDisconnect(roomRef(`players/${state.playerId}`)).update({ isOnline: false, lastSeen: serverTimestamp() });
}
async function updatePresence(online) {
  if (!state.roomCode) return;
  try { await update(roomRef(`players/${state.playerId}`), { isOnline: online, lastSeen: serverTimestamp() }); } catch (_) {}
}
function startTimer(roundStartedAt) {
  clearInterval(state.timerInterval);
  const started = Number(roundStartedAt) || now();
  const roundKey = String(roundStartedAt || started);
  const tick = () => {
    state.timer = Math.max(0, 60 - Math.floor((now() - started) / 1000));
    if (state.timer === 0) {
      clearInterval(state.timerInterval);
      if (state.timeoutRoundKey !== roundKey && (isHost() || me()?.role === "Police")) {
        state.timeoutRoundKey = roundKey;
        publishGuessTimeout(roundKey);
      }
    }
    render();
  };
  tick(); state.timerInterval = setInterval(tick, 1000);
}

function queueBotTurn(roundKey) {
  if (!roundKey || !state.gameStarted || state.result || state.isShuffling || !isHost() || state.queuedBotRoundKey === String(roundKey)) return;
  state.queuedBotRoundKey = String(roundKey);
  clearTimeout(state.botTurnTimer);
  state.botTurnTimer = setTimeout(() => {
    state.botTurnTimer = null;
    playBotTurn(String(roundKey));
  }, 2000);
}

async function playBotTurn(roundKey) {
  if (!state.gameStarted || state.result || state.isShuffling || !isHost()) return;
  try {
    const snapshot = await get(roomRef());
    const room = snapshot.val() || {};
    if (room.gameStarted !== true || room.startingGame === true || room.host !== state.playerId || String(room.roundStartedAt) !== roundKey || room.result || room.isShuffling === true) return;

    const players = Object.entries(room.players || {}).map(([id, player]) => ({ ...(player || {}), id: player?.id || id }));
    const botPolice = players.find((player) => player.role === "Police" && isBotPlayer(player));
    const thief = players.find((player) => player.role === "Thief");
    if (!botPolice || !thief) return;
    const targets = shuffled(players.filter((player) => player.id !== botPolice.id && player.role));
    if (!targets.length) return;

    // Only the room host runs bot actions. The transaction prevents a second
    // browser tab from making the same bot guess for this round.
    const lock = await runTransaction(roomRef("botTurn"), (current) => {
      if (current?.roundKey?.toString() === roundKey) return;
      return { roundKey, botId: botPolice.id, createdAt: now() };
    });
    if (!lock.committed || !state.gameStarted || state.result) return;
    state.players = room.players || {};
    await guess(targets[0].id, botPolice.id);
  } catch (error) {
    console.debug("Bot turn failed:", error);
  }
}

async function publishGuessTimeout(roundKey) {
  let timeoutMessage = "";
  try {
    const result = await runTransaction(roomRef(), (currentRoom) => {
      if (!currentRoom || typeof currentRoom !== "object") return;
      const room = { ...currentRoom };
      if (room.gameStarted !== true || room.isShuffling === true || room.result || String(room.roundStartedAt) !== String(roundKey) || room.guessTimedOut === true) return;
      const players = Object.entries(room.players || {}).map(([id, player]) => ({ ...(player || {}), id: player?.id || id }));
      const police = players.find((player) => player.role === "Police");
      const thief = players.find((player) => player.role === "Thief");
      if (!police || !thief) return;
      timeoutMessage = `⏰ Time Up! ${displayName(thief)} was the real Thief.`;
      room.players = { ...(room.players || {}) };
      room.players[police.id] = { ...(room.players[police.id] || {}), score: Number(police.score || 0) - 500 };
      room.guessTimedOut = true;
      room.result = timeoutMessage;
      return room;
    });
    if (!result.committed || !timeoutMessage) return;
    await new Promise((resolve) => setTimeout(resolve, 5000));
    if (!state.gameStarted || state.result !== timeoutMessage || state.isShuffling) return;
    await update(roomRef(), { isShuffling: true });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await beginLotSelection();
  } catch (error) {
    if (state.roundStartedAt && String(state.roundStartedAt) === String(roundKey)) state.timeoutRoundKey = "";
    console.debug("Guess timeout failed:", error);
  }
}

async function saveName(name) {
  const cleanName = name.trim().slice(0, 24);
  localStorage.setItem("playerName", cleanName);
  if (!state.roomCode) return;
  await update(roomRef(`players/${state.playerId}`), { name: cleanName, isReady: false, lastSeen: serverTimestamp() });
}
async function setMaxScore(value) {
  const parsed = Number(value);
  if (isHost() && Number.isInteger(parsed) && parsed >= 2000) await set(roomRef("maxScore"), parsed);
}
async function markReady() {
  if (!me()?.name?.trim()) return notify("Please Fill Your Name...", "error");
  await update(roomRef(`players/${state.playerId}`), { isReady: !me().isReady, lastSeen: serverTimestamp() });
}
async function removePlayer(id) {
  const player = state.players[id];
  if (!isHost() || !player || id === state.playerId || state.gameStarted || state.startingGame) return;
  if (player.isReady) return notify("The player is already ready or cannot be removed now.", "error");
  if (!confirm(`Remove ${player.name || "this player"} from the room?`)) return;
  try {
    const result = await runTransaction(roomRef(), (currentRoom) => {
      if (!currentRoom || typeof currentRoom !== "object") return;
      const room = { ...currentRoom };
      if (room.gameStarted === true || room.startingGame === true) return;
      const players = { ...(room.players || {}) };
      const target = players[id];
      if (!target || target.isReady === true) return;
      delete players[id];
      room.removedPlayers = { ...(room.removedPlayers || {}), [id]: true };
      const currentHost = players[room.host];
      if (!currentHost || isBotPlayer({ ...(currentHost || {}), id: room.host })) {
        const nextHost = Object.entries(players).find(([playerId, candidate]) => !isBotPlayer({ ...(candidate || {}), id: playerId }))?.[0];
        if (!nextHost) return;
        room.host = nextHost;
      }
      room.players = players;
      return room;
    });
    if (!result.committed) return notify("The player is already ready or cannot be removed now.", "error");
    const updatedRoom = result.snapshot.val() || {};
    state.players = updatedRoom.players || {};
    state.host = updatedRoom.host || state.host;
    render();
  } catch (error) {
    notify("Could not remove this player. Try again.", "error");
  }
}
async function beginLotSelection({ force = false } = {}) {
  const snapshot = await get(roomRef());
  const roomData = snapshot.val();
  if (!roomData || typeof roomData !== "object") return false;
  const players = Object.entries(roomData.players || {}).map(([id, player]) => ({ ...(player || {}), id: player?.id || id }));
  const humans = players.filter((player) => !isBotPlayer(player));
  const publicRoom = roomData.isPublic === true;
  if (players.length < 3 || (!publicRoom && humans.length < 3)) return false;
  const assignment = roleDeckForLots(players, publicRoom);
  const lotRound = String(now());
  const lots = Object.fromEntries(assignment.players.map((player, index) => [`lot_${index + 1}`, {
    role: assignment.roles[index], playerId: null, playerName: null,
  }]));
  const result = await runTransaction(roomRef(), (currentRoom) => {
    if (!currentRoom || typeof currentRoom !== "object") return;
    const room = { ...currentRoom };
    if (room.lotSelectionActive === true || (!force && room.gameStarted !== true)) return;
    const currentPlayers = { ...(room.players || {}) };
    Object.entries(currentPlayers).forEach(([id, player]) => {
      currentPlayers[id] = { ...(player || {}), role: "" };
    });
    room.players = currentPlayers;
    room.lotSelection = lots;
    room.lotSelectionRound = lotRound;
    room.lotReveals = {};
    room.lotSelectionActive = true;
    room.gameStarted = false;
    room.isShuffling = false;
    room.roundStartedAt = null;
    room.guessTimedOut = false;
    room.result = null;
    room.winner = null;
    return room;
  });
  return result.committed;
}
async function selectLot(lotId) {
  if (!state.lotSelectionActive || state.lotSelectionBusy || state.mySelectedLotId || !lotId || state.lots[lotId]?.playerId != null) return;
  state.lotSelectionBusy = true;
  state.pendingLotId = lotId;
  render();
  try {
    const result = await runTransaction(roomRef(), (currentRoom) => {
      if (!currentRoom || typeof currentRoom !== "object" || currentRoom.lotSelectionActive !== true) return;
      const players = { ...(currentRoom.players || {}) };
      const currentPlayer = players[state.playerId];
      if (!currentPlayer || isBotPlayer({ ...currentPlayer, id: state.playerId })) return;
      const lots = {};
      Object.entries(currentRoom.lotSelection || {}).forEach(([id, lot]) => { if (lot && typeof lot === "object") lots[id] = { ...lot }; });
      const chosenLot = lots[lotId];
      if (!chosenLot || chosenLot.playerId != null || Object.values(lots).some((lot) => lot.playerId?.toString() === state.playerId)) return;
      chosenLot.playerId = state.playerId;
      chosenLot.playerName = displayName(currentPlayer);
      chosenLot.chosenAt = serverTimestamp();
      players[state.playerId] = { ...currentPlayer, role: chosenLot.role || "" };

      const realIds = Object.entries(players).filter(([id, player]) => !isBotPlayer({ ...(player || {}), id })).map(([id]) => id);
      const allHumansChosen = realIds.every((id) => Object.values(lots).some((lot) => lot.playerId?.toString() === id));
      if (allHumansChosen) {
        const remainingLots = Object.values(lots).filter((lot) => lot.playerId == null);
        const bots = Object.entries(players).filter(([id, player]) => isBotPlayer({ ...(player || {}), id }));
        remainingLots.forEach((lot, index) => {
          const entry = bots[index];
          if (!entry) return;
          const [botId, bot] = entry;
          lot.playerId = botId;
          lot.playerName = displayName(bot, "Bot");
          players[botId] = { ...bot, role: lot.role || "" };
        });
      }
      return { ...currentRoom, players, lotSelection: lots };
    });
    if (!result.committed) notify("That lot is no longer available. Choose another one.", "error");
  } catch (error) {
    notify("Could not choose that lot. Try again.", "error");
    console.debug("Lot selection failed:", error);
  } finally {
    state.lotSelectionBusy = false;
    state.pendingLotId = "";
    render();
  }
}
async function revealLot(lotId) {
  if (!state.lotSelectionActive || state.mySelectedLotId !== lotId) return;
  state.locallyRevealedLots.add(lotId);
  render();
  try {
    const result = await runTransaction(roomRef(), (currentRoom) => {
      if (!currentRoom || typeof currentRoom !== "object" || currentRoom.lotSelectionActive !== true) return;
      const reveals = { ...(currentRoom.lotReveals || {}), [state.playerId]: true };
      const lots = currentRoom.lotSelection || {};
      const players = currentRoom.players || {};
      const realIds = Object.entries(players).filter(([id, player]) => !isBotPlayer({ ...(player || {}), id })).map(([id]) => id);
      const allHumansChosen = realIds.every((id) => Object.values(lots).some((lot) => lot?.playerId?.toString() === id));
      const allHumansRevealed = realIds.every((id) => reveals[id] === true);
      const room = { ...currentRoom, lotReveals: reveals };
      if (allHumansChosen && allHumansRevealed) {
        room.lotSelectionActive = false;
        room.gameStarted = true;
        room.isShuffling = false;
        room.roundStartedAt = serverTimestamp();
      }
      return room;
    });
    if (!result.committed) state.locallyRevealedLots.delete(lotId);
  } catch (_) {
    state.locallyRevealedLots.delete(lotId);
    notify("Could not reveal your lot. Try again.", "error");
  }
  render();
}
async function lockRoomForStart({ minimumPlayers = null, requireReady = true } = {}) {
  // Refresh first so an expired start lock is recovered by the service before
  // the local transaction callback evaluates the cached room.
  await get(roomRef());
  return runTransaction(roomRef(), (currentRoom) => {
    if (!currentRoom || typeof currentRoom !== "object") return;
    const room = { ...currentRoom };
    if (room.host !== state.playerId || room.gameStarted === true || room.startingGame === true) return;

    const players = Object.entries(room.players || {}).map(([id, player]) => ({
      ...(player || {}),
      id: player?.id || id,
    }));
    const humanCount = players.filter((player) => !isBotPlayer(player)).length;
    const validPlayerCount = minimumPlayers === null
      ? (room.isPublic === true ? players.length >= 3 : humanCount >= 3)
      : players.length >= minimumPlayers;
    if (!validPlayerCount || (requireReady && !players.every((player) => player.isReady === true))) return;

    room.startingGame = true;
    room.startingGameAt = now();
    return room;
  });
}

async function startGame() {
  if (!isHost() || state.busy) return;
  state.busy = true;
  render();
  let startLocked = false;
  try {
    const lockResult = await withTimeout(lockRoomForStart());
    if (!lockResult.committed) return notify("The room changed before starting. Check that all players are ready and try again.", "error");
    startLocked = true;
    const room = lockResult.snapshot.val() || {};
    const players = Object.entries(room.players || {}).map(([id, player]) => ({ ...(player || {}), id: player?.id || id }));
    const resetUpdates = { result: null, winner: null, guessTimedOut: false, botTurn: null, roundStartedAt: null, lotSelectionActive: false, lotSelection: null, lotSelectionRound: null, lotReveals: null };
    players.forEach((player) => {
      resetUpdates[`players/${player.id}/role`] = "";
      resetUpdates[`players/${player.id}/score`] = 0;
    });
    await withTimeout(update(roomRef(), resetUpdates));
    if (!await withTimeout(beginLotSelection({ force: true }))) throw new Error("At least 3 players are required to start.");
    await withTimeout(update(roomRef(), { gameStarted: false, startingGame: false, startingGameAt: null, isShuffling: false, lotSelectionActive: true }));
  } catch (error) {
    if (startLocked) await withTimeout(update(roomRef(), { startingGame: false, startingGameAt: null })).catch(() => {});
    notify(error.message || "Could not start the game. Please try again.", "error");
  } finally {
    state.busy = false;
    render();
  }
}
function showRestartModal() {
  if (!isHost()) return;
  showModal(`<div class="modal-head"><div><h2>Restart game</h2><p class="helper">Set the target score for the new game. Player scores will reset to 0.</p></div><button class="icon-button" data-action="close-modal">×</button></div><div class="stack">
    <label class="field"><span class="field-icon">${materialIcon("flag")}</span><input id="restart-max-score" type="number" min="2000" step="100" value="${state.maxScore}" aria-label="New target score"></label>
    <button class="button green" data-action="confirm-restart">${materialIcon("replay")} <span>Update score and restart</span></button>
  </div>`);
  $("#restart-max-score")?.focus();
  $("[data-action=close-modal]")?.addEventListener("click", closeModal);
  $("[data-action=confirm-restart]")?.addEventListener("click", restartGame);
}
async function restartGame() {
  if (!isHost() || state.busy) return;
  const parsedScore = Number($("#restart-max-score")?.value || state.maxScore);
  if (!Number.isInteger(parsedScore) || parsedScore < 2000) {
    return notify("Target score must be a whole number of at least 2000.", "error");
  }
  closeModal();
  state.busy = true;
  let startLocked = false;
  try {
    const lockResult = await withTimeout(lockRoomForStart({ minimumPlayers: 3, requireReady: false }));
    if (!lockResult.committed) {
      const lobbyResult = await runTransaction(roomRef(), (currentRoom) => {
        if (!currentRoom || typeof currentRoom !== "object") return;
        const room = { ...currentRoom };
        if (room.host !== state.playerId || room.gameStarted === true || room.startingGame === true) return;
        const players = { ...(room.players || {}) };
        if (Object.keys(players).length >= 3) return;
        room.gameStarted = false;
        room.startingGame = false;
        room.result = null;
        room.winner = null;
        room.isShuffling = false;
        room.guessTimedOut = false;
        Object.entries(players).forEach(([id, player]) => {
          players[id] = { ...(player || {}), role: "", score: 0, isReady: false };
        });
        room.players = players;
        return room;
      });
      if (lobbyResult.committed) {
        notify("At least 3 players are required. The lobby is open for another player.", "error");
      } else {
        notify("The room changed before restarting. Please try again.", "error");
      }
      return;
    }
    startLocked = true;
    const room = lockResult.snapshot.val() || {};
    const players = Object.entries(room.players || {}).map(([id, player]) => ({ ...(player || {}), id: player?.id || id }));
    const updates = { maxScore: parsedScore, gameStarted: false, startingGame: false, startingGameAt: null, result: null, winner: null, isShuffling: false, guessTimedOut: false, roundStartedAt: null, lotSelectionActive: false, lotSelection: null, lotSelectionRound: null, lotReveals: null };
    players.forEach((player) => {
      updates[`players/${player.id}/role`] = "";
      updates[`players/${player.id}/score`] = 0;
      updates[`players/${player.id}/isReady`] = true;
    });
    await withTimeout(update(roomRef(), updates));
    if (!await withTimeout(beginLotSelection({ force: true }))) throw new Error("At least 3 players are required to restart.");
    await withTimeout(update(roomRef(), { gameStarted: false, startingGame: false, startingGameAt: null, isShuffling: false, lotSelectionActive: true }));
  } catch (error) {
    if (startLocked) await withTimeout(update(roomRef(), { startingGame: false, startingGameAt: null })).catch(() => {});
    notify(error.message || "Could not restart the game. Please try again.", "error");
  } finally {
    state.busy = false;
  }
}
async function guess(targetId, policeId = state.playerId) {
  const current = state.players[policeId]; const target = state.players[targetId];
  if (!current || current.role !== "Police" || state.result || !target) return;
  let resultMessage = "";
  try {
    const transaction = await runTransaction(roomRef(), (currentRoom) => {
      if (!currentRoom || typeof currentRoom !== "object") return;
      const room = { ...currentRoom };
      if (room.gameStarted !== true || room.result || room.isShuffling === true) return;
      const players = Object.entries(room.players || {}).map(([id, player]) => ({ ...(player || {}), id: player?.id || id }));
      const police = players.find((player) => player.id === policeId && player.role === "Police");
      const targetPlayer = players.find((player) => player.id === targetId);
      const thief = players.find((player) => player.role === "Thief");
      if (!police || !targetPlayer || !thief) return;

      const correct = targetPlayer.role === "Thief";
      const guessedName = displayName(targetPlayer);
      const thiefName = displayName(thief);
      const scores = Object.fromEntries(players.map((player) => [player.id, Number(player.score || 0)]));
      if (correct) {
        scores[police.id] += 500;
        resultMessage = `✅ Police guessed ${guessedName} correctly: ${thiefName} was the Thief!`;
      } else {
        scores[police.id] -= 500;
        scores[thief.id] += 500;
        resultMessage = `❌ Wrong guess! 😅 Police guessed ${guessedName}. ${thiefName} was the real Thief.`;
      }
      players.forEach((player) => {
        if (player.id !== police.id && player.id !== thief.id) scores[player.id] += roleRoundScore(player.role);
      });

      const updatedPlayers = { ...(room.players || {}) };
      players.forEach((player) => {
        updatedPlayers[player.id] = { ...(updatedPlayers[player.id] || {}), score: scores[player.id] };
      });
      room.players = updatedPlayers;
      const winner = players
        .map((player) => ({ ...player, score: scores[player.id] }))
        .filter((player) => player.score >= Number(room.maxScore || 2000))
        .sort((first, second) => second.score - first.score)[0];
      if (winner) {
        room.gameStarted = false;
        room.startingGame = false;
        room.result = `🏆 ${displayName(winner)} wins with ${winner.score} points!`;
        room.winner = { id: winner.id, name: displayName(winner), score: winner.score };
      } else {
        room.result = resultMessage;
      }
      return room;
    });
    if (!transaction.committed) return;
  } catch (error) {
    console.debug("Score update failed:", error);
    notify("Could not update the score. Please try again.", "error");
    return;
  }
  await new Promise((resolve) => setTimeout(resolve, 5000));
  if (!state.gameStarted || state.result !== resultMessage || state.isShuffling) return;
  await update(roomRef(), { isShuffling: true });
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await beginLotSelection();
}
async function reshuffleRoles() {
  const started = await beginLotSelection();
  if (!started) await update(roomRef(), { isShuffling: false });
}
async function manualReshuffle() {
  if (!isHost() || !state.gameStarted || state.isShuffling) return;
  try {
    await update(roomRef(), { isShuffling: true });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await beginLotSelection();
    notify("Roles reshuffled for the next round.", "success");
  } catch (_) {
    await update(roomRef(), { isShuffling: false }).catch(() => {});
    notify("Could not reshuffle roles. Try again.", "error");
  }
}
async function endGame() {
  if (!isHost()) return;
  if (!confirm("End this game and show the final scores?")) return;
  const sorted = playerList().sort((a, b) => Number(b.score || 0) - Number(a.score || 0));
  const winner = sorted[0];
  await update(roomRef(), { gameStarted: false, startingGame: false, result: "🏁 Final scores are ready.", winner: winner ? { id: winner.id, name: displayName(winner), score: Number(winner.score || 0) } : null });
}
async function leaveRoom(ask = true) {
  if (ask && !confirm("Are you sure you want to leave this room?")) return;
  if (state.roomCode) {
    const departingPlayerId = state.playerId;
    const targetRoomRef = roomRef();
    try {
      const currentSnapshot = await get(targetRoomRef);
      const knownRoom = currentSnapshot.val();
      await runTransaction(targetRoomRef, (currentRoom) => {
        const seedRoom = currentRoom && typeof currentRoom === "object"
          ? currentRoom
          : (knownRoom && typeof knownRoom === "object" ? knownRoom : null);
        if (!seedRoom) return;
        const room = { ...seedRoom };
        const players = { ...(room.players || {}) };
        if (!players[departingPlayerId]) return room;

        const wasHost = room.host === departingPlayerId;
        delete players[departingPlayerId];
        room.quitPlayers = { ...(room.quitPlayers || {}), [departingPlayerId]: true };

        const humanPlayers = Object.entries(players).filter(([, player]) => !isBotPlayer({ ...(player || {}) }));
        if (!humanPlayers.length) return null;

        const currentHost = players[room.host];
        if (wasHost || !currentHost || isBotPlayer({ ...(currentHost || {}), id: room.host })) {
          room.host = humanPlayers[0][0];
        }

        // A private match cannot continue without the minimum real players.
        // Return the remaining users to the lobby instead of leaving a stale Police or
        // Thief card on screen after somebody quits.
        if ((room.gameStarted === true && room.isPublic !== true && humanPlayers.length < 3) || room.lotSelectionActive === true) {
          room.gameStarted = false;
          room.startingGame = false;
          room.startingGameAt = null;
          room.isShuffling = false;
          room.guessTimedOut = false;
          room.lotSelectionActive = false;
          room.lotSelection = null;
          room.lotSelectionRound = null;
          room.lotReveals = null;
          room.result = room.isPublic === true
            ? "⚠️ A player left. The lot selection was reset."
            : "⚠️ A player left. At least 3 real players are required. The lobby is open.";
          room.winner = null;
          Object.entries(players).forEach(([id, player]) => {
            players[id] = { ...(player || {}), role: "", score: 0, isReady: false };
          });
        }
        room.players = players;
        return room;
      });
    } catch (_) {}
  }
  closeSubscriptions(); localStorage.removeItem("lastRoom"); state.roomCode = ""; state.view = "home"; state.players = {}; render();
}
async function sendMessage(message) {
  const text = message.trim().slice(0, 160); if (!text || !state.roomCode) return;
  const sender = displayName(me());
  try {
    await set(push(roomRef("messages")), { sender, senderId: state.playerId, message: text, timestamp: serverTimestamp() });
  } catch (error) {
    console.debug("Message send failed:", error);
    throw new Error("Could not send the message. Please try again.");
  }
}
async function sendReaction(emoji) {
  const sender = displayName(me());
  const reactionRef = push(roomRef("reactions"));
  state.reactionKeys.add(reactionRef.key);
  await set(reactionRef, { emoji, sender, timestamp: serverTimestamp() });
  showReaction(emoji, sender);
}
async function sendAudioSticker(sticker) {
  if (!sticker || !state.roomCode) return;
  const sender = displayName(me());
  const reactionRef = push(roomRef("reactions"));
  state.reactionKeys.add(reactionRef.key);
  const reaction = {
    type: "voiceSticker",
    emoji: sticker.emoji,
    label: sticker.label,
    imageAsset: sticker.image,
    audioAsset: sticker.audio,
    sender,
    senderId: state.playerId,
    timestamp: serverTimestamp()
  };
  try {
    showAudioSticker(reaction, sender);
    await set(reactionRef, reaction);
  } catch (error) {
    state.reactionKeys.delete(reactionRef.key);
    notify("Could not send the audio sticker.", "error");
  }
}
function showReaction(emoji, sender) {
  const bubble = document.createElement("div"); bubble.className = "reaction"; bubble.innerHTML = `<span class="reaction-emoji">${emoji}</span><small>${escapeHTML(sender)}</small>`; document.body.append(bubble); setTimeout(() => bubble.remove(), 2500);
}
function stickerUrl(source) {
  if (!source) return "";
  if (/^https?:\/\//i.test(source)) return source;
  return new URL(source.replace(/^assets\//, ""), stickerCatalogUrl).href;
}
function stickerByAudio(source) {
  const clean = String(source || "").split("/assets/").pop() || source;
  return audioStickers.find((sticker) => sticker.audio === clean) || null;
}
function playAudioSticker(source, notifyOnBlock = false) {
  if (!audioState.speaker || !source) return;
  const audio = new Audio(stickerUrl(source));
  audio.preload = "auto";
  audio.setAttribute("playsinline", "");
  audio.volume = 0.95;
  audio.play().catch(() => { if (notifyOnBlock) notify("Tap the audio sticker's play button to hear it."); });
}
function showAudioSticker(reaction, sender) {
  const sticker = stickerByAudio(reaction.audioAsset) || {};
  const image = reaction.imageAsset || sticker.image;
  const bubble = document.createElement("div");
  bubble.className = "reaction audio-reaction";
  bubble.innerHTML = `<div class="audio-reaction-card">${image ? `<img src="${escapeHTML(stickerUrl(image))}" alt="${escapeHTML(reaction.label || sticker.label || "Audio sticker")}">` : `<span class="reaction-emoji">${escapeHTML(reaction.emoji || "🎙️")}</span>`}<div class="audio-reaction-copy"><strong>${escapeHTML(reaction.label || sticker.label || "Audio sticker")}</strong><button type="button" class="audio-play">▶ Play sound</button></div></div><small>${escapeHTML(sender)}</small>`;
  document.body.append(bubble);
  const play = () => playAudioSticker(reaction.audioAsset, true);
  bubble.querySelector(".audio-play")?.addEventListener("click", play);
  playAudioSticker(reaction.audioAsset);
  setTimeout(() => bubble.remove(), 5500);
}
function shareRoom() {
  const link = `${location.origin}${location.pathname.replace(/\/$/, "")}/${state.roomCode}`;
  const text = `🎮 Join my Police • Thief game room!\nRoom Code: ${state.roomCode}\n${link}`;
  if (navigator.share) navigator.share({ title: "Police • Thief", text, url: link }).catch(() => {}); else { navigator.clipboard?.writeText(text); notify("Room link copied.", "success"); }
}
function openApp() {
  if (!/Android/i.test(navigator.userAgent)) {
    window.open(playStoreUrl, "_blank", "noopener");
    return;
  }
  let fallbackTimer = setTimeout(() => {
    if (document.visibilityState === "visible") window.location.assign(playStoreUrl);
  }, 900);
  window.addEventListener("pagehide", () => clearTimeout(fallbackTimer), { once: true });
  window.location.assign(playStoreAppUrl);
}

function homeView() {
  return `<main class="screen"><header class="topbar"><button class="icon-button" data-action="appearance" title="Appearance settings">${materialIcon("tune")}</button></header><div class="entry-content">
    <div class="brand"><img src="logo.png" alt="Police Thief logo"><p class="brand-copy">A social deduction game of<br>police, thieves and clever guesses.</p></div>
    <section class="entry-card"><h1>Ready to play?</h1><p class="helper">Join friends with a room code or start a new game.</p><div class="stack">
      <label class="field"><span class="field-icon">${materialIcon("vpn_key")}</span><input id="room-code" maxlength="8" placeholder="ROOM1234" aria-label="Room code" autocomplete="off"></label>
      <button class="button primary" data-action="join" ${state.busy ? "disabled" : ""}>${materialIcon("login")} <span>Join room</span></button><button class="button outline" data-action="create" ${state.busy ? "disabled aria-busy=\"true\"" : ""}>${state.creatingRoom ? '<span class="spinner" aria-hidden="true"></span><span>Creating room...</span>' : `${materialIcon("add_circle")} <span>Create a new room</span>`}</button>
      <div class="divider">OR</div><button class="button coral" data-action="random" ${state.randomBusy ? "disabled aria-busy=\"true\"" : ""}>${state.randomBusy ? '<span class="spinner" aria-hidden="true"></span><span>Finding a room...</span>' : `${materialIcon("shuffle")} <span>Join a random room</span>`}</button>
      <button class="button app-button" data-action="open-app">${materialIcon("smartphone")} <span>Open app</span></button>
    </div></section>${adSlot("home")}<button class="tutorial" data-action="tutorial">${materialIcon("play_circle")}&nbsp; How to play · എങ്ങനെ കളിക്കാം?</button>
  </div></main>`;
}
function lobbyView() {
  const list = playerList(); const current = me() || {}; const readyCount = list.filter((player) => player.isReady).length; const everyoneReady = list.length > 0 && readyCount === list.length;
  const name = escapeHTML(current.name || localStorage.getItem("playerName") || "");
  const roomRule = state.isPublic ? "Random rooms may include bot players." : "At least 3 real users are required to start.";
  return `<section class="panel hero-panel"><span class="hero-icon">${materialIcon("groups")}</span><div><strong>Lobby</strong><span>${roomRule}</span></div></section>
    <section class="panel name-panel"><div class="panel-title">Set up your player</div><p class="panel-subtitle">Choose a name your friends will recognize.</p><label class="field"><span class="field-icon">${materialIcon("person")}</span><input id="player-name" value="${name}" placeholder="e.g. Alex" maxlength="24" autocomplete="nickname"></label></section>
    ${isHost() ? `<section class="panel score-panel"><div class="score-head"><div class="panel-title"><span class="accent">${materialIcon("flag")}</span> Game target</div><span class="score-pill">${state.maxScore} pts</span></div><p class="panel-subtitle">The first player to reach this score wins.</p><label class="field"><span class="field-icon">${materialIcon("speed")}</span><input id="max-score" type="number" min="2000" step="100" value="${state.maxScore}" aria-label="Maximum score"></label></section>` : ""}
    <section class="panel"><div class="ready-head"><div class="panel-title"><span style="color:var(--green)">${materialIcon("check_circle")}</span> Ready check</div><span class="ready-count">${readyCount}/${list.length}</span></div><p class="ready-copy">${current.isReady ? (everyoneReady ? "Everyone is ready. The host can start the game." : "You are ready. Waiting for the others.") : "Tap ready when you are set to play."}</p><div class="button-row"><button class="button ${current.isReady ? "green" : "primary"}" data-action="ready">${materialIcon("check")} <span>${current.isReady ? (isHost() ? "Waiting for others…" : "Ready") : "Ready"}</span></button>${everyoneReady ? `<button class="button green" data-action="start" ${!isHost() ? "disabled" : ""}>${materialIcon("play_arrow")} <span>${state.startingGame ? "Starting game…" : "Start game"}</span></button>` : ""}</div></section>
    <div class="section-title">${materialIcon("groups")} <span>Players</span></div><div class="player-list">${list.length ? list.map(playerRow).join("") : `<div class="empty-state">Waiting for players…</div>`}</div>`;
}
function playerRow(player) {
  const isMe = player.id === state.playerId; const canRemove = isHost() && !player.isReady && !isMe && !state.gameStarted;
  const name = displayName(player);
  return `<div class="player-row"><div class="player-avatar ${player.isReady ? "ready" : ""}">${player.isReady ? materialIcon("check") : initials(name)}</div><div class="player-info"><div class="player-name">${escapeHTML(name)}${isMe ? " · You" : ""}</div><div class="player-status ${player.isReady ? "ready" : ""}">${player.isReady ? "Ready to play" : "Not ready yet"}</div></div>${canRemove ? `<button class="mini-button" data-action="remove-player" data-player-id="${player.id}" title="Remove player">${materialIcon("person_remove")}</button>` : `<span class="material-symbols-rounded" aria-hidden="true">chevron_right</span>`}</div>`;
}
function lotSelectionView() {
  const lots = Object.entries(state.lots || {}).sort(([first], [second]) => Number(first.split("_").at(-1)) - Number(second.split("_").at(-1)));
  const selected = state.mySelectedLotId;
  const myRevealed = selected && (state.lotReveals[state.playerId] === true || state.locallyRevealedLots.has(selected));
  const humanPlayers = playerList().filter((player) => !isBotPlayer(player));
  const claimedHumans = lots.filter(([, lot]) => lot.playerId && humanPlayers.some((player) => player.id === lot.playerId)).length;
  const allChosen = claimedHumans >= humanPlayers.length;
  const cards = lots.map(([lotId, lot], index) => {
      const claimedBy = lot.playerId?.toString() || "";
      const mine = claimedBy === state.playerId;
      const pending = state.pendingLotId === lotId;
      const revealed = mine && (myRevealed || state.lotReveals[state.playerId] === true);
      const action = pending ? "lot-wait" : !claimedBy && !state.lotSelectionBusy ? "select-lot" : mine && !revealed ? "reveal-lot" : "lot-wait";
      const role = lot.role?.toString() || "";
      const label = pending ? "Choosing…" : !claimedBy ? "Tap to choose" : mine && !revealed ? "Tap to reveal" : mine ? (roleMalayalam[role] || role) : `${escapeHTML(lot.playerName || "A player")} chose this lot`;
      return `<button class="lot-card ${mine || pending ? "mine" : ""} ${pending ? "pending" : ""} ${revealed ? "revealed" : ""}" data-action="${action}" data-lot-id="${escapeHTML(lotId)}" ${action === "lot-wait" ? "aria-disabled=\"true\"" : ""}><span class="lot-fold" aria-hidden="true"></span><span class="lot-icon">${materialIcon(pending ? "hourglass_top" : revealed ? "verified" : mine ? (action === "reveal-lot" ? "touch_app" : "check_circle") : claimedBy ? "person_pin_circle" : "local_activity")}</span><strong>LOT ${index + 1}</strong><span>${label}</span>${revealed ? `<small>${escapeHTML(role)}</small>` : ""}</button>`;
  }).join("");
  const intro = state.pendingLotId
    ? "Choosing your lot…"
    : selected
    ? (myRevealed ? "Your role is revealed. Waiting for the other players." : "Tap your chosen lot again to fold it open and reveal your role.")
    : "Choose one lot. Everyone can see your choice, but the role stays hidden.";
  return `<section class="lot-hero"><span class="lot-hero-icon">${materialIcon("local_activity")}</span><div><strong>Choose your lot</strong><span>${intro}</span></div></section>
    <section class="lot-panel"><div class="lot-progress"><strong>${claimedHumans}/${humanPlayers.length} players chose</strong><span>${allChosen ? "Reveal your roles to begin." : "Pick any available lot."}</span></div><div class="lot-grid">${cards}</div></section>`;
}
function roleSyncView() { return `<section class="shuffle-card"><span class="shuffle-icon">${materialIcon("sync")}</span><h2>Preparing the round…</h2><p>Your role and the player list are syncing. Please wait a moment.</p><span class="spinner dark-spinner"></span></section>`; }
function roleCard(current) {
  const role = current.role || "";
  const content = `<div class="role-card"><div class="role-icon">${materialIcon("admin_panel_settings")}</div><div><div class="overline">Your role</div><div class="role-name">${escapeHTML(roleMalayalam[role] || role)}</div><div class="role-en">${escapeHTML(role || "The first round is starting")}</div></div><span class="lock">${materialIcon("lock")}</span></div>`;
  return `<div class="game-card">${content}</div>`;
}
function gameView() {
  const current = me() || {}; const all = playerList(); const police = all.find((player) => player.role === "Police"); const targets = all.filter((player) => player.id !== state.playerId && player.role);
  const isFinal = isFinalResult();
  const rolesReady = Boolean(current.role) && all.length > 0 && all.every((player) => player.role) && Boolean(police);
  if (!isFinal && !rolesReady) return roleSyncView();
  return `${isFinal ? finalCard() : roleCard(current)}
    ${current.role === "Police" ? `<div class="timer-card"><div class="timer-head">${materialIcon("timer")} <span>Time to make your guess</span><span class="timer-value">${state.timer}s</span></div><div class="progress"><span style="width:${(state.timer / 60) * 100}%"></span></div></div><div class="guess-title"><span>${materialIcon("search")}</span><div><strong>Find the thief</strong><small>Choose the player you think is the thief.</small></div></div><div class="guess-list">${targets.map((player, index) => `<button class="guess-card" data-action="guess" data-player-id="${player.id}" ${state.result ? "disabled" : ""}><span class="number">${index + 1}</span><span class="player-info"><span class="player-name">${escapeHTML(displayName(player, `Player ${index + 1}`))}</span><span class="player-status ${player.isOnline ? "ready" : ""}">${player.isOnline ? "Online · ready to be guessed" : "Offline"}</span></span><span class="guess-action">${materialIcon("search")}</span></button>`).join("")}</div>` : `<div class="police-card"><span style="font-size:28px">${materialIcon("local_police")}</span><div><span>The police is</span><strong>${escapeHTML(displayName(police))}</strong><span>Stay sharp and watch the table.</span></div></div>`}
    ${state.result && !isFinal ? `<div class="result-card"><span class="result-icon">${state.result.startsWith("✅") ? "✓" : "!"}</span><span>${escapeHTML(state.result)}</span></div>` : ""}
    ${scoreboard()}${isHost() ? hostControls() : ""}`;
}
function scoreboard() { const sorted = playerList().sort((a, b) => Number(b.score || 0) - Number(a.score || 0)); return `<section class="panel scoreboard"><div class="scoreboard-head"><div class="panel-title">Scoreboard</div><button class="icon-button" data-action="scoreboard">${materialIcon(state.scoreboardOpen ? "keyboard_arrow_up" : "keyboard_arrow_down")}</button></div>${state.scoreboardOpen ? `<div class="scoreboard-list">${sorted.map((player, index) => `<div class="score-line"><span class="rank">${index + 1}</span><strong>${escapeHTML(displayName(player, `Player ${index + 1}`))}</strong><small>${player.isOnline ? "Online" : "Offline"} · ${Number(player.score || 0)} pts</small></div>`).join("")}</div>` : ""}</section>`; }
function hostControls() {
  const policeMissing = !playerList().some((player) => player.role === "Police");
  const reshuffleReason = policeMissing ? "The Police role is still unavailable." : "The police did not choose a thief in time.";
  const canReshuffle = state.gameStarted && !state.result && !state.isShuffling && (policeMissing || state.timer <= 0);
  return `<section class="host-card"><div class="panel-title">${materialIcon("settings")} Host controls</div><div class="stack">${canReshuffle ? `<div class="reshuffle-notice">${escapeHTML(reshuffleReason)}</div><button class="button purple" data-action="reshuffle">${materialIcon("shuffle")} <span>Reshuffle roles</span></button>` : ""}<button class="button coral" data-action="end-game">${materialIcon("stop_circle")} <span>${state.result?.startsWith("🏁") ? "End room" : "End game and show scores"}</span></button>${state.result?.startsWith("🏁") ? `<button class="button outline" data-action="restart">${materialIcon("replay")} <span>Play another round</span></button>` : ""}</div></section>`;
}
function finalCard() { const sorted = playerList().sort((a, b) => Number(b.score || 0) - Number(a.score || 0)); const winner = sorted[0]; return `<section class="panel final-card"><div class="panel-title">🏆 <span>Final scores</span></div>${winner ? `<div class="winner"><span class="winner-icon">★</span><span class="winner-name">${escapeHTML(displayName(winner))}</span><span class="winner-score">${Number(winner.score || 0)}</span></div><div class="final-list">${sorted.map((player, index) => `<div class="score-line"><span class="rank">${index + 1}</span><strong>${escapeHTML(displayName(player, `Player ${index + 1}`))}</strong><small>${Number(player.score || 0)} pts</small></div>`).join("")}</div>` : `<p>Final scores are ready.</p>`}${isHost() ? `<div class="stack final-actions"><button class="button green" data-action="restart">${materialIcon("replay")} <span>Restart game</span></button></div>` : `<p class="final-waiting">Final scores are ready. Waiting for the host to restart.</p>`}</section>`; }
function shufflingView() { return `<section class="shuffle-card"><span class="shuffle-icon">${materialIcon("shuffle")}</span><h2>Roles are shuffling…</h2><p>Please wait while Police and Thief are reassigned for the next round.</p><span class="spinner dark-spinner"></span></section>`; }
function chatDock() { const sorted = Object.values(state.messages || {}).sort((a, b) => Number(a.timestamp || 0) - Number(b.timestamp || 0)).slice(-3); return `${state.chatOpen ? `<div class="chat-box"><div class="chat-head">${materialIcon("forum")} <span>Live chat</span><button class="icon-button" data-action="chat-close">${materialIcon("close")}</button></div><div class="messages">${sorted.length ? sorted.map((message) => `<div class="message"><strong>${escapeHTML(message.sender)}:</strong> ${escapeHTML(message.message)}</div>`).join("") : `<span class="helper">No messages yet. Say hello!</span>`}</div><form class="chat-form" data-form="chat"><input data-chat-input name="message" value="${escapeHTML(state.chatDraft)}" placeholder="Say something…" maxlength="160" autocomplete="off"><button type="submit" aria-label="Send message">${materialIcon("send")}</button></form></div>` : `<button class="chat-preview" data-action="chat-open">${materialIcon("forum")} <span>Show messages</span></button>`}<nav class="dock"><button class="dock-item" data-action="chat-open"><span class="dock-icon message-icon">${materialIcon(state.chatOpen ? "chat_bubble" : "mark_chat_unread")}</span><span class="dock-label">Messages</span></button><button class="dock-item" data-action="emoji"><span class="dock-icon reaction-icon">${materialIcon("emoji_emotions")}</span><span class="dock-label">React</span></button><button class="dock-item" data-action="mic"><span class="dock-icon mic-icon ${audioState.mic ? "" : "is-off"}">${materialIcon(audioState.mic ? "mic" : "mic_off")}</span><span class="dock-label">${audioState.mic ? "Mute" : "Unmute"}</span></button><button class="dock-item" data-action="sound"><span class="dock-icon sound-icon ${audioState.speaker ? "" : "is-off"}">${materialIcon(audioState.speaker ? "volume_up" : "volume_off")}</span><span class="dock-label">${audioState.speaker ? "Sound" : "Muted"}</span></button><button class="dock-item" data-action="speaker"><span class="dock-icon speaker-icon">${materialIcon("phone_in_talk")}</span><span class="dock-label">Speaker</span></button></nav>`; }
function roomView() { const content = state.lotSelectionActive ? lotSelectionView() : state.gameStarted ? (state.isShuffling ? shufflingView() : gameView()) : (isFinalResult() ? finalCard() : lobbyView()); return `<main class="room-app"><header class="room-header"><div class="room-title">Room: ${escapeHTML(state.roomCode)}</div><button class="icon-button" data-action="share" title="Share room">${materialIcon("share")}</button><button class="icon-button exit-button" data-action="leave" title="Quit room">${materialIcon("logout")}</button></header><div class="room-main">${content}${adSlot("room")}</div>${chatDock()}</main>`; }
function render() {
  // Room listeners can render while someone is typing. Keep the draft in
  // state so a live player/message update does not replace the input with a
  // fresh empty element and silently discard the text.
  const activeInput = document.activeElement?.matches?.("[data-chat-input]") ? document.activeElement : null;
  const selectionStart = activeInput?.selectionStart;
  const selectionEnd = activeInput?.selectionEnd;
  if (activeInput) state.chatDraft = activeInput.value;
  document.documentElement.classList.toggle("dark", state.theme === "dark");
  $("#app").innerHTML = state.view === "home" ? homeView() : roomView();
  bindEvents();
  hydrateAds();
  if (activeInput) {
    const nextInput = $("[data-chat-input]");
    nextInput?.focus({ preventScroll: true });
    if (selectionStart !== null && selectionEnd !== null) nextInput?.setSelectionRange(selectionStart, selectionEnd);
  }
}

function bindEvents() {
  document.querySelectorAll("[data-action]").forEach((element) => element.addEventListener("click", async () => {
    const action = element.dataset.action;
    if (action === "appearance") return showAppearance(); if (action === "close-modal") return closeModal(); if (action === "join") return joinRoom($("#room-code")?.value || ""); if (action === "create") return createRoom(); if (action === "random") return joinRandomRoom();
    if (action === "tutorial") return window.open("https://www.youtube.com/watch?v=QovcaTYNLlE", "_blank", "noopener"); if (action === "open-app") return openApp(); if (action === "ready") return markReady(); if (action === "start") return startGame(); if (action === "remove-player") return removePlayer(element.dataset.playerId);
    if (action === "share") return shareRoom(); if (action === "leave") return leaveRoom(); if (action === "scoreboard") { state.scoreboardOpen = !state.scoreboardOpen; return render(); }
    if (action === "select-lot") return selectLot(element.dataset.lotId);
    if (action === "reveal-lot") return revealLot(element.dataset.lotId);
    if (action === "guess") return guess(element.dataset.playerId); if (action === "reshuffle") return manualReshuffle(); if (action === "end-game") return endGame(); if (action === "restart") return showRestartModal(); if (action === "chat-open") { state.chatOpen = true; return render(); } if (action === "chat-close") { state.chatOpen = false; return render(); }
    if (action === "emoji") return showEmojiPicker(); if (action === "mic") return initAudio(); if (action === "sound") return toggleSound(); if (action === "speaker") return enableSound();
  }));
  document.querySelectorAll("[data-theme]").forEach((button) => button.addEventListener("click", () => { setTheme(button.dataset.theme); closeModal(); }));
  $("#room-code")?.addEventListener("input", (event) => {
    const rawCode = event.target.value;
    event.target.value = rawCode.toLowerCase().startsWith("room_")
      ? `room_${rawCode.slice(5).replace(/\D/g, "")}`
      : rawCode.toUpperCase().replace(/[^A-Z0-9]/g, "");
  });
  $("#room-code")?.addEventListener("keydown", (event) => { if (event.key === "Enter") joinRoom(event.target.value); });
  $("#player-name")?.addEventListener("change", (event) => saveName(event.target.value)); $("#player-name")?.addEventListener("blur", (event) => saveName(event.target.value));
  $("#max-score")?.addEventListener("change", (event) => setMaxScore(event.target.value));
  $("[data-chat-input]")?.addEventListener("input", (event) => { state.chatDraft = event.target.value; });
  $("[data-form=chat]")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const message = form.message.value;
    state.chatDraft = "";
    // Clear the live element before the async write. The adapter broadcasts
    // the room update before the write promise resolves, so render() may run
    // while this handler is still awaiting sendMessage().
    form.reset();
    try {
      await sendMessage(message);
    } catch (error) {
      state.chatDraft = message;
      notify(error.message || "Could not send the message. Please try again.", "error");
      render();
    }
  });
}
async function showEmojiPicker() {
  await loadAudioStickerCatalog();
  showModal(`<div class="modal-head"><div><h2>Send a reaction</h2><p class="helper">Send an emoji or play an audio sticker for everyone.</p></div><button class="icon-button" data-action="close-modal">×</button></div><h3 class="picker-section-title">Emoji</h3><div class="emoji-grid">${emojis.map((emoji) => `<button class="emoji-button" data-emoji="${emoji}">${emoji}</button>`).join("")}</div><h3 class="picker-section-title">Audio stickers <span>🔊</span></h3><div class="sticker-grid">${audioStickers.map((sticker, index) => `<button class="sticker-button" data-sticker-index="${index}" title="Send ${escapeHTML(sticker.label)}"><img src="${escapeHTML(stickerUrl(sticker.image))}" alt=""><span>${escapeHTML(sticker.label)}</span><b>▶</b></button>`).join("")}</div>`);
  $(".modal [data-action=close-modal]")?.addEventListener("click", closeModal);
  document.querySelectorAll("[data-emoji]").forEach((button) => button.addEventListener("click", async () => { closeModal(); await sendReaction(button.dataset.emoji); }));
  document.querySelectorAll("[data-sticker-index]").forEach((button) => button.addEventListener("click", async () => { closeModal(); await sendAudioSticker(audioStickers[Number(button.dataset.stickerIndex)]); }));
}

window.addEventListener("beforeunload", () => updatePresence(false));
window.addEventListener("online", () => state.roomCode && updatePresence(true));
document.addEventListener("visibilitychange", () => state.roomCode && updatePresence(!document.hidden));

async function restoreRoom() {
  const queryRoom = new URLSearchParams(location.search).get("room") || "";
  const rawPathRoom = queryRoom || decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
  const pathRoom = rawPathRoom.toLowerCase().startsWith("room_")
    ? `room_${rawPathRoom.slice(5).replace(/\D/g, "")}`
    : rawPathRoom.toUpperCase();
  if (pathRoom && (/^ROOM\d{4}$/.test(pathRoom) || /^room_\d+$/.test(pathRoom))) {
    await joinRoom(pathRoom);
    return;
  }
  const lastRoom = localStorage.getItem("lastRoom");
  if (!lastRoom) return render();
  try { const snapshot = await get(ref(db, `rooms/${lastRoom}/players/${state.playerId}`)); if (snapshot.exists()) await enterRoom(lastRoom); else { localStorage.removeItem("lastRoom"); render(); } }
  catch (_) { render(); }
}
restoreRoom();
