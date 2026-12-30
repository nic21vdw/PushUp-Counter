const tau = Math.PI * 2;
const sweep = (t, hz, end, k) =>
  Math.sin(tau * (end * t + ((hz - end) * (1 - Math.exp(-k * t))) / k));
const env = (t, decay) =>
  t <= 0 ? 0 : Math.min(1, t * 1200) * Math.exp(-decay * t);
const note = (t, hz, decay) => env(t, decay) * Math.sin(tau * hz * t);
const lengths = {
  tick: 0.18,
  go: 0.42,
  hit: 0.24,
  chain: 0.41,
  mark: 0.66,
  win: 0.93,
  rest: 0.44,
};

export function renderFX(key, variation = 0, rate = 44100) {
  const frames = Math.ceil(lengths[key] * rate);
  const pcm = new Float32Array(frames);
  const ratio = [1, 1.14, 1.055, 1.255][variation % 4];
  let seed = 981 + variation,
    last = 0,
    low = 0;
  for (let i = 0; i < frames; i++) {
    const t = i / rate;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    low += 0.23 * (noise - low);
    const snap = (low - last) * 3;
    last = low;
    let sample = 0;
    if (key === "tick") {
      sample =
        0.47 * note(t, 720, 29) +
        0.25 * note(t, 1440, 31) +
        0.26 * snap * env(t, 130);
    } else if (key === "rest") {
      sample = 0.34 * note(t, 392, 11) + 0.31 * note(t - 0.103, 294, 14);
    } else {
      const hit = key === "hit";
      const pitch = hit ? ratio : 1;
      const bass =
        sweep(t, hit ? 236 : 175, hit ? 65 : 53, 49) * env(t, hit ? 25 : 15);
      const punch = sweep(t, 620 * pitch, 124 * pitch, 86) * env(t, 50);
      const rim =
        note(t - 0.015, 510 * pitch, 43) +
        0.62 * note(t - 0.018, 1276 * pitch, 37);
      const grit = 0.58 * snap * env(t, 106) + 0.32 * low * env(t - 0.017, 36);
      sample = 0.78 * bass + 0.38 * punch + 0.18 * rim + grit;
      if (hit)
        sample +=
          0.15 *
          sweep(t - 0.037, 356 * pitch, 790 * pitch, 31) *
          env(t - 0.037, 26);
      else {
        const freqs = {
          chain: [440, 660],
          mark: [392, 587.33, 784],
          win: [392, 493.88, 587.33, 784, 1174.66],
          go: [523.25, 1046.5],
        }[key];
        for (let j = 0; j < freqs.length; j++) {
          const u = t - 0.025 - j * (key === "win" ? 0.103 : 0.084);
          const hz = freqs[j];
          sample +=
            0.38 * note(u, hz, 11) +
            0.096 * note(u, hz * 2.005, 14) +
            0.052 * note(u, hz * 3, 19);
        }
        sample += 0.16 * low * env(t - 0.028, 8);
      }
    }
    pcm[i] =
      0.76 *
      Math.tanh(1.4 * sample) *
      Math.min(1, (frames - i) / (0.023 * rate));
  }
  return pcm;
}

export class CoachFX {
  constructor(ctx) {
    this.ctx = ctx;
    this.buffers = new Map();
    this.playing = new Set();
    this.index = 0;
    this.bus = ctx.createGain();
    this.bus.connect(ctx.destination);
  }
  setVolume(level) {
    this.bus.gain.setTargetAtTime(level, this.ctx.currentTime, 0.009);
  }
  play(key, duck = false) {
    const variation = key === "hit" ? this.index++ % 4 : 0;
    const id = key + variation;
    if (!this.buffers.has(id)) {
      const pcm = renderFX(key, variation);
      const buffer = this.ctx.createBuffer(1, pcm.length, 44100);
      buffer.copyToChannel(pcm, 0);
      this.buffers.set(id, buffer);
    }
    const player = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    gain.gain.value = (duck ? 0.34 : 0.86) * (key === "hit" ? 0.85 : 1);
    player.buffer = this.buffers.get(id);
    player.connect(gain).connect(this.bus);
    player.onended = () => {
      this.playing.delete(player);
      player.disconnect();
      gain.disconnect();
    };
    this.playing.add(player);
    player.start();
  }
  stop() {
    for (const player of this.playing) player.stop();
    this.playing.clear();
  }
}
