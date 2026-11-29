export {};

interface Point {
  x: number;
  y: number;
}

interface TripPlan {
  durationMs: number;
  releaseMs: number;
  points: Point[];
  keyframes: Keyframe[];
}

interface BrowsmeCursorMotionApi {
  moveCursor: (
    cursorEl: HTMLElement,
    to: Point,
    onArrive?: () => void,
    extras?: Array<(plan: TripPlan) => void>
  ) => Promise<void>;
  placeCursor: (cursorEl: HTMLElement, to: Point) => void;
  lean: (arrowEl: HTMLElement | SVGElement) => (plan: TripPlan) => void;
}

declare global {
  var BrowsmeCursorMotion: BrowsmeCursorMotionApi | undefined;
}

(() => {
  if (globalThis.BrowsmeCursorMotion) return;
  const TUNE = {
    baseMs: 80,
    perBitMs: 70,
    targetPx: 24,
    minMs: 140,
    maxMs: 380,
    releaseMs: 380,
    arc: 0.1,
    arcMaxPx: 30,
    elbow: { x: 0.6, y: 0.8 },
    overshoot: 0.03,
    overshootMaxPx: 4,
    mainEnds: 0.8,
    fixStarts: 0.66,
    steps: 16,
    leanDeg: 9,
    leanAtPxPerMs: 1.8
  };

  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  const smootherstep = (t: number) =>
    t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (10 - 15 * t + 6 * t * t);
  const toTranslate = (p: Point) => `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px)`;

  function planTrip(from: Point, to: Point): TripPlan {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.max(Math.hypot(dx, dy), 1e-6);
    const fittsMs = TUNE.baseMs + TUNE.perBitMs * Math.log2(dist / TUNE.targetPx + 1);
    const durationMs = dist < 0.5 ? 0 : Math.round(clamp(fittsMs, TUNE.minMs, TUNE.maxMs));
    const overshoot = Math.min(TUNE.overshoot * dist, TUNE.overshootMaxPx);
    const arcSign = dx * TUNE.elbow.y - dy * TUNE.elbow.x > 0 ? -1 : 1;
    const arcPx = arcSign * Math.min(TUNE.arc * dist, TUNE.arcMaxPx);

    const points: Point[] = Array.from({ length: TUNE.steps + 1 }, (_v, idx) => {
      const s = idx / TUNE.steps;
      const fix = overshoot * smootherstep((s - TUNE.fixStarts) / (1 - TUNE.fixStarts));
      const progress = ((dist + overshoot) * smootherstep(s / TUNE.mainEnds) - fix) / dist;
      const curve = (arcPx * Math.sin(Math.PI * clamp(progress, 0, 1))) / dist;
      return {
        x: from.x + dx * progress - dy * curve,
        y: from.y + dy * progress + dx * curve
      };
    });

    return {
      durationMs,
      releaseMs: Math.min(durationMs, TUNE.releaseMs),
      points,
      keyframes: points.map((p) => ({ transform: toTranslate(p) }))
    };
  }

  const animations = new WeakMap<Element, Animation>();

  function animateEl(el: Element, keyframes: Keyframe[], durationMs: number): Animation {
    animations.get(el)?.cancel();
    const anim = el.animate(keyframes, durationMs);
    animations.set(el, anim);
    return anim;
  }

  function placeCursor(cursorEl: HTMLElement, to: Point): void {
    animations.get(cursorEl)?.cancel();
    cursorEl.style.transform = toTranslate(to);
  }

  function getCurrentTranslate(el: HTMLElement): Point {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return { x: matrix.m41, y: matrix.m42 };
  }

  globalThis.BrowsmeCursorMotion = {
    moveCursor(cursorEl, to, onArrive = () => {}, extras = []) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const from = reduced ? to : getCurrentTranslate(cursorEl);
      const plan = planTrip(from, to);
      placeCursor(cursorEl, to);
      if (plan.durationMs === 0) {
        onArrive();
        return Promise.resolve();
      }
      const anim = animateEl(cursorEl, plan.keyframes, plan.durationMs);
      anim.onfinish = onArrive;
      for (const hook of extras) hook(plan);
      return new Promise((resolve) => setTimeout(resolve, plan.releaseMs));
    },
    placeCursor,
    lean(arrowEl) {
      return ({ points, durationMs }: TripPlan) => {
        const last = points.length - 1;
        if (last <= 0 || durationMs <= 0) return;
        const frames: Keyframe[] = points.map((_p, i) => {
          const prev = points[Math.max(i - 1, 0)]!;
          const next = points[Math.min(i + 1, last)]!;
          const speed =
            i === 0 || i === last
              ? 0
              : ((next.x - prev.x - (next.y - prev.y)) * Math.SQRT1_2 * last) / (2 * durationMs);
          return {
            transform: `rotate(${(TUNE.leanDeg * Math.tanh(speed / TUNE.leanAtPxPerMs)).toFixed(2)}deg)`
          };
        });
        animateEl(arrowEl, frames, durationMs);
      };
    }
  };
})();
