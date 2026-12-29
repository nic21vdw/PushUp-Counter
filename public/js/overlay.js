/**
 * The push-up tracker, as one thing OBS displays.
 *
 * Subscribers arriving while you are live push the number up (the server does
 * that, off the YouTube API). The webcam watching you pushes it down. Nothing
 * else moves it — there is no button here, and no endpoint behind one.
 *
 * The page draws a rounded camera tile with the pose skeleton on it and the
 * count beside it, on a transparent background, so the whole panel composites
 * over your scene as a single browser source.
 */

import { RepCounter, DEFAULT_OPTIONS } from "./rep-counter.js";
import { anglesFromLandmarks } from "./pose-math.js";
import { CounterClient } from "./counter-client.js";
import { StatusSlots } from "./status-slots.js";
import { RepSound, SOUND_NAMES, SOUND_LABELS } from "./rep-sound.js";
import {
  parseOverlayOptions,
  parseDetectionOptions,
} from "./overlay-options.js";
import { checkFraming, FRAMING } from "./framing.js";
import { buildOverlayUrl } from "./obs-link.js";
import { hypeState, repsToReplay, observeServer, within } from "./hype-sync.js";
import { hudModel, CelebrationGate, trackingQuality } from "./scene-hud.js";

const params = new URLSearchParams(location.search);
const options = parseOverlayOptions(params);
const spectator = !options.count && !options.video;
document.body.dataset.count = options.count ? "1" : "0";

/**
 * This page is two things: the browser source OBS composites, and the window
 * you open to set the thing up. Everything meant for the second — the detector
 * readout, the fault box, the gear — appears only once a pointer has moved,
 * because OBS has no pointer and never will. That is what lets the window you
 * open be the setup view by default without any of it reaching the stream.
 *
 * `?setup=1` forces it on regardless, and `?setup=0` off, for the cases where
 * you want to be sure rather than to be clever.
 */
const setupWasNamed = params.has("setup");
let pointerSeen = false;
const isSetupView = () => (setupWasNamed ? options.setup : pointerSeen);

const video = document.getElementById("video");
const canvas = document.getElementById("stage");
const panel = document.getElementById("panel");
const tile = document.getElementById("tile");
const countEl = document.getElementById("count");
const labelEl = document.getElementById("label");
const progressEl = document.getElementById("progress");
const progressText = document.getElementById("progress-text");
const progressCount = document.getElementById("progress-count");
const barFill = document.getElementById("bar").querySelector("i");
const sublineEl = document.getElementById("subline");
const tuneEl = document.getElementById("tune");
const coachEl = document.getElementById("coach");
const statusEl = document.getElementById("status");
const optionsEl = document.getElementById("options");
const optionsOpen = document.getElementById("options-open");
const optionsClose = document.getElementById("options-close");
const optCamera = document.getElementById("opt-camera");
const optSound = document.getElementById("opt-sound");
const optVolume = document.getElementById("opt-volume");
const optVolumeValue = document.getElementById("opt-volume-value");
const optionsNote = document.getElementById("options-note");
const optSaved = document.getElementById("opt-saved");
const statTodo = document.getElementById("stat-todo");
const statDone = document.getElementById("stat-done");
const statOwed = document.getElementById("stat-owed");
const statSubs = document.getElementById("stat-subs");
const statDetector = document.getElementById("stat-detector");
const statLastRep = document.getElementById("stat-lastrep");
const phaseEl = document.getElementById("phase");
const trackEl = document.getElementById("trackchip");
const targetEl = document.getElementById("target");
const ticksEl = document.getElementById("ticks");
const setlineEl = document.getElementById("setline");
const bossEl = document.getElementById("boss");
const bossName = document.getElementById("boss-name");
let shownHp = null;
const bossStage = document.getElementById("boss-stage");
const bossFill = document.getElementById("boss-bar").querySelector("i");
const bossHp = document.getElementById("boss-hp");
const celebrateEl = document.getElementById("celebrate");
const celebrateTitle = document.getElementById("celebrate-title");
const celebrateText = document.getElementById("celebrate-text");
const obsUrl = document.getElementById("obs-url");
const obsCopy = document.getElementById("obs-copy");

/* ------------------------------------------------------------------ look */

document.body.dataset.mirror = options.mirror ? "1" : "0";
document.body.dataset.video = options.video ? "1" : "0";
document.body.dataset.layout = options.layout;
document.body.dataset.hud = options.hud;
const motionOff =
  !options.motion ||
  (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ??
    false);
document.body.dataset.motion = motionOff ? "0" : "1";

panel.style.setProperty("--size", `${options.size}px`);
panel.style.setProperty("--color", options.color);
panel.style.setProperty("--weight", String(options.weight));
panel.style.setProperty("--radius", `${options.radius}px`);
if (options.font) panel.style.setProperty("--font", options.font);
if (!options.shadow) panel.style.setProperty("--shadow", "none");

const DEFAULT_LABEL = "PUSH-UPS TO DO";
labelEl.textContent =
  options.display === "goal" && options.label === DEFAULT_LABEL
    ? "PUSH-UPS"
    : options.label;
labelEl.hidden = options.label === "";
if (!spectator) panel.classList.add("ready");

/* ---------------------------------------------------------------- status */

// The camera lifecycle and the server connection both report here; slots stop
// them wiping each other, and let a message be taken back when it stops being
// true. Nothing is painted outside `?setup`: this source is on stream, and a
// banner across the scene tells the audience about a problem only you can fix.
// 'count' outranks the other two: a number that may be wrong is worse than a
// camera or a connection that has obviously stopped.
const statuses = new StatusSlots(["count", "camera", "server"]);

function setStatus(slot, message, tone = "error") {
  const winner = statuses.set(slot, message, tone);

  // The fault is recorded either way — `setup` decides who is shown it, not
  // whether a dead camera goes unnoticed. This is the log you open when the
  // tile is blank and the source is saying nothing about why.
  if (message && tone === "error") console.error(`[${slot}] ${message}`);

  const show = winner && isSetupView();
  statusEl.textContent = show ? winner.message : "";
  statusEl.hidden = !show;
  statusEl.dataset.tone = winner?.tone ?? "error";
}

/* ----------------------------------------------------------------- state */

// Identifies this page to the server, so two of them counting the same
// push-ups shows up as a warning instead of a silently doubled total.
const clientId = `tracker-${Math.random().toString(36).slice(2, 10)}`;

const counter = new RepCounter({
  ...DEFAULT_OPTIONS,
  ...parseDetectionOptions(params),
});

let serverState = null;
let pendingReps = 0;
let lastShown = null;
/** Reps this page has seen since it loaded. Proof the detector is working. */
let detectedThisSession = 0;

/**
 * Which camera to open. A `?camera=` in the URL says which one to start on; a
 * camera picked in the options panel is saved on the server and outranks it,
 * for every page including the OBS source. Any other way round and a source
 * pasted with `?camera=Camo` can never be pointed at another webcam without
 * editing the URL in OBS — which is the one place the panel exists to avoid.
 */
let activeCamera = options.camera;

const celebrations = new CelebrationGate();
let cameraDown = false;

/**
 * Whether a rep seen now should be reported. Always, unless "Only count after
 * Start set" is ticked and no set is running. Before the server has answered
 * the rep is reported anyway: the client queues it and the server decides.
 */
function canCount() {
  const session = serverState?.session;
  if (!session) return true;
  return session.requireArm === false || session.phase === "active";
}

/**
 * A set starting or resuming forgets whatever the arms were doing before it,
 * so the first rep has to be a whole one done after the button.
 */
function followServerPhase(before, state) {
  const was = before?.session?.phase ?? null;
  const now = state.session?.phase ?? null;
  if (tracker) tracker.idle = !options.demo && !canCount() && !isSetupView();
  if (was === now) return;
  if (now === "active") {
    counter.resetPhase();
    if (was === "rest" && before.session.restStartedAt) {
      director?.resume(
        Date.now() - Date.parse(before.session.restStartedAt),
        performance.now(),
      );
    }
  }
}

/**
 * Thresholds tuned in the control panel. They layer over the defaults and the
 * URL, the same way the panel's camera choice outranks `?camera=`.
 */
const urlDetection = parseDetectionOptions(params);
let appliedDetection = "{}";
function followServerDetection(state) {
  const detection = state.session?.detection ?? {};
  const key = JSON.stringify(detection);
  if (key === appliedDetection) return;
  appliedDetection = key;
  counter.configure({ ...DEFAULT_OPTIONS, ...urlDetection, ...detection });
}

const client = new CounterClient({
  clientId,
  onState: (state) => {
    const before = serverState;
    serverState = state;
    followServerPhase(before, state);
    followServerDetection(state);
    director?.setComboGap(state.session?.streakGapMs);
    render();
    const rewards = celebrations.take(state);
    if (before && state.done > before.done && rewards.length) {
      showCelebration(rewards.at(-1));
    } else if (
      before &&
      (state.done < before.done ||
        state.streamStartedAt !== before.streamStartedAt)
    ) {
      clearTimeout(celebrateTimer);
      celebrateEl.hidden = true;
    }
    followServerHype(before, state);
    // Said on the tracker, not just the status page: this is the window that is
    // open while you decide whether the number in front of you is right.
    setStatus("count", state.warning ?? "");
    followServerCamera(state);
    followServerSound(state);
  },
  onPending: (count) => {
    pendingReps = count;
    render();
  },
  onError: (message) => setStatus("server", message),
  onRefused: (message) => setStatus("server", message, "info"),
  // A number that stopped updating is worse than an obviously dimmed one.
  onConnection: (up) => panel.classList.toggle("offline", !up),
});

const format = (n) => Number(n).toLocaleString("en-US");

function render() {
  if (!serverState) return;

  const hud = hudModel(serverState, {
    display: options.display,
    tracking: lastTracking,
    cameraDown,
    spectator,
  });

  if (spectator) panel.classList.add("ready");
  countEl.textContent = hud.big;
  countEl.style.setProperty(
    "--fit",
    `${Math.min(17.2, 40 / hud.big.length)}cqw`,
  );
  const shown =
    options.display === "left"
      ? Math.max(0, serverState.rawLeft ?? serverState.left ?? 0)
      : hud.done;
  if (lastShown !== null && shown !== lastShown) {
    countEl.classList.remove("bump");
    void countEl.offsetWidth; // restart the animation
    const better =
      options.display === "left" ? shown < lastShown : shown > lastShown;
    countEl.style.setProperty("--pulse", better ? "#4ade80" : "#ff5a5a");
    countEl.classList.add("bump");
  }
  lastShown = shown;
  renderPanelStatus(serverState.rawLeft ?? serverState.left ?? 0);

  targetEl.textContent = hud.targetText ?? "";
  targetEl.hidden = !hud.targetText;
  phaseEl.textContent = hud.phaseText;
  phaseEl.dataset.phase = hud.phase;
  trackEl.textContent = hud.trackText ?? "";
  trackEl.hidden = !hud.trackText;

  if (options.bar) {
    barFill.style.width = `${(hud.fraction * 100).toFixed(1)}%`;
    const ticks = hud.ticks
      .map(
        (t) =>
          `<i style="left:${t.pct.toFixed(2)}%" data-reached="${t.reached ? 1 : 0}"></i>`,
      )
      .join("");
    if (ticksEl.innerHTML !== ticks) ticksEl.innerHTML = ticks;
    progressText.textContent = hud.progressText;
    progressCount.textContent = hud.progressCount;
    progressEl.hidden = false;
  }

  const setline = hud.setline.join('<span class="sep">·</span>');
  if (setlineEl.innerHTML !== setline) setlineEl.innerHTML = setline;
  setlineEl.hidden = !setline;

  const boss = options.boss && options.hud !== "compact" ? hud.boss : null;
  bossEl.hidden = !boss;
  const hp = boss?.hpFraction ?? null;
  if (shownHp !== null && hp !== null && hp < shownHp) bossHit();
  shownHp = hp;
  if (boss) {
    bossName.textContent = boss.name;
    bossStage.textContent = boss.stage;
    bossEl.dataset.stage = String(boss.stageIndex);
    bossFill.style.width = `${(boss.hpFraction * 100).toFixed(1)}%`;
    bossHp.textContent = boss.hpText;
  }

  // What this stream's subscribers have actually cost you, in push-ups. That is
  // the number the chat is responsible for, so it is the one worth showing them
  // — the raw subscriber total is a vanity figure by comparison.
  if (options.subs && serverState.subsEnabled) {
    const gained = serverState.subsGained ?? 0;
    const fromSubs = serverState.fromSubs ?? 0;
    sublineEl.textContent =
      gained > 0
        ? `+${format(fromSubs)} from ${format(gained)} sub${gained === 1 ? "" : "s"} this stream`
        : "No subs yet this stream";
    sublineEl.hidden = false;
  } else {
    sublineEl.hidden = true;
  }
}

// The rest timer counts on screen, and the "tracking" chip follows the camera.
setInterval(() => {
  if (serverState?.session?.phase === "rest") render();
}, 1000);

let bossHitTimer = null;
function bossHit() {
  if (motionOff || bossEl.hidden) return;
  bossEl.classList.remove("hit");
  void bossEl.offsetWidth;
  bossEl.classList.add("hit");
  clearTimeout(bossHitTimer);
  bossHitTimer = setTimeout(() => bossEl.classList.remove("hit"), 300);
}

const CELEBRATION_TITLE = {
  milestone: "MILESTONE",
  goal: "GOAL CLEAR!",
  boss: "K.O.!",
};
const CELEBRATE_MS = 2450;
let celebrateTimer = null;

function showCelebration(c) {
  celebrateTitle.textContent = CELEBRATION_TITLE[c.kind] ?? "NICE!";
  celebrateText.textContent = spectator
    ? `${format(serverState.done)} PUSH-UPS`
    : (c.label ?? "");
  clearTimeout(celebrateTimer);
  celebrateEl.hidden = false;
  celebrateTimer = setTimeout(() => {
    celebrateEl.hidden = true;
  }, CELEBRATE_MS);
}

/* --------------------------------------------------------------- drawing */

let tracker = null;

function onFrame({ ctx, canvas: c, video: v, landmarks }) {
  ctx.drawImage(v, 0, 0, c.width, c.height);
  if (options.skeleton) tracker?.drawSkeleton(landmarks);
}

/** Acknowledge a counted rep on the tile, for when you cannot see the number. */
function flashRep() {
  tile.classList.add("rep");
  setTimeout(() => tile.classList.remove("rep"), 240);
}

/* ----------------------------------------------------------------- sound */

// Doing a push-up puts your face at the floor, so the flash above is confirmation
// you are not in a position to see. Only the source that actually banks the rep
// chirps: a display-only duplicate is watching the same body, and two of them
// would answer every push-up twice.
const repSound = new RepSound({
  preset: options.count ? options.sound : null,
  volume: options.volume,
});

// OBS runs browser sources with autoplay allowed, so the chirp is live from the
// first rep there. A browser has to be touched first, and the tracker is a page
// you leave running — so the first click or key anywhere on it opens the device.
if (repSound.enabled) {
  const arm = () => repSound.arm();
  for (const event of ["pointerdown", "keydown"]) {
    window.addEventListener(event, arm, { once: true, passive: true });
  }
  repSound.arm();
}

/**
 * The numbers, inside the panel.
 *
 * They used to live on a separate page you had to go and find. But the window
 * you actually open is this one — so what you would have gone looking for is
 * here, a click away, next to the settings that change it.
 */
function renderPanelStatus(rawLeft) {
  if (optionsEl.hidden || !serverState) return;

  const owed = serverState.owed ?? 0;
  const done = serverState.done ?? 0;
  statTodo.textContent = format(Math.max(0, rawLeft));
  statDone.textContent = format(done);
  statOwed.textContent = format(owed);

  const subs = serverState.subsEnabled
    ? `+${format(serverState.fromSubs ?? 0)} from ${format(serverState.subsGained ?? 0)} subs`
    : "Subscribers off — nothing is adding push-ups";
  statSubs.textContent = subs;

  // "Is it working" is a question about this minute, not about the totals: a
  // detector that stopped ten minutes ago shows the same numbers as one that is
  // running perfectly.
  const rate = Math.round(tracker?.sampleRate ?? 0);
  const seenAgo = serverState.lastRepAt
    ? Math.round(
        (Date.now() - new Date(serverState.lastRepAt).getTime()) / 1000,
      )
    : null;

  statDetector.textContent =
    rate === 0
      ? "Not sampling — is this window behind another one?"
      : rate < 25
        ? `${rate}/s — too slow for fast reps; bring this window to the front`
        : `${rate}/s — good`;
  statDetector.dataset.tone = rate === 0 ? "bad" : rate < 25 ? "warn" : "good";

  statLastRep.textContent =
    seenAgo === null
      ? "Nothing counted yet"
      : seenAgo < 90
        ? `Last rep ${seenAgo}s ago`
        : `Last rep ${Math.round(seenAgo / 60)} min ago`;
}

/* --------------------------------------------------------------- options */

// The camera and the sound are chosen here and saved on the server, which is
// the only thing this window and the OBS source both see — they are separate
// browsers with separate storage. A `?sound=` in the URL is an explicit
// instruction and still wins, the same way `?camera=` does.
const soundFromUrl = params.has("sound");
const volumeFromUrl = params.has("volume");

function followServerSound(state) {
  if (!soundFromUrl && state.sound !== undefined && state.sound !== null) {
    repSound.setPreset(options.count ? state.sound : null);
    announcer?.setEnabled(repSound.preset === "hype");
    if (options.count) syncSoundInput(repSound.preset);
  }
  if (!volumeFromUrl && typeof state.volume === "number") {
    repSound.setVolume(state.volume);
    announcer?.setVolume(Math.min(1, state.volume * 2));
    if (optVolume) syncVolumeInput(state.volume);
  }
}

function syncSoundInput(preset) {
  const value = preset ?? "off";
  if ([...optSound.options].some((option) => option.value === value)) {
    optSound.value = value;
  }
}

function syncVolumeInput(volume) {
  optVolume.value = String(Math.round(volume * 100));
  optVolumeValue.textContent = `${Math.round(volume * 100)}%`;
}

async function savePrefs(patch, message) {
  try {
    const res = await fetch("/api/prefs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error(String(res.status));
    optSaved.textContent = message;
  } catch {
    // Saying "saved" when it was not is worse than saying nothing: the setting
    // would come back next launch and look like the panel had lied.
    optSaved.textContent = "Not saved — server did not answer";
  }
  setTimeout(() => {
    optSaved.textContent = "";
  }, 2600);
}

async function buildOptions() {
  let files = [];
  try {
    files = (await (await fetch("/api/sounds")).json()).sounds ?? [];
  } catch {
    // Only the synthesised ones, then. They need no files.
  }

  optSound.append(new Option("shuffle — a different one each rep", "shuffle"));
  for (const file of files) optSound.append(new Option(file.name, file.name));
  for (const name of SOUND_NAMES.filter((n) => n !== "shuffle")) {
    optSound.append(new Option(SOUND_LABELS[name] ?? name, name));
  }
  optSound.append(new Option("none", "off"));
  optSound.value = options.sound ?? "off";
  if (options.count) syncSoundInput(repSound.preset);

  syncVolumeInput(options.volume);

  optSound.addEventListener("change", () => {
    const chosen = optSound.value === "off" ? null : optSound.value;
    repSound.setPreset(options.count ? chosen : null);
    announcer?.setEnabled(repSound.preset === "hype");
    // A sound you cannot hear is indistinguishable from one that failed, and
    // this is the moment you are listening for it.
    repSound.play();
    savePrefs({ sound: chosen }, "Saved");
  });

  optVolume.addEventListener("input", () => {
    const volume = Number(optVolume.value) / 100;
    syncVolumeInput(volume);
    repSound.setVolume(volume);
    announcer?.setVolume(Math.min(1, volume * 2));
  });
  optVolume.addEventListener("change", () => {
    repSound.play();
    savePrefs({ volume: Number(optVolume.value) / 100 }, "Saved");
  });

  optCamera.addEventListener("change", async () => {
    const chosen = optCamera.value || null;
    optSaved.textContent = "Switching…";
    // Saved even when this window cannot open it: on the machine that streams,
    // "device in use" usually means the OBS source already has it, and the OBS
    // source is the page the choice was made for.
    const opened = await switchCamera(chosen);
    savePrefs(
      { camera: chosen },
      opened ? "Saved" : "Saved — this window could not open it",
    );
  });

  obsUrl.textContent = buildOverlayUrl(location.origin, {
    ...options,
    setup: false,
  });

  optionsNote.textContent = options.camera
    ? `Opened on ?camera=${options.camera}. Picking a camera here replaces it everywhere, OBS included.`
    : "These are saved on the server, so the OBS source picks them up too.";

  await refreshCameraList();
}

/**
 * Camera labels only exist once permission has been granted, so this is called
 * again after the camera has actually been opened.
 */
async function refreshCameraList() {
  let cameras = [];
  try {
    const { listCameras } = await import("./pose-tracker.js");
    cameras = await listCameras();
  } catch {
    /* leave the list with just the default entry */
  }

  optCamera.replaceChildren();
  optCamera.append(new Option("Default (whatever the browser picks)", ""));
  for (const device of cameras) {
    // Match by label, not deviceId: ids are rotated per browser profile, so an
    // id chosen here would mean nothing to the OBS source.
    optCamera.append(
      new Option(device.label || "(unnamed camera)", device.label),
    );
  }

  const current = cameras.find((d) => matches(d.label, activeCamera));
  optCamera.value = current ? current.label : "";
}

// This page is the browser source as well as the window you set it up in, so
// the controls appear only for something with a pointer. OBS has none, and
// never will, so nothing here can reach the stream.
let hideControls;
function showControls() {
  if (spectator) return;
  pointerSeen = true;
  document.body.dataset.pointer = "1";
  clearTimeout(hideControls);
  hideControls = setTimeout(() => {
    if (optionsEl.hidden) document.body.dataset.pointer = "0";
  }, 2600);
}

window.addEventListener("pointermove", showControls, { passive: true });
optionsOpen.addEventListener("click", () => {
  optionsEl.hidden = false;
  optionsOpen.hidden = true;
  refreshCameraList();
  render();
});

// The URL to paste into OBS, with the options you are actually using folded in
// — which is the one thing the old status page was genuinely useful for.
obsCopy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(obsUrl.textContent);
    obsCopy.textContent = "Copied";
  } catch {
    obsCopy.textContent = "Select it and copy";
  }
  setTimeout(() => {
    obsCopy.textContent = "Copy";
  }, 2200);
});
optionsClose.addEventListener("click", () => {
  optionsEl.hidden = true;
  optionsOpen.hidden = false;
  showControls();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !optionsEl.hidden) optionsClose.click();
});

/* -------------------------------------------------------------- counting */

function handlePose({ landmarks, worldLandmarks, timestamp }) {
  const { elbowAngle, plankAngle, torsoTilt } = anglesFromLandmarks(
    landmarks,
    worldLandmarks,
    counter.options.minVisibility,
    video.videoWidth && video.videoHeight
      ? video.videoWidth / video.videoHeight
      : undefined,
  );
  const result = counter.update({
    elbowAngle,
    plankAngle,
    torsoTilt,
    timestamp,
  });
  const framing = checkFraming(landmarks, {
    minVisibility: counter.options.minVisibility,
  });
  showCoaching(framing, result);
  noteTracking(result, framing);

  if (result.repCompleted) {
    detectedThisSession += 1;
    if (options.demo || !options.count || canCount()) {
      repSound.play();
      tracker?.flash();
      flashRep();
      if (options.count && !options.demo)
        client.reportReps(1, { bridged: Boolean(result.rep?.bridged) });
      if (options.count) hypeRep(result.rep ?? null);
    } else {
      ignoredOutsideSet += 1;
    }
  }

  if (isSetupView()) {
    // The numbers you need to set the thresholds, where you can see them while
    // doing the movement. Off on stream.
    //
    // `detected` is counted here rather than read back from the server on
    // purpose: when you owe nothing, the push-ups-left figure cannot go below
    // zero, so a working detector and a broken one look identical. This is the
    // readout that tells you the difference.
    //
    // The sample rate is here because it is the first thing to look at when fast
    // reps go missing: below about 25/s a half-second rep is only a handful of
    // samples wide, and no threshold will save it. The last rep's range is the
    // second thing — it says whether you are actually reaching `down` and `up`.
    const deg = (value) => (value === null ? "—" : `${Math.round(value)}°`);
    tuneEl.hidden = false;
    tuneEl.innerHTML =
      `<b>${detectedThisSession}</b> rep${detectedThisSession === 1 ? "" : "s"} detected` +
      (ignoredOutsideSet
        ? ` (<b>${ignoredOutsideSet}</b> outside a set)`
        : "") +
      ` · quality <b>${lastQuality.level}</b> · ` +
      `near misses <b>${result.nearMisses}</b> · torso <b>${deg(result.torsoTilt)}</b> · ` +
      `elbow <b>${deg(result.angle)}</b> · ` +
      `plank <b>${deg(result.plankAngle)}</b> · ` +
      `last <b>${deg(result.lastRepDepth)}→${deg(result.lastRepTop)}</b> · ` +
      `<b>${Math.round(tracker?.sampleRate ?? 0)}</b>/s · ` +
      `<b>${result.state}</b> · ` +
      `sound <b>${repSound.preset ?? "off"}/${repSound.status}` +
      `${repSound.latencyMs === null ? "" : ` ${repSound.latencyMs}ms`}</b> · ${result.feedback}`;
  }
}

/* ------------------------------------------------------------- telemetry */

let ignoredOutsideSet = 0;

/** Frames a second the counter gets while a set runs, even when idling now. */
const fullRate = () =>
  (tracker?.sampleRate ?? 0) * (tracker?.idle ? tracker.idleEvery : 1);
let lastTracking = null;
let lastQuality = { level: "none", text: "" };
let lastResult = null;
let lastFraming = null;

function noteTracking(result, framing) {
  lastResult = result;
  lastFraming = framing;
  lastQuality = trackingQuality({
    framing,
    tracking: result.tracking,
    sampleRate: fullRate(),
  });
  if (result.tracking !== lastTracking) {
    lastTracking = result.tracking;
    render();
  }
}

// Once a second the counting page tells the control panel what it can see.
// Only a page that counts does this; display-only sources have nothing to say.
if (options.count && !options.demo) {
  setInterval(() => {
    const r = lastResult;
    client.telemetry({
      quality: cameraDown ? "none" : lastQuality.level,
      qualityText: cameraDown
        ? "Camera is off or unavailable"
        : lastQuality.text,
      tracking: r?.tracking ?? null,
      sampleRate: fullRate(),
      angle: r?.angle ?? null,
      torsoTilt: r?.torsoTilt ?? null,
      plankAngle: r?.plankAngle ?? null,
      nearMisses: r?.nearMisses ?? 0,
      lastNearMiss: counter.lastNearMiss?.depth ?? null,
      lastDepth: r?.lastRepDepth ?? null,
      lastTop: r?.lastRepTop ?? null,
      camera: cameraDown ? "error" : tracker?.running ? "ok" : null,
      inferMs: tracker?.inferMs ?? null,
      framing: lastFraming?.code ?? null,
    });
  }, 1000);
}

/* ------------------------------------------------------------------ hype */

const comboEl = document.getElementById("combo");
const gradeEl = document.getElementById("grade");
const GRADE_TEXT = {
  perfect: "PERFECT",
  great: "GREAT",
  good: "GOOD",
  sloppy: "SLOPPY",
};
const reducedMotion =
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const STAGE_WAIT_MS = 4000;

let director = null;
let announcer = null;
let stage = null;
let gradeTimer = null;
let hypeTimer = null;
let shownCombo = -1;

const currentHype = () => hypeState(serverState, pendingReps);

function emit(events) {
  events = events?.filter(
    (event) => event.type !== "idle" && event.type !== "combo-break",
  );
  if (events?.length) {
    try {
      stage?.handle(events);
    } catch (err) {
      console.error(err);
    }
    try {
      announcer?.handle(events);
    } catch (err) {
      console.error(err);
    }
    const graded = events.find((e) => e.type === "rep" && e.grade);
    if (graded) showGrade(graded.grade);
  }
  if (tracker) tracker.heat = director.heat;
  showCombo();
}

function showCombo() {
  if (!comboEl) return;
  const combo = serverState?.session?.streak ?? director.combo;
  if (combo === shownCombo) return;
  shownCombo = combo;
  comboEl.hidden = combo < 3;
  const number = comboEl.querySelector("b");
  if (number) number.textContent = `${combo}×`;
  comboEl.dataset.tier = String(
    [0, 5, 10, 20, 35, 50].filter((at) => combo >= at).length - 1,
  );
}

function showGrade(grade) {
  if (!gradeEl || !GRADE_TEXT[grade]) return;
  gradeEl.textContent = GRADE_TEXT[grade];
  gradeEl.dataset.grade = grade;
  gradeEl.hidden = false;
  gradeEl.classList.remove("pop");
  void gradeEl.offsetWidth;
  gradeEl.classList.add("pop");
  clearTimeout(gradeTimer);
  gradeTimer = setTimeout(() => {
    gradeEl.hidden = true;
  }, 1100);
}

function hypeRep(rep) {
  if (!director) return;
  try {
    const state = currentHype();
    stage?.setCount(state);
    emit(director.rep({ at: performance.now(), rep, ...state }));
  } catch (err) {
    console.error(err);
  }
}

/**
 * The counting page hears its own reps the moment they land. A display-only
 * source sees them only as the server's done figure rising, so it replays that
 * rise as ungraded reps, a handful at most so a reconnect is not a fireworks
 * show for push-ups done minutes ago.
 */
function followServerHype(before, state) {
  if (!director) return;
  try {
    const now = currentHype();
    if (pendingReps === 0) stage?.setCount(now);
    if (!options.count) {
      for (let i = repsToReplay(before, state); i > 0; i -= 1) {
        emit(director.rep({ at: performance.now(), rep: null, ...now }));
      }
    }
    emit(observeServer(director, state, pendingReps));
  } catch (err) {
    console.error(err);
  }
}

async function loadStage() {
  try {
    const { createHypeStage } = await import("./hype-stage.js");
    stage = await createHypeStage(document.body, { reducedMotion });
    stage?.setCount(currentHype());
    return stage;
  } catch (err) {
    console.error(err);
    return null;
  }
}

async function startHype() {
  try {
    const { HypeDirector } = await import("./hype-director.js");
    director = new HypeDirector();
  } catch (err) {
    console.error(err);
    return;
  }

  if (options.count && options.voice) {
    try {
      const { HypeAnnouncer } = await import("./hype-announcer.js");
      announcer = new HypeAnnouncer({
        volume: Math.min(1, repSound.volume * 2),
      });
      announcer.setEnabled(repSound.preset === "hype");
    } catch (err) {
      console.error(err);
    }
  }

  const opening = director.start(currentHype());
  emit(opening);
  hypeTimer = setInterval(() => emit(director.tick(performance.now())), 1000);
  if (options.demo) runDemo();

  if (options.fx && !motionOff) {
    const ready = await within(loadStage(), STAGE_WAIT_MS);
    ready?.handle(opening);
  }
}

/** Fake reps for `?demo=1`. Nothing reaches the server. */
function runDemo() {
  const grades = ["perfect", "great", "great", "good", "good", "sloppy"];
  let fakeDone = 0;
  const step = () => {
    fakeDone += 1;
    const grade = grades[Math.floor(Math.random() * grades.length)];
    const score = { perfect: 95, great: 82, good: 64, sloppy: 40 }[grade];
    const owed = serverState?.owed || 60;
    const left = owed - fakeDone;
    if (serverState) {
      serverState = {
        ...serverState,
        rawLeft: left,
        left: Math.max(0, left),
        done: fakeDone,
        owed,
      };
      render();
    }
    repSound.play();
    tracker?.flash();
    flashRep();
    emit(
      director.rep({
        at: performance.now(),
        rep: { depth: 80, top: 165, durationMs: 900, score, grade },
        left,
        done: fakeDone,
        owed,
      }),
    );
    const pause =
      Math.random() < 0.08
        ? 4000 + Math.random() * 3000
        : 450 + Math.random() * 900;
    setTimeout(step, pause);
  };
  setTimeout(step, 1500);
}

/* -------------------------------------------------------------- coaching */

// What the detector can see is not what it can count, and from the floor the
// two look identical: the skeleton draws, the number does not move. This says
// which it is, in one instruction you can act on without getting up.
//
// It is deliberately slow to appear and quick to leave. A message that flickers
// on every other frame while you settle into position is worse than silence,
// and once the framing is right the screen should go back to being the count.
const COACH_HOLD_MS = 700;
let coachCode = null;
let coachSince = 0;
let coachShown = null;

function showCoaching(framing, result) {
  if (!options.coach) return;
  // Advice is for someone mid-set. Between sets the scene is just the camera.
  if (!isSetupView() && serverState?.session && !canCount()) {
    if (coachShown) {
      coachShown = null;
      coachCode = null;
      coachEl.hidden = true;
    }
    return;
  }

  // Mid-rep form notes come from the counter, which knows what the movement is
  // doing; framing comes from the landmarks. Framing wins when both have
  // something to say — there is no point correcting a plank the camera cannot
  // measure in the first place.
  // Nothing else on screen explains a silent tracker, and a browser will hold
  // the sound back for ever until the page has been clicked once.
  const muted = repSound.needsGesture
    ? "Click the window once to turn the sound on."
    : null;
  const message = framing.ok ? (muted ?? formNote(result)) : framing.message;
  const code = framing.ok ? (message ? `form:${message}` : null) : framing.code;

  const now = performance.now();
  if (code !== coachCode) {
    coachCode = code;
    coachSince = now;
  }

  // Nothing to say, or not for long enough yet to be worth saying.
  const settled = now - coachSince >= COACH_HOLD_MS;
  const next =
    code && settled ? message : coachShown && code ? coachShown : null;

  if (next === coachShown) return;
  coachShown = next;
  coachEl.textContent = next ?? "";
  coachEl.hidden = !next;
  coachEl.dataset.severity = framing.code === FRAMING.NO_POSE ? "wait" : "fix";
}

/**
 * The counter's own note, but only the ones that are a problem. "Down — now
 * push" is a running commentary on a rep that is going fine, and does not
 * belong on screen.
 */
function formNote(result) {
  if (result.feedback === "Straighten up — hips are sagging or piked.")
    return result.feedback;
  if (result.feedback === "Too fast to count — control the rep.")
    return result.feedback;
  return null;
}

async function startCamera() {
  const { PoseTracker } = await import("./pose-tracker.js");
  tracker = new PoseTracker({
    video,
    canvas,
    camera: activeCamera,
    onPose: handlePose,
    onFrame,
    onStatus: (message) =>
      setStatus("camera", message === "Tracking" ? "" : message, "info"),
  });
  tracker.idle = !options.demo && !canCount() && !isSetupView();
  await tracker.start();
  setStatus("camera", "");
}

/**
 * Swap to a different webcam without a reload. The old stream has to be
 * released first or the new one may come back "device in use" against
 * ourselves.
 */
let switching = null;
function switchCamera(name) {
  // Switches queue rather than drop. Dropping one leaves the page on a webcam
  // nobody asked for while the server holds the name that was picked, and the
  // two only disagree until someone reloads — the hardest kind of wrong.
  switching = (switching ?? Promise.resolve()).then(() => openCamera(name));
  return switching;
}

/** @returns {Promise<boolean>} whether the camera actually opened. */
async function openCamera(name) {
  activeCamera = name;
  counter.resetPhase();
  try {
    if (tracker) await tracker.setCamera(name);
    else await startCamera();
    setStatus("camera", "");
    setCameraDown(false);
    return true;
  } catch (err) {
    console.error(err);
    setStatus("camera", await describeCameraFailure(err));
    setCameraDown(true);
    scheduleCameraRetry(err, name);
    return false;
  }
}

let retryTimer = null;
let retryAttempt = 0;
function scheduleCameraRetry(err, name) {
  if (
    !options.count ||
    !name ||
    options.demo ||
    retryAttempt >= 3 ||
    !["NotReadableError", "AbortError", "NotFoundError"].includes(err?.name)
  )
    return;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    if (cameraDown && activeCamera === name) switchCamera(name);
  }, [1500, 4000, 8000][retryAttempt++]);
}

function setCameraDown(down) {
  if (!down) {
    clearTimeout(retryTimer);
    retryAttempt = 0;
  }
  if (cameraDown === down) return;
  cameraDown = down;
  render();
}

/**
 * Every page takes the panel's choice, the OBS source included — it has no
 * controls of its own. Until someone has picked one, a `?camera=` in this
 * page's URL stands, so a source keeps opening the webcam it was pasted with.
 */
function followServerCamera(state) {
  if (spectator || !state.cameraChosen) return;
  const name = state.camera ?? null;
  if (name === activeCamera) return;
  switchCamera(name);
}

/**
 * A blank tile is the worst thing that can happen mid-stream, so say which
 * camera it wanted and which ones it can see. "Device in use" on a machine with
 * four video inputs is not a diagnosis on its own.
 */
async function describeCameraFailure(err) {
  if (err?.name !== "NotReadableError" && err?.name !== "NotFoundError") {
    return `Camera could not start: ${err?.message ?? err}`;
  }

  let names = "";
  try {
    const { listCameras } = await import("./pose-tracker.js");
    names = (await listCameras())
      .map((d) => d.label)
      .filter(Boolean)
      .join(", ");
  } catch {
    /* nothing to add */
  }

  // Name the camera actually being opened, which after a switch is not the one
  // in the URL — reporting "the default camera" while trying to open a named
  // one sends you looking in the wrong place.
  const wanted = activeCamera
    ? `The "${activeCamera}" camera`
    : "The default camera";
  const problem =
    err.name === "NotFoundError"
      ? "was not found"
      : "is already in use — remove any Video Capture Device for it from your OBS scenes";

  return (
    `${wanted} ${problem}.` +
    (names
      ? ` Cameras on this machine: ${names}. Pick one with ?camera=NAME.`
      : "")
  );
}

function matches(label, wanted) {
  if (!label || !wanted) return false;
  return label.toLowerCase().includes(wanted.trim().toLowerCase());
}

// OBS reloads a browser source when the scene comes back; release the camera on
// the way out so the next load isn't fighting a stream that never stopped.
window.addEventListener("pagehide", () => {
  clearTimeout(retryTimer);
  tracker?.stop();
  client.stop();
  repSound.stop();
  clearInterval(hypeTimer);
  announcer?.dispose();
  stage?.dispose();
});

async function boot() {
  // Paint immediately rather than showing a dash until the first event, and
  // learn the saved camera before opening one — starting on the default and
  // swapping a moment later would drop and re-acquire the device for nothing.
  try {
    const state = await (await fetch("/api/state")).json();
    serverState = state;
    celebrations.take(state);
    render();
    if (state.cameraChosen) activeCamera = state.camera ?? null;
    else if (!options.camera && state.camera) activeCamera = state.camera;
    followServerSound(state);
  } catch {
    /* the SSE connection below will fill this in */
  }

  if (!spectator || options.fx || options.demo)
    startHype().catch((err) => console.error(err));

  // The tile is the point of this layout, so open the camera whenever it is
  // shown — even with counting off, a display-only duplicate still wants the
  // picture. Only `video=0` with counting off skips it entirely.
  if (options.video || options.count) {
    try {
      await startCamera();
      setCameraDown(false);
    } catch (err) {
      console.error(err);
      setStatus("camera", await describeCameraFailure(err));
      if (options.count) {
        setCameraDown(true);
        scheduleCameraRetry(err, activeCamera);
      }
    }
    // Camera labels only exist once permission has been granted, so the list
    // in the options panel is filled in after the first attempt, failed or not.
    await refreshCameraList().catch((err) => console.error(err));
  }

  if (!spectator) await buildOptions().catch((err) => console.error(err));

  if (!options.demo) {
    client.connect();
    if (options.count) client.resume();
  }
  watchObsScene();
}

/**
 * Inside OBS, a counting browser source knows when it leaves the program
 * output. Leaving pauses a set in progress; the next rep resumes it unless
 * "Only count after Start set" is on. The display-only copy (`count=0`) never
 * pauses anything: studio mode's preview and scene switches used to rest the
 * set from that copy and the camera then counted nothing. In a plain browser there is no such signal
 * and this does nothing: the Rest button is the pause.
 */
function watchObsScene() {
  if (!options.scene || !options.count || options.demo || !globalThis.obsstudio)
    return;
  window.addEventListener("obsSourceActiveChanged", (event) => {
    if (event?.detail?.active !== false) return;
    if (serverState?.session?.phase !== "active") return;
    client.control("scene-away").catch((err) => console.error(err));
  });
}

boot();
