import { bossView } from "./session-model.js";

/**
 * What the push-up scene shows, worked out from the server's state.
 *
 * Pure and DOM-free so the words and numbers chat sees can be tested. The page
 * only copies these fields into elements.
 */

const format = (n) => Number(n).toLocaleString("en-US");

/** Rest timer as m:ss. */
export function clock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

const TRACK_TEXT = {
  holding: "TRACKING…",
  locking: "TRACKING…",
  searching: "NO BODY IN FRAME",
};

/**
 * @param {object} state Server state (`/api/state`).
 * @param {{pendingReps?: number, display?: "goal"|"left", now?: number,
 *          tracking?: string|null, cameraDown?: boolean}} [context]
 */
export function hudModel(state, context = {}) {
  const {
    pendingReps = 0,
    display = "goal",
    now = Date.now(),
    tracking = null,
    cameraDown = false,
    spectator = false,
  } = context;
  const session = state.session ?? null;
  const done = (state.done ?? 0) + pendingReps;
  const target = session?.target ?? (state.owed > 0 ? state.owed : null);
  const fromSubs = session?.targetSource === "subs";
  const credited = fromSubs
    ? (state.credited ?? (state.done ?? 0) - (state.surplus ?? 0)) + pendingReps
    : done;
  const remaining = Math.max(0, (target ?? 0) - credited);
  const complete = target !== null && remaining === 0;

  let phase = session?.phase ?? "ready";
  let phaseText = "READY";
  if (phase === "active")
    phaseText = `SET ${session.setNumber}${spectator ? "" : " LIVE"}`;
  if (phase === "rest") {
    const since = session.restStartedAt
      ? Date.parse(session.restStartedAt)
      : now;
    phaseText =
      session.pausedBy === "scene" ? "PAUSED" : `RESTING ${clock(now - since)}`;
  }
  if (phase === "ready" && complete) {
    phase = "done";
    phaseText = "GOAL COMPLETE";
  }
  if (!spectator && session?.requireArm === false && phase === "ready")
    phaseText = "COUNTING";

  // Uncertainty is said in words while a set is running, and never changes the
  // number: confirmed reps stay confirmed.
  let trackText = null;
  if (cameraDown) trackText = "CAMERA OFF · COUNT SAVED";
  else if (phase === "active" && tracking && TRACK_TEXT[tracking])
    trackText = TRACK_TEXT[tracking];

  const rawLeft = (state.rawLeft ?? state.left ?? 0) - pendingReps;
  const big = display === "left" ? format(Math.max(0, rawLeft)) : format(done);
  const targetText =
    display !== "goal" || target === null
      ? null
      : fromSubs
        ? remaining
          ? `${format(remaining)} LEFT`
          : "CLEARED"
        : `GOAL ${format(target)}`;

  const milestones = (session?.milestones ?? [])
    .filter((m) => Number.isFinite(m.at) && m.at > 0)
    .sort((a, b) => a.at - b.at);
  const nextMilestone = milestones.find((m) => m.at > done);
  const nextGoal =
    !fromSubs && target !== null && target > done ? target : null;
  const next =
    nextMilestone && (nextGoal === null || nextMilestone.at <= nextGoal)
      ? {
          at: nextMilestone.at,
          label: spectator ? "MILESTONE" : nextMilestone.label || "MILESTONE",
        }
      : nextGoal !== null
        ? { at: nextGoal, label: "GOAL" }
        : null;
  const goalOnly = !next && target !== null && target > 0;
  const fraction = goalOnly
    ? Math.min(1, Math.max(0, credited / target))
    : next
      ? Math.min(1, Math.max(0, done / next.at))
      : 0;
  const ticks = next
    ? milestones
        .filter((m) => m.at < next.at)
        .map((m) => ({
          pct: (m.at / next.at) * 100,
          reached: done >= m.at,
          label: m.label,
        }))
    : [];
  const progressText = next
    ? `NEXT${spectator ? "" : ":"} ${next.label}`
    : complete
      ? "GOAL COMPLETE"
      : goalOnly
        ? "GOAL"
        : "NO TARGET SET";
  const progressCount = next
    ? `${format(done)} / ${format(next.at)}`
    : goalOnly
      ? `${format(credited)} / ${format(target)}`
      : `${format(done)} REPS`;

  const setline = session
    ? [
        session.setNumber > 0
          ? `SET ${session.setNumber}: <b>${format(session.setReps)}</b>`
          : null,
        session.sessionBest > 1
          ? `BEST STREAK <b>${format(session.sessionBest)}</b>`
          : null,
      ].filter(Boolean)
    : [];

  const boss =
    fromSubs && session.boss
      ? bossView(
          { boss: { enabled: true, name: session.boss.name } },
          { done: credited, target },
        )
      : (session?.boss ?? null);

  return {
    phase,
    phaseText,
    trackText,
    big,
    targetText,
    fraction,
    ticks,
    progressText,
    progressCount,
    setline,
    boss: boss
      ? {
          name: boss.name,
          stage: boss.stage,
          stageIndex: boss.stageIndex,
          hpFraction: boss.maxHp > 0 ? boss.hp / boss.maxHp : 0,
          hpText: `${format(boss.hp)} / ${format(boss.maxHp)} HP`,
        }
      : null,
    done,
    target,
    complete,
    remaining,
  };
}

/**
 * Celebrations to play: only ones that arrived after the page loaded. The ids
 * present in the first state are marked seen, so a reload never replays a goal.
 */
export class CelebrationGate {
  #seen = new Set();
  #primed = false;
  #previous = null;
  #cleared = new Set();

  /** @returns {Array<{id: string, kind: string, label: string}>} */
  take(state) {
    const session = state?.session;
    const list = session?.celebrations ?? [];
    const before = this.#previous;
    this.#previous = state;
    const subs = session?.targetSource === "subs";
    const sameStream = before?.streamStartedAt === state?.streamStartedAt;
    const cleared = subs && state.left === 0 && session.target > 0;
    const key = `${state?.streamStartedAt}:${session?.target}`;
    const won =
      cleared &&
      !this.#cleared.has(key) &&
      sameStream &&
      before?.left > 0 &&
      state.done > before.done &&
      session.target === before.session?.target;
    if (cleared) this.#cleared.add(key);
    if (!this.#primed) {
      for (const c of list) this.#seen.add(c.id);
      this.#primed = true;
      return [];
    }
    const fresh = list.filter((c) => !this.#seen.has(c.id));
    for (const c of fresh) this.#seen.add(c.id);
    if (!sameStream) return [];
    if (!subs) return fresh;
    const earned = fresh.filter((event) => event.kind === "milestone");
    if (won && !earned.length)
      earned.push({
        id: key,
        kind: session.boss ? "boss" : "goal",
        label: session.boss ? session.boss.name : "All reps paid",
      });
    return earned;
  }
}

/**
 * Quality of what the camera gives the counter, in plain words. Built only
 * from what was measured: framing advice comes from the landmarks, the rate
 * from the frames actually processed.
 *
 * @param {{framing: {ok: boolean, code: string, message: string}|null,
 *          tracking: string|null, sampleRate: number}} input
 */
export function trackingQuality({ framing, tracking, sampleRate }) {
  if (!framing || framing.code === "no-pose" || tracking === "searching")
    return { level: "none", text: "No one in frame" };
  if (sampleRate > 0 && sampleRate < 10)
    return {
      level: "poor",
      text: `Only ${Math.round(sampleRate)} frames a second. Bring the tracker window forward.`,
    };
  if (!framing.ok) return { level: "poor", text: framing.message };
  if (tracking === "holding" || tracking === "locking")
    return { level: "fair", text: "Arm briefly hidden; keeping the rep." };
  if (sampleRate > 0 && sampleRate < 20)
    return {
      level: "fair",
      text: `${Math.round(sampleRate)} frames a second; fast reps may be missed.`,
    };
  return { level: "good", text: "Good: whole body in view, arm tracked." };
}
