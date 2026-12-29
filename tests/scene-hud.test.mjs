import test from "node:test";
import assert from "node:assert/strict";
import {
  hudModel,
  CelebrationGate,
  trackingQuality,
  clock,
} from "../public/js/scene-hud.js";

const session = (over = {}) => ({
  phase: "active",
  setNumber: 2,
  setReps: 7,
  streak: 7,
  sessionBest: 12,
  target: 50,
  requireArm: true,
  milestones: [
    { at: 25, label: "Chat picks the next game", reached: false },
    { at: 100, label: "Century", reached: false },
  ],
  celebrations: [],
  boss: {
    name: "Gravity Golem",
    hp: 30,
    maxHp: 50,
    stage: "Cracking",
    stageIndex: 1,
  },
  ...over,
});

test("the scene reads DONE / TARGET with reps in flight already counted", () => {
  const hud = hudModel({ done: 19, session: session() }, { pendingReps: 1 });
  assert.equal(hud.big, "20");
  assert.equal(hud.targetText, "GOAL 50");
  assert.equal(hud.phaseText, "SET 2 LIVE");
  assert.equal(hud.progressText, "NEXT: Chat picks the next game");
  assert.equal(hud.progressCount, "20 / 25");
  assert.equal(hud.fraction, 0.8);
  assert.deepEqual(hud.ticks, []);
});

test("a spectator sees the confirmed count and milestone without camera or reward claims", () => {
  const view = { spectator: true };
  const state = {
    done: 41,
    credited: 14,
    session: session({
      targetSource: "subs",
      target: 16,
      requireArm: false,
      milestones: [{ at: 50, label: "Victory lap" }],
    }),
  };
  const hud = hudModel(state, view);
  assert.equal(hud.big, "41");
  assert.equal(hud.phaseText, "SET 2");
  assert.equal(hud.targetText, "2 LEFT");
  assert.equal(hud.progressText, "NEXT MILESTONE");
  assert.equal(hud.progressCount, "41 / 50");
  assert.equal(hud.fraction, 0.82);
  state.session.phase = "ready";
  assert.equal(hudModel(state, view).phaseText, "READY");
  assert.equal(hudModel(state).progressText, "NEXT: Victory lap");
  assert.equal(hudModel(state).phaseText, "COUNTING");
});

test("rest shows a timer, a scene pause says paused, a finished goal says so", () => {
  const now = Date.parse("2026-10-30T20:00:00Z");
  const rest = hudModel(
    {
      done: 5,
      session: session({
        phase: "rest",
        restStartedAt: "2026-10-30T19:58:55Z",
      }),
    },
    { now },
  );
  assert.equal(rest.phaseText, "RESTING 1:05");
  const scene = hudModel(
    { done: 5, session: session({ phase: "rest", pausedBy: "scene" }) },
    { now },
  );
  assert.equal(scene.phaseText, "PAUSED");
  const done = hudModel({ done: 50, session: session({ phase: "ready" }) });
  assert.equal(done.phaseText, "GOAL COMPLETE");
});

test("tracking uncertainty is a word on screen, and never touches the number", () => {
  const hud = hudModel(
    { done: 9, session: session() },
    { tracking: "holding" },
  );
  assert.equal(hud.trackText, "TRACKING…");
  assert.equal(hud.big, "9");
  const ready = hudModel(
    { done: 9, session: session({ phase: "ready" }) },
    { tracking: "holding" },
  );
  assert.equal(ready.trackText, null);
  const off = hudModel({ done: 9, session: session() }, { cameraDown: true });
  assert.equal(off.trackText, "CAMERA OFF · COUNT SAVED");
});

test("the legacy countdown display still works", () => {
  const hud = hudModel(
    { done: 3, rawLeft: 7, session: session() },
    { display: "left" },
  );
  assert.equal(hud.big, "7");
  assert.equal(hud.targetText, null);
});

test("celebrations already on the server when the page loads are never replayed", () => {
  const gate = new CelebrationGate();
  const old = { session: { celebrations: [{ id: "a", kind: "boss" }] } };
  assert.deepEqual(gate.take(old), []);
  assert.deepEqual(gate.take(old), []);
  const fresh = {
    session: { celebrations: [{ id: "a" }, { id: "b", kind: "milestone" }] },
  };
  assert.deepEqual(
    gate.take(fresh).map((c) => c.id),
    ["b"],
  );
  assert.deepEqual(gate.take(fresh), []);
});

test("tracking quality only names a fix the measurements support", () => {
  assert.equal(
    trackingQuality({ framing: null, tracking: "searching", sampleRate: 30 })
      .level,
    "none",
  );
  const far = trackingQuality({
    framing: {
      ok: false,
      code: "too-far",
      message: "Move closer to the camera.",
    },
    tracking: "locked",
    sampleRate: 30,
  });
  assert.deepEqual(far, { level: "poor", text: "Move closer to the camera." });
  assert.equal(
    trackingQuality({
      framing: { ok: true, code: "ok" },
      tracking: "locked",
      sampleRate: 30,
    }).level,
    "good",
  );
  assert.equal(
    trackingQuality({
      framing: { ok: true, code: "ok" },
      tracking: "locked",
      sampleRate: 6,
    }).level,
    "poor",
  );
  assert.equal(clock(65_000), "1:05");
});

test("the next real milestone remains visible after the goal is completed", () => {
  const hud = hudModel({
    done: 21,
    session: session({
      target: 10,
      milestones: [
        { at: 25, label: "Chat picks the next game" },
        { at: 10, label: "Warm-up done" },
      ],
    }),
  });
  assert.equal(hud.targetText, "GOAL 10");
  assert.equal(hud.progressText, "NEXT: Chat picks the next game");
  assert.equal(hud.progressCount, "21 / 25");
  assert.equal(hud.fraction, 21 / 25);
  assert.equal(hud.ticks[0].reached, true);
});

test("the closest target wins and undo restores progress without inventing a target", () => {
  const value = session({
    target: 20,
    milestones: [{ at: 25, label: "Next" }],
  });
  const before = hudModel({ done: 19, session: value });
  assert.equal(before.progressText, "NEXT: GOAL");
  assert.equal(before.progressCount, "19 / 20");
  const crossed = hudModel({ done: 20, session: value });
  assert.equal(crossed.progressText, "NEXT: Next");
  const undone = hudModel({ done: 19, session: value });
  assert.equal(undone.progressText, "NEXT: GOAL");
  const none = hudModel({
    done: 0,
    session: session({ target: null, milestones: [] }),
  });
  assert.equal(none.progressText, "NO TARGET SET");
  assert.equal(none.fraction, 0);
});

const subscriberState = (done, owed = 13) => ({
  done,
  credited: done - 11,
  surplus: 11,
  owed,
  left: owed - (done - 11),
  streamStartedAt: "today",
  session: session({
    target: owed,
    targetSource: "subs",
    boss: {
      name: "Gravity Golem",
      hp: 0,
      maxHp: owed,
      stage: "Defeated",
      stageIndex: 3,
    },
  }),
});

test("surplus cannot defeat a new subscriber boss, but counts for milestones", () => {
  const hud = hudModel(subscriberState(21));
  assert.equal(hud.big, "21");
  assert.equal(hud.targetText, "3 LEFT");
  assert.equal(hud.complete, false);
  assert.equal(hud.boss.hpText, "3 / 13 HP");
  assert.equal(hud.boss.stage, "Crumbling");
  assert.equal(hud.progressCount, "21 / 25");
  assert.equal(hudModel(subscriberState(24)).targetText, "CLEARED");
  const noMilestones = subscriberState(21);
  noMilestones.session.milestones = [];
  assert.equal(hudModel(noMilestones).progressCount, "10 / 13");
});

test("a subscriber boss falls only on payment, once, including across undo and reload", () => {
  const gate = new CelebrationGate();
  const debt = subscriberState(21);
  assert.deepEqual(gate.take(debt), []);
  debt.session.celebrations = [{ id: "old", kind: "boss" }];
  assert.deepEqual(gate.take(debt), []);
  assert.equal(gate.take(subscriberState(24))[0].kind, "boss");
  assert.deepEqual(gate.take(subscriberState(23)), []);
  assert.deepEqual(gate.take(subscriberState(24)), []);
  const reload = new CelebrationGate();
  assert.deepEqual(reload.take(subscriberState(24)), []);
  assert.deepEqual(reload.take(subscriberState(23)), []);
  assert.deepEqual(reload.take(subscriberState(24)), []);
});
