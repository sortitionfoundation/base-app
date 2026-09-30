/**
 * What the busy panel shows. groupselect reports only a few events per run
 * (once per round for DREAM/HERMES), so a plain bar would jump and then sit
 * frozen for tens of seconds. We show a segmented bar whose current segment
 * fills on time-based asymptotic easing: always moving, never reaching the
 * boundary until the real event arrives, then snapping.
 */
import type { RpcProgress } from "../rpc/protocol";

export const DEFAULT_TAU_MS = 4000;
/** The eased fill never reaches the segment boundary by itself. */
export const MAX_EASED = 0.95;

export function easedFill(elapsedMs: number, tauMs: number): number {
  if (elapsedMs <= 0) return 0;
  return Math.min(MAX_EASED, 1 - Math.exp(-elapsedMs / Math.max(1, tauMs)));
}

export interface ProgressView {
  /** Number of segments, or null for a single continuous bar. */
  segments: number | null;
  /** Fully completed segments (0..segments). */
  completed: number;
  /** Fill of the current segment / of the single bar, 0..1; null = indeterminate. */
  fill: number | null;
  caption: string;
  elapsedMs: number;
}

export interface TrackerOptions {
  /** "Round" in "Round 2 of 3". */
  stepLabel?: string;
  /** Caption per phase for events without steps ("preparing" -> "Preparing…"). */
  phaseCaptions?: Record<string, string>;
  /** Shown while a step runs: "optimising…". */
  stepActivity?: string;
  now?: () => number;
}

const capitalise = (s: string): string => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

export class ProgressTracker {
  private readonly started: number;
  private readonly now: () => number;
  private latest: RpcProgress | null = null;
  private stepStarted: number;
  private lastStepMs: number | null = null;
  private lastStep: number | null = null;

  constructor(private readonly opts: TrackerOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.started = this.now();
    this.stepStarted = this.started;
  }

  update(p: RpcProgress): void {
    const t = this.now();
    if (p.step !== null && p.steps !== null && p.step !== this.lastStep) {
      if (this.lastStep !== null) this.lastStepMs = t - this.stepStarted;
      this.stepStarted = t;
      this.lastStep = p.step;
    }
    this.latest = p;
  }

  view(): ProgressView {
    const t = this.now();
    const elapsedMs = t - this.started;
    const p = this.latest;
    if (!p) return { segments: null, completed: 0, fill: null, caption: "Starting…", elapsedMs };
    if (p.step !== null && p.steps !== null && p.steps > 0) {
      const label = this.opts.stepLabel ?? "Step";
      const activity = this.opts.stepActivity ?? "working…";
      return {
        segments: p.steps,
        completed: Math.max(0, Math.min(p.steps, p.step - 1)),
        fill: easedFill(t - this.stepStarted, this.lastStepMs ?? DEFAULT_TAU_MS),
        caption: `${label} ${p.step} of ${p.steps} — ${activity}`,
        elapsedMs,
      };
    }
    const caption = p.detail ?? this.opts.phaseCaptions?.[p.phase] ?? `${capitalise(p.phase)}…`;
    return { segments: null, completed: 0, fill: p.fraction, caption, elapsedMs };
  }
}

export function formatElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
