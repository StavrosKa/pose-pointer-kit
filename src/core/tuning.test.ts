import { describe, expect, it } from 'vitest';
import { formatTuningErrors, TUNING, validateTuning } from './tuning';

describe('tuning', () => {
  it('the shipped values are valid', () => {
    expect(validateTuning(TUNING)).toEqual([]);
    expect(formatTuningErrors([])).toBe('');
  });

  it('is frozen', () => {
    expect(Object.isFrozen(TUNING)).toBe(true);
  });

  it('reports a value out of range, NaN and a non-integer', () => {
    const errors = validateTuning({ ...TUNING, hitRadius: 0.2, dwellMs: Number.NaN, cameraWidth: 640.5 });
    expect(errors.map((e) => e.key)).toEqual(['hitRadius', 'dwellMs', 'cameraWidth']);
    expect(errors[0]?.message).toBe('hitRadius = 0.2 is out of range [0.07, 0.13]');
    expect(errors[2]?.message).toContain('(integers only)');
  });

  it('reports a broken relation, and not for a value already out of range', () => {
    expect(validateTuning({ ...TUNING, hitRadiusMin: 0.1, hitRadius: 0.08 }).map((e) => e.message)).toEqual([
      'hitRadiusMin = 0.1 must be at most hitRadius = 0.08',
    ]);
    expect(validateTuning({ ...TUNING, reachGainMin: 2 }).map((e) => e.key)).toEqual(['reachGainMin']);
  });

  it('formats one line per problem', () => {
    const text = formatTuningErrors(validateTuning({ ...TUNING, maxInferenceHz: 0 }));
    expect(text).toBe('Tuning is invalid:\n- maxInferenceHz = 0 is out of range [1, 60]');
  });
});
