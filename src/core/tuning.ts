// Every number the kit's logic uses, in one typed, frozen object, with a validator.
// The logic reads these values from here and writes no other literal for them, so a
// game can pass its own copy (`{ ...TUNING, dwellMs: 1200 }`) to a source or reducer.
//
// "tune" marks a starting value meant to be adjusted with a real camera; "rule" marks a
// value the logic's behaviour was designed around, to change only with care.

export interface Tuning {
  // --- Landmark validity & One Euro filter ---
  /** A landmark is valid only at or above this MediaPipe visibility. tune */
  minVisibility: number;
  /** One Euro filter: cutoff at rest, speed coefficient, derivative cutoff. tune */
  oneEuroMinCutoffHz: number;
  oneEuroBeta: number;
  oneEuroDCutoffHz: number;

  // --- Mapping & reach gain ---
  /** The range of the reach gain that calibration computes. tune */
  reachGainMin: number;
  reachGainMax: number;
  /** The share of the play area a player's comfortable reach should span after the gain. tune */
  reachGainSpanTarget: number;
  /** Mouse mode: how strongly the synthetic head follows the pointer. tune */
  simulatedHeadStrength: number;

  // --- Head view ---
  /** Head offsets below this are ignored; above headClamp they are clamped. tune */
  headDeadZone: number;
  headClamp: number;
  /** Smoothing time constant of the head offset. tune */
  headSmoothingTauMs: number;
  /** How long the head view eases back to the centre when the head is lost. rule */
  headEaseToCentreMs: number;

  // --- Calibration ---
  /** Calibration length: nominal, earliest end, hard cap. tune */
  calibNominalMs: number;
  calibEarliestMs: number;
  calibCapMs: number;
  /** A quiet spell this long after the earliest end ends calibration early. tune */
  calibEarlyQuietMs: number;
  /** How long face and shoulders must stay in view to take the neutral head. rule */
  calmHoldMs: number;
  /** After this long without a neutral head, "skip head view" is offered. rule */
  skipHeadViewAfterMs: number;
  /** With no valid wrist for this long, the hand hint shows. tune */
  calibHandHintMs: number;
  /** The comfort grid over camera space, and the samples a cell needs to count. 16 x 12 lets cells fill at about 7 inferences a second. tune */
  gridCols: number;
  gridRows: number;
  cellValidSamples: number;

  // --- Dwell & tracking ---
  /** Default hit radius of a dwell target, in play-area heights, and its allowed range. tune */
  hitRadius: number;
  hitRadiusMin: number;
  hitRadiusMax: number;
  /** How long a pointer must stay on a target to select it. tune */
  dwellMs: number;
  /** How long the owning pointer may be outside the target before the hold is lost. rule */
  outsideWindowMs: number;
  /** How long the owning pointer may be invalid before the hold is lost. rule */
  invalidWindowMs: number;
  /** The largest time step a clock may hand to a reducer. rule */
  maxClockStepMs: number;
  /** With only one of two active wrists valid for this long, the one-wrist hint shows. rule */
  oneWristHintMs: number;
  /** Tracking lost this long starts a hold (time stops); this long shows the overlay. rule */
  trackingHoldAfterMs: number;
  trackingOverlayAfterMs: number;
  /** Tracking back for this long ends the hold. tune */
  trackingResumeMs: number;

  // --- Camera ---
  /** One budget for the video metadata, play() and the model, from the moment the stream arrives. tune */
  modelLoadTimeoutMs: number;
  /** The most inferences per second. A ceiling, not a target. tune */
  maxInferenceHz: number;
  /** After this long with no new result, the camera source publishes one all-invalid frame. tune */
  staleFrameMs: number;
  /** The camera resolution asked for. rule */
  cameraWidth: number;
  cameraHeight: number;
}

/** The default values. Frozen, so a value changes here and never at runtime. */
export const TUNING: Readonly<Tuning> = Object.freeze<Tuning>({
  minVisibility: 0.5,
  oneEuroMinCutoffHz: 1.2,
  // Positions are 0..1, not pixels: the usual 0.007 per pixel at 640 px is about 4.5 here.
  oneEuroBeta: 1.5,
  oneEuroDCutoffHz: 1.0,

  reachGainMin: 1.0,
  reachGainMax: 1.6,
  reachGainSpanTarget: 0.6,
  simulatedHeadStrength: 0.3,

  headDeadZone: 0.05,
  headClamp: 0.25,
  headSmoothingTauMs: 120,
  headEaseToCentreMs: 500,

  calibNominalMs: 20000,
  calibEarliestMs: 12000,
  calibCapMs: 30000,
  calibEarlyQuietMs: 2000,
  calmHoldMs: 2000,
  skipHeadViewAfterMs: 5000,
  calibHandHintMs: 1000,
  gridCols: 16,
  gridRows: 12,
  cellValidSamples: 4,

  hitRadius: 0.09,
  hitRadiusMin: 0.07,
  hitRadiusMax: 0.13,
  dwellMs: 1500,
  outsideWindowMs: 150,
  invalidWindowMs: 300,
  maxClockStepMs: 100,
  oneWristHintMs: 1000,
  trackingHoldAfterMs: 300,
  trackingOverlayAfterMs: 1000,
  trackingResumeMs: 1000,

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

// Inclusive ranges. The hit radius and reach gain ranges are design limits; elsewhere the
// bounds are sanity limits: times are at least 1 ms, values the logic divides by are
// above 0, and the upper bounds leave room for tuning.
const RANGES: { readonly [K in keyof Tuning]: DeclaredRange } = {
  minVisibility: { min: 0, max: 1 },
  oneEuroMinCutoffHz: { min: 0.0001, max: 10 },
  oneEuroBeta: { min: 0, max: 10 },
  oneEuroDCutoffHz: { min: 0.0001, max: 10 },

  reachGainMin: { min: 1.0, max: 1.6 },
  reachGainMax: { min: 1.0, max: 1.6 },
  reachGainSpanTarget: { min: 0.0001, max: 2 },
  simulatedHeadStrength: { min: 0, max: 1 },

  headDeadZone: { min: 0, max: 2 },
  headClamp: { min: 0.0001, max: 2 },
  headSmoothingTauMs: { min: 1, max: 2000 },
  headEaseToCentreMs: { min: 1, max: 5000 },

  calibNominalMs: { min: 1, max: 120000 },
  calibEarliestMs: { min: 1, max: 120000 },
  calibCapMs: { min: 1, max: 120000 },
  calibEarlyQuietMs: { min: 1, max: 30000 },
  calmHoldMs: { min: 1, max: 10000 },
  skipHeadViewAfterMs: { min: 1, max: 30000 },
  calibHandHintMs: { min: 1, max: 10000 },
  gridCols: { min: 1, max: 256, int: true },
  gridRows: { min: 1, max: 256, int: true },
  cellValidSamples: { min: 1, max: 1000, int: true },

  hitRadius: { min: 0.07, max: 0.13 },
  hitRadiusMin: { min: 0.07, max: 0.13 },
  hitRadiusMax: { min: 0.07, max: 0.13 },
  dwellMs: { min: 1, max: 10000 },
  outsideWindowMs: { min: 1, max: 2000 },
  invalidWindowMs: { min: 1, max: 2000 },
  maxClockStepMs: { min: 1, max: 1000 },
  oneWristHintMs: { min: 1, max: 10000 },
  trackingHoldAfterMs: { min: 1, max: 10000 },
  trackingOverlayAfterMs: { min: 1, max: 10000 },
  trackingResumeMs: { min: 1, max: 10000 },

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
  const passed = (a: keyof Tuning, b: keyof Tuning): boolean => !failed.has(a) && !failed.has(b);
  const atMost = (a: keyof Tuning, b: keyof Tuning): void => {
    if (passed(a, b) && t[a] > t[b]) {
      errors.push({ key: a, value: t[a], message: `${a} = ${t[a]} must be at most ${b} = ${t[b]}` });
    }
  };
  atMost('calibEarliestMs', 'calibNominalMs');
  atMost('calibNominalMs', 'calibCapMs');
  atMost('reachGainMin', 'reachGainMax');
  atMost('hitRadiusMin', 'hitRadius');
  atMost('hitRadius', 'hitRadiusMax');
  if (passed('headDeadZone', 'headClamp') && t.headDeadZone >= t.headClamp) {
    errors.push({
      key: 'headDeadZone',
      value: t.headDeadZone,
      message: `headDeadZone = ${t.headDeadZone} must be less than headClamp = ${t.headClamp}`,
    });
  }
  atMost('trackingHoldAfterMs', 'trackingOverlayAfterMs');
  return errors;
}

/** Joins the problems into one readable block, one line each. Empty when there are none. */
export function formatTuningErrors(errors: readonly TuningError[]): string {
  if (errors.length === 0) return '';
  return ['Tuning is invalid:', ...errors.map((error) => `- ${error.message}`)].join('\n');
}
