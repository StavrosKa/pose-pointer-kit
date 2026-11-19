// Every number the kit's logic uses, in one typed, frozen object, with a validator.
// The logic reads these values from here and writes no other literal for them, so a
// game can pass its own copy (`{ ...TUNING, dwellMs: 1200 }`) to a source or reducer.

export interface Tuning {
  // --- Landmark validity ---
  /** A landmark is valid only at or above this MediaPipe visibility. */
  minVisibility: number;

  // --- Mapping ---
  /** The smallest and the largest reach gain `makeMapping` is meant for. */
  reachGainMin: number;
  reachGainMax: number;

  // --- Dwell ---
  /** Default hit radius of a dwell target, in play-area heights, and its allowed range. */
  hitRadius: number;
  hitRadiusMin: number;
  hitRadiusMax: number;
  /** How long a pointer must stay on a target to select it. */
  dwellMs: number;
  /** How long the owning pointer may be outside the target before the hold is lost. */
  outsideWindowMs: number;
  /** How long the owning pointer may be invalid before the hold is lost. */
  invalidWindowMs: number;
  /** The largest time step a clock may hand to a reducer. */
  maxClockStepMs: number;

  // --- Camera ---
  /** One budget for the video metadata, play() and the model, from the moment the stream arrives. */
  modelLoadTimeoutMs: number;
  /** The most inferences per second. A ceiling, not a target. */
  maxInferenceHz: number;
  /** After this long with no new result, the camera source publishes one all-invalid frame. */
  staleFrameMs: number;
  /** The camera resolution asked for. */
  cameraWidth: number;
  cameraHeight: number;
}

/** The default values. Frozen, so a value changes here and never at runtime. */
export const TUNING: Readonly<Tuning> = Object.freeze<Tuning>({
  minVisibility: 0.5,
  reachGainMin: 1.0,
  reachGainMax: 1.6,
  hitRadius: 0.09,
  hitRadiusMin: 0.07,
  hitRadiusMax: 0.13,
  dwellMs: 1500,
  outsideWindowMs: 150,
  invalidWindowMs: 300,
  maxClockStepMs: 100,
  modelLoadTimeoutMs: 20000,
  maxInferenceHz: 20,
  staleFrameMs: 500,
  cameraWidth: 640,
  cameraHeight: 480,
});

/** One problem found by `validateTuning`. */
export interface TuningError {
  key: keyof Tuning;
  value: number;
  /** One readable line, e.g. "hitRadius = 0.2 is out of range [0.07, 0.13]". */
  message: string;
}

interface DeclaredRange {
  readonly min: number;
  readonly max: number;
  readonly int?: boolean;
}

// Inclusive ranges. They are sanity limits: times are at least 1 ms, values the logic
// divides by are above 0, and the upper bounds leave room for tuning.
const RANGES: { readonly [K in keyof Tuning]: DeclaredRange } = {
  minVisibility: { min: 0, max: 1 },
  reachGainMin: { min: 1.0, max: 1.6 },
  reachGainMax: { min: 1.0, max: 1.6 },
  hitRadius: { min: 0.07, max: 0.13 },
  hitRadiusMin: { min: 0.07, max: 0.13 },
  hitRadiusMax: { min: 0.07, max: 0.13 },
  dwellMs: { min: 1, max: 10000 },
  outsideWindowMs: { min: 1, max: 2000 },
  invalidWindowMs: { min: 1, max: 2000 },
  maxClockStepMs: { min: 1, max: 1000 },
  modelLoadTimeoutMs: { min: 1, max: 120000 },
  maxInferenceHz: { min: 1, max: 60 },
  staleFrameMs: { min: 1, max: 5000 },
  cameraWidth: { min: 1, max: 4096, int: true },
  cameraHeight: { min: 1, max: 4096, int: true },
};

const KEYS = Object.keys(RANGES) as (keyof Tuning)[];

/** NaN and infinite values are never in range. */
function inRange(value: number, range: DeclaredRange): boolean {
  return (
    Number.isFinite(value) &&
    value >= range.min &&
    value <= range.max &&
    (range.int !== true || Number.isInteger(value))
  );
}

/**
 * Checks every key against its range, then the relations between keys. Returns one
 * TuningError per problem; an empty array means valid. A relation is checked only when
 * both of its values passed their own range check, so a bad value is reported once.
 */
export function validateTuning(t: Tuning): TuningError[] {
  const errors: TuningError[] = [];
  const failed = new Set<keyof Tuning>();
  for (const key of KEYS) {
    const range = RANGES[key];
    const value = t[key];
    if (inRange(value, range)) continue;
    failed.add(key);
    const integers = range.int === true ? ' (integers only)' : '';
    errors.push({ key, value, message: `${key} = ${value} is out of range [${range.min}, ${range.max}]${integers}` });
  }
  const atMost = (a: keyof Tuning, b: keyof Tuning): void => {
    if (!failed.has(a) && !failed.has(b) && t[a] > t[b]) {
      errors.push({ key: a, value: t[a], message: `${a} = ${t[a]} must be at most ${b} = ${t[b]}` });
    }
  };
  atMost('reachGainMin', 'reachGainMax');
  atMost('hitRadiusMin', 'hitRadius');
  atMost('hitRadius', 'hitRadiusMax');
  return errors;
}

/** Joins the problems into one readable block, one line each. Empty when there are none. */
export function formatTuningErrors(errors: readonly TuningError[]): string {
  if (errors.length === 0) return '';
  return ['Tuning is invalid:', ...errors.map((error) => `- ${error.message}`)].join('\n');
}
