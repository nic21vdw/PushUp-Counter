import { lines, SetCues, CheerFilter, watchCheers } from "./coach-events.js";
import { CoachAudio } from "./coach-audio.js";
import { PracticeSet } from "./coach-demo.js";

const el = (id) => document.getElementById(id);
const hints = {
  five: "5 straight!",
  ten: "10 straight!",
  win: "Goal clear!",
  mark: "Milestone!",
  streak: "Streak!",
  rest: "Rest",
  go: "Go!",
};
const storageKey = "pushup.coach.v1";

export function startCoach({
  sound,
  demo,
  voice,
  reduced,
  control,
  onState,
  onRep,
}) {
  const ui = el("booth"),
    crowd = el("crowd"),
    button = el("countdown"),
    pause = el("break"),
    display = el("count-in");
  const audio = new CoachAudio(sound, update);
  const cues = new SetCues();
  const demoFilter = new CheerFilter();
  let state,
    practice,
    disconnect,
    highlight,
    hideCheer,
    subscribed = false,
    down = false;
  let running = false,
    counting = false,
    waiting = false,
    closed = false,
    prompt = "",
    deadline = 0,
    timer,
    lastImpact = -Infinity;
  let release,
    owns = false;
  const lock = demo ? "pushup-preview-audio" : "pushup-tracker-audio";
  if (!demo) {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved) {
        audio.voice = saved.voice !== false;
        audio.muted = saved.muted === true;
        if (
          typeof saved.level === "number" &&
          saved.level >= 0 &&
          saved.level <= 1
        )
          audio.level = saved.level;
      }
    } catch {}
  }
  if (!voice) audio.voice = false;
  document.body.dataset.booth = "1";
  document.body.dataset.demo = demo ? "1" : "0";
  ui.hidden = false;
  crowd.hidden = false;
  function save() {
    if (!demo)
      try {
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            level: audio.level,
            muted: audio.muted,
            voice: audio.voice,
          }),
        );
      } catch {}
    audio.sync();
  }
  async function unlock() {
    if (owns) {
      audio.unlock();
      return true;
    }
    if (!navigator.locks) {
      owns = true;
      audio.unlock();
      return true;
    }
    if (waiting) return false;
    waiting = true;
    sound.arm();
    return new Promise((resolve) => {
      navigator.locks
        .request(lock, { ifAvailable: true }, async (handle) => {
          waiting = false;
          if (!handle || closed) {
            if (!closed) message("Sound is active in another window.", 3500);
            resolve(false);
            return;
          }
          owns = true;
          audio.unlock();
          resolve(true);
          await new Promise((r) => (release = r));
        })
        .catch(() => {
          waiting = false;
          resolve(false);
        });
    });
  }
  function gesture(e) {
    if (!demo && !owns && !waiting && !audio.muted && !ui.contains(e.target))
      unlock();
    if (owns && sound.needsGesture) sound.arm();
  }
  window.addEventListener("pointerdown", gesture, { passive: true });
  window.addEventListener("keydown", gesture);
  function message(text, duration = 2800) {
    clearTimeout(highlight);
    prompt = text;
    update();
    highlight = setTimeout(() => {
      prompt = "";
      update();
    }, duration);
  }
  function update() {
    if (closed) return;
    const s = state?.session;
    const rest = s?.phase === "rest",
      active = s?.phase === "active";
    const done = demo && state?.left === 0;
    ui.dataset.playing = audio.current ? "1" : "0";
    ui.dataset.muted = audio.muted ? "1" : "0";
    const key = audio.current?.key;
    const idle = down
      ? "Reconnecting. Your count is saved."
      : done
        ? "Goal clear! Nice work."
        : rest
          ? demo || s?.requireArm
            ? "Resting. Take your time."
            : "Resting. Next rep resumes."
          : demo
            ? "Try a set without the camera."
            : !audio.available
              ? "Choose Hype in Sound options."
              : active && running
                ? "Find your rhythm."
                : "Ready when you are.";
    const text = key ? lines[key] : prompt || idle;
    if (el("cue").textContent !== text) el("cue").textContent = text;
    el("voice-mode").textContent = audio.muted
      ? "Muted"
      : !sound.volume || !audio.level
        ? "Volume at zero"
        : audio.voiceLabel;
    button.textContent = counting
      ? "Cancel"
      : done
        ? "Play again"
        : rest
          ? "Resume"
          : demo
            ? "Play set"
            : active
              ? "Count in"
              : "Start set";
    button.hidden = demo && active && !counting && !done;
    button.disabled = !counting && (down || !s);
    pause.hidden = !active || done || counting;
    el("repeat").disabled = !audio.available || audio.muted || counting;
    el("talk").disabled = !audio.available;
    el("read").disabled = !audio.available || !audio.voice;
    el("level").value = String(Math.round(audio.level * 100));
    el("percent").textContent = el("level").value + "%";
    for (const [id, flag, yes, no] of [
      ["talk", audio.voice, "Voice on", "Voice off"],
      ["read", audio.read && audio.voice, "Read chat on", "Read chat off"],
      ["quiet", audio.muted, "Unmute", "Mute"],
    ]) {
      const b = el(id);
      b.setAttribute("aria-pressed", String(flag));
      b.textContent = flag ? yes : no;
    }
  }
  function waitingForChat() {
    crowd.dataset.quiet = "1";
    el("crowd-label").textContent = "Chat cheers";
    el("crowd-source").textContent = demo
      ? "Preview"
      : subscribed
        ? "Listening"
        : "Reconnecting";
    el("crowd-text").textContent = "";
  }
  function cheer(m) {
    if (!m || closed) return;
    clearTimeout(hideCheer);
    crowd.dataset.quiet = "0";
    el("crowd-label").textContent = demo ? "Sample chat" : "Chat cheers";
    el("crowd-source").textContent = m.source;
    el("crowd-text").textContent = m.text;
    if (
      state?.session?.phase === "active" &&
      !counting &&
      !down &&
      performance.now() - lastImpact < 14000
    )
      audio.cue(m.cue, { chat: true });
    if (!demo) hideCheer = setTimeout(waitingForChat, 14000);
  }
  function observe(next, rewards) {
    const previous = state;
    state = next;
    const key = cues.take(next, rewards);
    if (
      counting &&
      previous &&
      (previous.done !== next.done ||
        previous.streamStartedAt !== next.streamStartedAt ||
        next.session?.phase !== previous.session?.phase)
    )
      cancel();
    if (
      previous?.streamStartedAt !== next.streamStartedAt ||
      next.session?.phase === "ready"
    ) {
      running = false;
      if (previous?.session?.phase === "active") audio.stop();
    }
    if (next.session?.phase === "rest" && previous?.session?.phase !== "rest") {
      audio.stop();
      running = false;
    }
    if (key && !down) {
      if (key !== "rest") running = true;
      if (
        (key !== "start" && key !== "return") ||
        performance.now() > deadline
      ) {
        const caption = hints[key] ?? lines[key];
        message(caption, 2350);
        audio.cue(key);
      }
    }
    update();
  }
  function cancel() {
    clearTimeout(timer);
    counting = false;
    display.hidden = true;
    audio.stop();
    update();
  }
  async function act(action) {
    try {
      if (demo) practice.action(action);
      else await control(action);
    } catch {
      message("Set control unavailable. Try again.", 4200);
    }
  }
  async function start() {
    if (counting) {
      cancel();
      return;
    }
    if (!state || down) return;
    if (!(await unlock()) || closed || counting) return;
    if (demo && state.left === 0) practice.reset();
    clearTimeout(timer);
    const phase = state.session.phase;
    let n = 3;
    counting = true;
    update();
    const tick = () => {
      if (!counting || closed) return;
      display.hidden = false;
      display.textContent = n === 0 ? "GO" : String(n);
      if (n > 0) {
        audio.count(n--);
        timer = setTimeout(tick, 1000);
      } else {
        counting = false;
        running = true;
        deadline = performance.now() + 2400;
        audio.cue("go", { manual: true });
        if (phase !== "active") act(phase === "rest" ? "resume" : "start");
        update();
        timer = setTimeout(() => {
          display.hidden = true;
        }, 650);
      }
    };
    tick();
  }
  button.onclick = start;
  pause.onclick = () => act("rest");
  el("repeat").onclick = async () => {
    if (await unlock()) {
      if (audio.current) return;
      audio.cue(audio.last, { manual: true });
      message(lines[audio.last]);
    }
  };
  el("quiet").onclick = () => {
    audio.muted = !audio.muted;
    if (audio.muted && sound.preset !== "hype" && owns)
      globalThis.speechSynthesis?.cancel();
    save();
    if (!audio.muted) unlock();
  };
  el("talk").onclick = () => {
    audio.voice = !audio.voice;
    save();
    if (audio.voice) unlock();
  };
  el("read").onclick = () => {
    audio.read = !audio.read;
    save();
    if (audio.read) {
      unlock();
      message("Approved cheers only. Once per 24s.", 3000);
    }
  };
  el("level").oninput = () => {
    audio.level = Number(el("level").value) / 100;
    save();
    unlock();
  };
  function init() {
    try {
      audio.prepare();
    } catch {
      audio.offline = true;
    }
    update();
    if (demo) {
      el("practice").hidden = false;
      practice = new PracticeSet({
        onState,
        onRep,
        reduced,
        onCheer: (message, source) => {
          const m = {
            event: {
              source,
              type: source === "YouTube" ? "Message" : "ChatMessage",
            },
            data: { message },
          };
          cheer(demoFilter.take(m));
        },
      });
    } else {
      waitingForChat();
      disconnect = watchCheers(cheer, (up) => {
        subscribed = up;
        if (crowd.dataset.quiet === "1") waitingForChat();
      });
    }
  }
  return {
    init,
    observe,
    soundChanged() {
      try {
        audio.prepare();
        audio.sync();
      } catch {
        audio.offline = true;
        update();
      }
    },
    impact() {
      lastImpact = performance.now();
      if (counting) cancel();
      try {
        audio.impact();
      } catch {
        message("Audio unavailable. Reps still count.");
      }
    },
    test() {
      if (!audio.muted && owns) audio.impact();
    },
    connection(up) {
      if (!up) {
        cues.reset();
        cancel();
      }
      down = !up;
      update();
    },
    dispose() {
      closed = true;
      cancel();
      clearTimeout(highlight);
      clearTimeout(hideCheer);
      disconnect?.();
      practice?.stop();
      release?.();
      window.removeEventListener("pointerdown", gesture);
      window.removeEventListener("keydown", gesture);
    },
  };
}
