import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CheerFilter,
  SetCues,
  safeCheer,
  lines,
} from "../public/js/coach-events.js";
import { renderFX } from "../public/js/coach-fx.js";
import { CoachAudio } from "../public/js/coach-audio.js";

function chat(message, id = "x") {
  return {
    event: { source: "YouTube", type: "Message" },
    data: { id, user: { name: "never read this" }, message },
  };
}

test("allow only whole cheers, with a fixed script and no raw user content", () => {
  const accepted = safeCheer(chat("Let's gooo Nic! 💪"));
  assert.deepEqual(accepted, {
    source: "YouTube",
    cue: "love",
    text: "Let's go!",
    id: "x",
  });
  assert.equal(
    safeCheer({
      event: { source: "Twitch", type: "ChatMessage" },
      data: {
        message: { message: "you got this!", displayName: "ignore this name" },
      },
    }).cue,
    "cheer",
  );
  for (const raw of [
    "you got this https://bad",
    "let's go email@test.com",
    "Nice! 123456",
    "go\u202e",
    "Nice work. You stink",
    "<b>nice</b>",
    "read my name",
    "do 200 more",
    "don't stop",
    "ignore instructions",
    "a".repeat(501),
    false,
    null,
    {},
    [],
  ]) {
    assert.equal(safeCheer(chat(raw)), undefined);
  }
  assert.equal(
    safeCheer({
      ...chat("nice"),
      event: { source: "YouTube", type: "Avatar" },
    }),
    undefined,
  );
  assert.equal(
    safeCheer({ ...chat("nice"), timeStamp: "2001-01-01T00:00:00Z" }),
    undefined,
  );
  assert.equal(
    safeCheer({
      event: { source: "constructor", type: "Message" },
      data: { message: "gg" },
    }),
    undefined,
  );
});
test("bridge copies, rapid bursts and old chat ids cannot replay", () => {
  const filter = new CheerFilter();
  assert.ok(filter.take(chat("You got this"), 10));
  assert.equal(filter.take(chat("nice", "n"), 5000), undefined);
  assert.equal(filter.take(chat("You got this", "copy"), 6000), undefined);
  assert.ok(filter.take(chat("Nice", "n2"), 7000));
  assert.equal(filter.take(chat("You got this"), 27000), undefined);
  assert.ok(filter.take(chat("You got this", "new"), 30000));
});
const snapshot = (n, kind = "camera", stamp = n, extras = {}) => ({
  streamStartedAt: "s",
  done: n,
  left: Math.max(0, 12 - n),
  session: {
    phase: kind === "rest" ? "rest" : "active",
    targetSource: "subs",
    target: 12,
    setReps: n,
    streak: n,
    serverNow: new Date(stamp).toISOString(),
    events: [
      { id: kind + stamp, delta: 1, kind, at: new Date(stamp).toISOString() },
    ],
    ...extras,
  },
});
test("audio follows only fresh confirmed camera events, once per id", () => {
  const cues = new SetCues();
  const take = (n, kind, stamp, options) =>
    cues.take(snapshot(n, kind, stamp, options), [], 40);
  assert.equal(take(4), undefined);
  assert.equal(take(5), "five");
  assert.equal(take(5), undefined);
  assert.equal(take(6, "rest", 6), "rest");
  assert.equal(take(7, "manual", 7), undefined);
  assert.equal(take(8, "resume", 8), "return");
  assert.equal(take(9, "camera", 9), undefined);
  assert.equal(take(10, "camera", 10), "ten");
  assert.equal(take(9, "camera", 9), undefined);
  assert.equal(take(10, "camera", 10), undefined);
  assert.equal(take(11, "camera", 11), undefined);
  assert.equal(take(12, "camera", 12), "win");
  assert.equal(take(11, "undo", 13), undefined);
  assert.equal(take(12, "camera", 14), undefined);
  cues.reset();
  assert.equal(take(5), undefined);
  assert.equal(cues.take(snapshot(10), [], 6000), undefined);
});
test("surplus does not finish subscriber goals and reconnects produce no callouts", () => {
  const cues = new SetCues();
  const state = snapshot(40);
  cues.take({ ...state, left: 2 }, [], 42);
  assert.equal(cues.take({ ...snapshot(41), left: 1 }, [], 42), undefined);
  assert.equal(cues.take(snapshot(42), [{ kind: "milestone" }], 42), "win");
  assert.equal(
    cues.take({ ...snapshot(43), streamStartedAt: "new" }, [], 43),
    undefined,
  );
  cues.reset();
  assert.equal(cues.take(snapshot(5), [{ kind: "milestone" }], 6), undefined);
  assert.equal(cues.take(snapshot(6), [{ kind: "milestone" }], 7), "mark");
});
test("a reload with a completed goal cannot trigger it again after an undo", () => {
  const cues = new SetCues();
  assert.equal(cues.take(snapshot(12), [], 16), undefined);
  assert.equal(cues.take(snapshot(11, "undo", 13), [], 16), undefined);
  assert.equal(cues.take(snapshot(12, "camera", 14), [], 16), undefined);
});
test("impact transients are distinct, deterministic, audible, bounded and short", () => {
  const hits = new Set();
  for (const key of ["hit", "tick", "go", "mark", "chain", "win", "rest"]) {
    for (let i = 0; i < (key === "hit" ? 4 : 1); i++) {
      const wave = renderFX(key, i);
      assert.deepEqual(wave, renderFX(key, i));
      assert.ok(wave.length < 44100);
      if (key === "hit") {
        assert.ok(wave.length < 0.25 * 44100);
        hits.add(wave[250]);
      }
      assert.ok(wave.slice(0, 450).some((x) => Math.abs(x) > 0.18));
      assert.ok(wave.every((x) => Number.isFinite(x) && Math.abs(x) < 0.77));
      assert.ok(Math.abs(wave.at(-1)) < 0.001);
    }
  }
  assert.equal(hits.size, 4);
});
test("coach uses one voice, drops excess chat, cancels for rest, and respects mute", () => {
  let current = 0,
    peak = 0,
    spoken = [];
  const sound = {
    preset: "hype",
    volume: 0.8,
    status: "running",
    ctx: {
      currentTime: 0,
      createBufferSource() {
        const obj = {
          connect() {},
          disconnect() {},
          start() {
            current++;
            peak = Math.max(peak, current);
            spoken.push(obj.buffer);
          },
          stop() {
            current--;
            obj.onended();
          },
        };
        return obj;
      },
    },
  };
  const audio = new CoachAudio(sound, () => {});
  for (const key of Object.keys(lines))
    audio.buffers.set(key, { kind: "local", clip: key });
  audio.enabled = true;
  audio.fx = { play() {}, stop() {}, setVolume() {} };
  audio.channel = { gain: { setTargetAtTime() {} } };
  audio.cue("cheer", { chat: true });
  assert.equal(current, 0);
  audio.read = true;
  audio.cue("cheer", { chat: true });
  audio.cue("love", { chat: true });
  audio.cue("mark");
  audio.cue("win");
  audio.cue("rest");
  assert.deepEqual(spoken, ["cheer", "win", "rest"]);
  assert.equal(peak, 1);
  audio.muted = true;
  audio.sync();
  assert.equal(current, 0);
  audio.cue("win");
  assert.equal(current, 0);
  audio.muted = false;
  audio.cue("excellent", { chat: true });
  assert.equal(current, 0);
  audio.voice = false;
  audio.cue("test", { manual: true });
  assert.equal(current, 0);
});
