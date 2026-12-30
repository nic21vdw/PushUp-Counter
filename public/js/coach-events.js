export const lines = {
  three: "Three!",
  two: "Two!",
  one: "One!",
  go: "Go!",
  first: "First one's in!",
  start: "Here we go. Your pace.",
  rhythm: "That's it. Right in the pocket.",
  roll: "Look at you go!",
  steady: "Nice and steady. You've got this.",
  crowd: "The whole room's with you!",
  streak: "What a streak!",
  five: "That's five straight. Let's go!",
  ten: "Ten in a row!",
  mark: "Big milestone!",
  win: "Goal cleared. You crushed it!",
  rest: "Catch your breath!",
  return: "Welcome back. Your pace.",
  test: "Let's go!",
  cheer: "Chat says, you've got this!",
  love: "Chat says, let's go!",
  proud: "Chat says, we're proud of you!",
  strong: "Chat says, looking strong!",
  support: "Chat says, we're with you!",
  excellent: "Chat says, nice work!",
  fire: "Chat says, you're on fire!",
  pace: "Chat says, take your time!",
};

const messages = [
  [
    "cheer",
    "You've got this!",
    /^(?:you ve|youve|you|u|we|we ve|weve) got (?:this|it)$/,
  ],
  ["love", "Let's go!", /^(?:let s|lets|les|letss+) go+$/],
  [
    "proud",
    "We're proud of you!",
    /^(?:(?:we re|were|i m|im) |so )?proud of (?:you|u)$/,
  ],
  [
    "strong",
    "Looking strong!",
    /^(?:looking strong|stay strong|so strong|strong|you re strong|youre strong)$/,
  ],
  [
    "support",
    "We're with you!",
    /^(?:we re with you|were with you|we got your back|we ve got your back|we believe in you|i believe in you|we love you|i m with you)$/,
  ],
  [
    "excellent",
    "Nice work!",
    /^(?:w+|gg+|well done|great|awesome|amazing|incredible|good stuff|you crushed it|you re crushing it|youre crushing it|keep it up|keep going|go+|(?:nice+|good|great|amazing|awesome|solid|beautiful|fantastic)(?: one| job| work| reps?| set)?)$/,
  ],
  [
    "fire",
    "You're on fire!",
    /^(?:you re on fire|youre on fire|on fire|fire+|hype+|legend|beast mode)$/,
  ],
  [
    "pace",
    "Take your time!",
    /^(?:nice and steady|take your time|your pace|take a break|rest up|one at a time|one rep at a time)$/,
  ],
];

const sources = {
  YouTube: ["Message", "ChatMessage"],
  Twitch: ["ChatMessage"],
  Kick: ["ChatMessage", "Message"],
  Trovo: ["ChatMessage"],
  X: ["Message", "ChatMessage"],
};

export function safeCheer(payload, now = Date.now()) {
  const { event, data } = payload ?? {};
  const source = event?.source;
  if (
    !Object.hasOwn(sources, source) ||
    !sources[source].includes(event.type) ||
    !data
  )
    return;
  const msg = typeof data.message === "object" ? data.message : data;
  if (
    !msg ||
    data.internal ||
    msg.internal ||
    data.isBot ||
    msg.isBot ||
    data.deleted ||
    msg.deleted ||
    data.isReplay ||
    msg.isReplay
  )
    return;
  const raw = msg.message ?? msg.text ?? msg.content;
  if (typeof raw !== "string" || raw.length > 80 || !raw.trim()) return;
  const stamp =
    msg.timestamp ?? data.timestamp ?? data.publishedAt ?? payload.timeStamp;
  if (stamp != null) {
    const time =
      typeof stamp === "number"
        ? stamp < 1e11
          ? stamp * 1000
          : stamp
        : Date.parse(stamp);
    if (!Number.isFinite(time) || now - time > 18000 || time - now > 5000)
      return;
  }
  const clean = raw
    .trim()
    .replace(
      /[🔥💪👏🙌❤️💙💜💚⚡🏆👍🎉🚀🥳💯✨🫶🤝⭐🤍🩵🧡🖤🎊\uFE0F\p{Emoji_Modifier}]/gu,
      " ",
    )
    .trim();
  const text = clean
    .toLowerCase()
    .replace(/[!'’,. ]+/g, " ")
    .trim()
    .replace(/^nic | nic$/g, "");
  const pick =
    !clean && /[🔥💪👏🙌🏆🚀💯]/u.test(raw)
      ? messages[6]
      : messages.find(([, , test]) => test.test(text));
  if (!pick) return;
  const id = msg.msgId ?? msg.messageId ?? msg.id ?? data.messageId ?? data.id;
  return {
    source,
    cue: pick[0],
    text: pick[1],
    id: typeof id === "string" && id.length <= 160 ? id : null,
  };
}

export class CheerFilter {
  constructor() {
    this.expires = new Map();
    this.next = 0;
  }
  take(payload, now = Date.now()) {
    const cheer = safeCheer(payload, now);
    if (!cheer) return;
    const key = cheer.source + ":" + cheer.id;
    for (const [k, until] of this.expires)
      if (until <= now) this.expires.delete(k);
    if (cheer.id && this.expires.has(key)) return;
    if (cheer.id) this.expires.set(key, now + 120000);
    if (this.expires.size > 512)
      this.expires.delete(this.expires.keys().next().value);
    if (now < this.next || this.expires.has(cheer.cue)) return;
    this.expires.set(cheer.cue, now + 16000);
    this.next = now + 5200;
    return cheer;
  }
}

export function watchCheers(onCheer, onStatus) {
  const filter = new CheerFilter();
  const feeds = new Map();
  const update = () => onStatus([...feeds.values()].some((f) => f.connected));
  const open = (port, retry = 0) => {
    const feed = { connected: false };
    feeds.set(port, feed);
    const reconnect = () => {
      if (feeds.get(port) !== feed) return;
      feed.connected = false;
      update();
      feed.retry = setTimeout(
        () => open(port, Math.min(retry + 1, 5)),
        Math.min(30000, 1500 * 2 ** retry),
      );
    };
    try {
      const socket = new WebSocket("ws://127.0.0.1:" + port + "/");
      feed.socket = socket;
      socket.onopen = () => {
        retry = 0;
        socket.send(
          JSON.stringify({
            request: "Subscribe",
            id: "pushup-cheers",
            events: {
              YouTube: ["Message"],
              Twitch: ["ChatMessage"],
              Kick: ["ChatMessage"],
              Trovo: ["ChatMessage"],
            },
          }),
        );
        feed.connected = true;
        update();
      };
      socket.onmessage = ({ data }) => {
        if (typeof data !== "string" || !data || data.length > 24000) return;
        let payload;
        try {
          payload = JSON.parse(data);
        } catch {
          return;
        }
        const cheer = filter.take(payload);
        if (cheer) onCheer(cheer);
      };
      socket.onerror = () => socket.close();
      socket.onclose = reconnect;
    } catch {
      reconnect();
    }
  };
  for (const p of [8080, 8090]) open(p);
  return () => {
    for (const f of feeds.values()) {
      clearTimeout(f.retry);
      if (f.socket) {
        f.socket.onmessage = null;
        f.socket.onopen = null;
        f.socket.close();
      }
    }
    feeds.clear();
  };
}

const praise = ["rhythm", "crowd", "steady", "roll"];
export class SetCues {
  constructor() {
    this.seen = new Set();
    this.reset();
  }
  reset() {
    this.before = null;
  }
  take(state, rewards = [], now = Date.now()) {
    const before = this.before;
    const s = state.session;
    if (!s) return;
    const same = before && state.streamStartedAt === before.streamStartedAt;
    const current = Date.parse(s.serverNow);
    if (same && current < Date.parse(before.session.serverNow)) return;
    const events = s.events ?? [];
    const event = events.at(-1);
    const fresh = event && !this.seen.has(event.id);
    for (const e of events) this.seen.add(e.id);
    while (this.seen.size > 256)
      this.seen.delete(this.seen.values().next().value);
    this.before = state;
    const winKey =
      "won:" + state.streamStartedAt + ":" + s.targetSource + ":" + s.target;
    if (
      !same &&
      s.target > 0 &&
      (s.targetSource === "subs" ? state.left === 0 : state.done >= s.target)
    )
      this.seen.add(winKey);
    if (
      !same ||
      !fresh ||
      !event.id ||
      !Number.isFinite(Date.parse(event.at)) ||
      Math.abs(now - Date.parse(event.at)) > 4000
    )
      return;
    if (event.kind === "rest" && s.phase === "rest") return "rest";
    if (event.kind === "set-start" && s.phase === "active") return "start";
    if (event.kind === "resume" && s.phase === "active") return "return";
    if (
      event.kind !== "camera" ||
      s.phase !== "active" ||
      state.done <= before.done ||
      event.delta !== 1
    )
      return;
    const sub = s.targetSource === "subs";
    const won =
      s.target > 0 &&
      before.session.target === s.target &&
      (sub
        ? before.left > 0 && state.left === 0
        : before.done < s.target && state.done >= s.target);
    if (won && !this.seen.has(winKey)) {
      this.seen.add(winKey);
      return "win";
    }
    if (rewards.some((r) => r.kind === "milestone")) return "mark";
    if (s.streak === 5) return "five";
    if (s.streak === 10) return "ten";
    if (s.streak > 10 && s.streak % 10 === 0) return "streak";
    if (s.setReps === 1) return "first";
    if (before.session.phase === "rest") return "return";
    if (s.setReps % 7 === 0)
      return praise[(Math.floor(s.setReps / 7) - 1) % praise.length];
  }
}
