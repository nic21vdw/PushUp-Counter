import { CoachFX } from "./coach-fx.js";
import { lines } from "./coach-events.js";

const effects = {
  go: "go",
  five: "chain",
  ten: "chain",
  streak: "chain",
  mark: "mark",
  win: "win",
  rest: "rest",
  test: "chain",
};
const wins = new Set(["win", "rest"]);
const ranks = { win: 5, rest: 5, mark: 4, ten: 3, streak: 3, five: 3 };

export class CoachAudio {
  constructor(sound, update) {
    this.sound = sound;
    this.update = update;
    this.buffers = new Map();
    this.voice = true;
    this.read = false;
    this.muted = false;
    this.enabled = false;
    this.level = 0.8;
    this.last = "test";
    this.spoken = -Infinity;
    this.lastChat = -Infinity;
    this.lastCue = new Map();
    this.epoch = 0;
    this.pack = "Local voice";
    this.local = () =>
      globalThis.speechSynthesis
        ?.getVoices()
        .find((v) => v.localService && v.lang.startsWith("en"));
    this.local();
  }
  get available() {
    return this.sound.preset === "hype";
  }
  get audible() {
    return (
      this.enabled &&
      this.available &&
      !this.muted &&
      this.level > 0 &&
      this.sound.volume > 0 &&
      this.sound.status === "running"
    );
  }
  get volume() {
    return Math.min(1, Math.sqrt(this.sound.volume) * this.level);
  }
  get voiceLabel() {
    if (!this.available) return "Use Hype for voice";
    if (!this.voice) return "Voice off";
    if (this.offline) return "Captions only";
    if (this.current)
      return this.buffers.get(this.current.key)?.kind === "owner"
        ? "ElevenLabs"
        : "Local voice";
    return this.pack;
  }
  prepare() {
    if (!this.available || !this.sound.arm()) return;
    if (!this.fx) {
      const ctx = this.sound.ctx;
      this.fx = new CoachFX(ctx);
      this.channel = ctx.createGain();
      this.channel.connect(ctx.destination);
      ctx.addEventListener("statechange", () => this.update());
      this.ready = this.load(ctx);
    }
    this.sync();
  }
  async load(ctx) {
    try {
      const response = await fetch("/coach-voice/index.json", {
        signal: AbortSignal.timeout(3500),
      });
      if (!response.ok) return;
      const pack = await response.json();
      await Promise.all(
        Object.keys(lines).map(async (name) => {
          if (!["owner", "local"].includes(pack[name])) return;
          try {
            const r = await fetch("/coach-voice/" + name + ".mp3", {
              signal: AbortSignal.timeout(6000),
            });
            if (!r.ok) return;
            const clip = await ctx.decodeAudioData(await r.arrayBuffer());
            if (clip.duration < 0.08 || clip.duration > 5) return;
            this.buffers.set(name, { clip, kind: pack[name] });
          } catch {}
        }),
      );
      const own = [...this.buffers.values()].filter(
        (x) => x.kind === "owner",
      ).length;
      if (own)
        this.pack =
          own === Object.keys(lines).length
            ? "ElevenLabs"
            : "ElevenLabs + local";
      this.update();
    } catch {}
  }
  sync() {
    if (!this.available || this.muted || !this.volume) this.stop();
    if (!this.voice || (!this.read && this.current?.chat)) this.silence();
    if (this.fx) {
      const level = this.muted ? 0 : this.volume;
      this.fx.setVolume(level);
      this.channel.gain.setTargetAtTime(
        level,
        this.sound.ctx.currentTime,
        0.008,
      );
    }
    this.update();
  }
  unlock() {
    this.enabled = true;
    this.prepare();
    this.update();
  }
  stop() {
    this.fx?.stop();
    this.silence();
  }
  silence() {
    this.epoch++;
    clearTimeout(this.watchdog);
    clearTimeout(this.delay);
    this.pending = null;
    const current = this.current;
    this.current = null;
    if (current?.player) current.player.stop();
    if (current?.utterance) globalThis.speechSynthesis?.cancel();
  }
  impact() {
    if (this.muted || !this.enabled || !this.level || !this.sound.volume)
      return;
    if (!this.available) {
      if (this.sound.status === "running") this.sound.play();
      return;
    }
    if (this.audible) this.fx?.play("hit", !!this.current);
  }
  count(n) {
    if (!this.audible) return;
    this.silence();
    this.fx.play("tick", true);
    if (this.voice) this.speak(["go", "one", "two", "three"][n], false);
  }
  cue(key, { manual = false, chat = false } = {}) {
    if (!this.audible || !lines[key]) return;
    const now = performance.now();
    if (
      chat &&
      (!this.read ||
        !this.voice ||
        now - this.lastChat < 24000 ||
        this.current ||
        this.pending ||
        now - this.spoken < 3800)
    )
      return;
    if (
      !manual &&
      wins.has(key) &&
      now - (this.lastCue.get(key) ?? -Infinity) < 6500
    )
      return;
    if (manual || wins.has(key)) this.silence();
    if (effects[key] && !chat) this.fx.play(effects[key], !!this.current);
    if (!this.voice) return;
    if (!manual && !wins.has(key)) {
      if (this.current || this.pending) {
        if ((ranks[key] ?? 0) >= (ranks[this.pending] ?? 2)) this.pending = key;
        return;
      }
      if (
        now - this.spoken < (key === "five" ? 2400 : chat ? 3800 : 5500) ||
        now - (this.lastCue.get(key) ?? -Infinity) < (chat ? 45000 : 12500)
      )
        return;
    }
    if (chat) this.lastChat = now;
    this.speak(key, chat);
  }
  speak(key, chat) {
    if (!this.audible || !this.voice || !lines[key]) return;
    const epoch = ++this.epoch;
    const current = { chat, key };
    this.current = current;
    if (!chat && !["one", "two", "three"].includes(key)) this.last = key;
    this.spoken = performance.now();
    this.lastCue.set(key, this.spoken);
    const finish = () => {
      if (epoch !== this.epoch || this.current !== current) return;
      this.current = null;
      clearTimeout(this.watchdog);
      this.update();
      if (this.pending) {
        this.delay = setTimeout(() => {
          if (this.epoch !== epoch || !this.pending) return;
          const key = this.pending;
          this.pending = null;
          this.speak(key, false);
        }, 450);
      }
    };
    const clip = this.buffers.get(key);
    try {
      if (clip) {
        const ctx = this.sound.ctx;
        const player = ctx.createBufferSource();
        current.player = player;
        player.buffer = clip.clip;
        player.connect(this.channel);
        player.onended = () => {
          player.disconnect();
          finish();
        };
        player.start(ctx.currentTime + (effects[key] ? 0.095 : 0.01));
        this.offline = false;
      } else {
        const voice = this.local();
        if (!voice) throw Error();
        const speech = globalThis.speechSynthesis;
        const u = new SpeechSynthesisUtterance(lines[key]);
        current.utterance = u;
        u.voice = voice;
        u.volume = this.volume;
        u.rate = 1.08;
        u.pitch = 1.02;
        u.onend = finish;
        u.onerror = () => {
          if (this.current === current) {
            this.offline = true;
            finish();
          }
        };
        this.offline = false;
        speech.speak(u);
        this.watchdog = setTimeout(() => {
          if (this.current === current) {
            speech.cancel();
            finish();
          }
        }, 5000);
      }
      this.update();
    } catch {
      this.offline = true;
      finish();
    }
  }
}
