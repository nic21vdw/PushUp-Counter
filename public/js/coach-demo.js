import {
  createSession,
  applyControl,
  recordCameraReps,
  celebrate,
  sessionView,
} from "./session-model.js";

export class PracticeSet {
  constructor({ onState, onRep, onCheer, reduced }) {
    this.onState = onState;
    this.onRep = onRep;
    this.onCheer = onCheer;
    this.reduced = reduced;
    this.canvas = document.getElementById("stage");
    this.canvas.width = 1440;
    this.canvas.height = 810;
    this.reset();
  }
  reset() {
    this.stop();
    this.session = createSession();
    this.session.milestones = [{ at: 8, label: "Power surge" }];
    this.done = 0;
    this.target = 12;
    this.streamStartedAt = new Date().toISOString();
    this.paint(0.12);
    this.send();
    this.onCheer("You've got this!", "YouTube");
  }
  send() {
    const now = Date.now();
    const session = sessionView(this.session, {
      done: this.done,
      owed: this.target,
      subsEnabled: true,
      now,
    });
    this.onState({
      done: this.done,
      owed: this.target,
      credited: this.done,
      surplus: 0,
      left: this.target - this.done,
      rawLeft: this.target - this.done,
      streamStartedAt: this.streamStartedAt,
      session,
      subsEnabled: true,
      subsGained: this.target,
      fromSubs: this.target,
      perSub: 1,
    });
  }
  action(action) {
    this.stop();
    applyControl(
      this.session,
      { action },
      { done: this.done, now: Date.now() },
    );
    this.send();
    if (this.session.phase !== "active") {
      this.paint(0.12);
      return;
    }
    this.cycle();
  }
  stop() {
    clearInterval(this.frames);
    clearTimeout(this.timer);
  }
  cycle() {
    const start = performance.now();
    const length = 1390;
    if (!this.reduced)
      this.frames = setInterval(() => {
        const progress = Math.min(1, (performance.now() - start) / length);
        this.paint(0.5 - 0.5 * Math.cos(2 * Math.PI * progress));
      }, 50);
    this.timer = setTimeout(() => {
      this.stop();
      this.paint(0);
      const now = Date.now();
      this.done += recordCameraReps(this.session, {
        ids: ["try-" + this.done],
        now,
      }).delta;
      celebrate(this.session, { done: this.done, target: this.target, now });
      this.onRep();
      this.send();
      if (this.done === 3) this.onCheer("We're with you!", "Twitch");
      if (this.done === 7) this.onCheer("Looking strong!", "YouTube");
      if (this.done === 11) this.onCheer("You're on fire!", "Kick");
      if (this.done < this.target) this.cycle();
    }, length);
  }
  paint(depth) {
    const c = this.canvas.getContext("2d");
    c.clearRect(0, 0, 1440, 810);
    c.save();
    c.translate(720, 390);
    c.scale(0.93, 0.93);
    const ink = "#0a0f28",
      blue = "#6485cb",
      ice = "#78fff0",
      dark = "#1c2852",
      lilac = "#c1c7ff";
    const path = (d, fill, stroke = ink, w = 5) => {
      c.lineJoin = "round";
      c.lineCap = "round";
      const p = new Path2D(d);
      if (fill) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = w;
        c.stroke(p);
      }
    };
    const spot = (x, y, r, fill, stroke = ink, w = 4) => {
      c.beginPath();
      c.arc(x, y, r, 0, Math.PI * 2);
      c.fillStyle = fill;
      c.fill();
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = w;
        c.stroke();
      }
    };
    const segment = (x, y, a, b, fn) => {
      c.save();
      c.translate(x, y);
      c.rotate(Math.atan2(b - y, a - x));
      c.scale(Math.hypot(b - y, a - x) / 100, 1);
      fn();
      c.restore();
    };
    const x = 209 + depth * 24,
      y = -72 + depth * 120;
    const foot = -305,
      ground = 124;
    c.fillStyle = "#060b20ad";
    c.beginPath();
    c.ellipse(0, ground + 9, 392, 19 + 9 * depth, 0, 0, Math.PI * 2);
    c.fill();
    path("M-440 137 H-346 M269 137 H450", null, "#55cfeb", 2);
    const arm = (a, b, far) => {
      const dx = a - x,
        dy = b - y;
      const r = Math.sqrt(
        Math.max(0, (105 * 105) / (dx * dx + dy * dy) - 0.25),
      );
      const ex = x + dx / 2 - dy * r,
        ey = y + dy / 2 + dx * r;
      const color = far ? "#2e4073" : blue;
      segment(x, y, ex, ey, () => {
        path(
          "M-5 -26 Q17 -33 41 -24 L70 -18 93 -13 97 15 45 22 9 29 -4 22Z",
          color,
        );
        path("M11 -23 40 -20 70 -14 60 -4 25 -8Z", far ? dark : lilac, null);
        path("M63 -17 83 -14 83 15 62 18Z", ink);
        path("M71 -15 77 -14 77 14 71 15Z", ice, null);
      });
      spot(ex, ey, 18, dark);
      spot(ex, ey, 9, far ? blue : ice);
      segment(ex, ey, a, b, () => {
        path(
          "M11 -14 25 -22 47 -22 89 -14 90 14 53 18 24 22 10 15Z",
          far ? dark : blue,
        );
        path("M25 -16 48 -17 79 -11 67 -4 37 -6Z", far ? blue : ice, null);
        path("M68 -16 89 -15 89 14 68 16Z", dark);
        path("M74 -13 81 -13 81 14 74 14Z", ice, null);
      });
      c.save();
      c.translate(a, b);
      path("M-16 -7 9 -13 28 -2 51 5 54 15 -21 15Z", dark);
      path("M-19 10 49 10 53 15 -19 15Z", far ? blue : ice, null);
      c.restore();
    };
    arm(258, ground - 28, true);
    path(
      "M-346 117 -350 89 -325 61 -300 72 -286 111 -277 119 -281 128 -344 128Z",
      dark,
    );
    segment(foot, ground - 35, x, y, () => {
      path(
        "M-1 -15 6 -16 18 -25 33 -20 53 -30 65 -25 80 -31 93 -38 100 -29 102 18 95 38 83 35 70 24 48 25 32 16 18 15 5 13Z",
        dark,
      );
      path("M1 -13 21 -24 32 -18 31 7 17 5 9 10 0 9Z", blue);
      path("M6 -13 17 -21 26 -17 21 -10 10 -5Z", lilac, null);
      path("M26 -18 31 -19 33 12 30 11Z", ice, null);
      path("M32 -19 50 -31 56 -24 54 17 44 22 34 10Z", "#293863");
      path("M35 -15 50 -25 50 -15 38 -7Z", "#8d91e5", null);
      path("M53 -27 59 -27 59 25 53 22Z", ink);
      path("M56 -24 58 -24 58 21 56 21Z", ice, null);
      path("M59 -23 75 -30 91 -40 99 -34 100 21 93 36 74 22 62 23Z", "#3f52a2");
      path("M60 -22 86 -36 80 -21 67 -10 60 -14Z", "#949df7", null);
      path("M64 8 85 -5 82 19 72 17Z", dark, null);
      path(
        "M68 -27 71 -28 68 -5 65 -5Z M73 -30 76 -31 73 -8 70 -7Z",
        ice,
        null,
      );
      path("M92 -20 104 -20 109 11 100 18 92 10Z", ink);
      c.save();
      c.translate(106, -8);
      c.scale(0.192, 1);
      path(
        "M-27 -23 -7 -35 27 -36 52 -17 55 6 37 40 25 45 -9 25 -32 -3Z",
        lilac,
      );
      path("M-26 -18 7 -29 36 -21 47 -1 15 -3 -8 -4Z", "#e8f4ff", null);
      path("M-23 1 19 0 45 10 31 37 20 41 -10 24Z", ink);
      path("M-1 13 31 16 27 25 8 22Z", ice, null);
      spot(-19, -1, 15, dark);
      spot(-19, -1, 7, ice, null);
      c.restore();
    });
    path(
      "M-326 71 -298 76 -296 98 -279 118 -274 130 -304 130 -341 97 -354 74 -346 60Z",
      blue,
    );
    path(
      "M-347 63 -337 68 -331 91 -301 121 -278 122 -277 128 -305 128 -342 97 -353 75Z",
      ice,
      null,
    );
    arm(211, ground - 10, false);
    spot(x, y, 33, "#5168b6");
    spot(x, y, 23, ink);
    path(
      "M" + (x + 3) + " " + (y - 17) + " l-15 20 h10 l-3 15 18 -23 h-11Z",
      ice,
      null,
    );
    c.restore();
  }
}
