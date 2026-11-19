// The one input contract. Camera, pointer and trace
// sources all implement it, and code that consumes frames uses only these members,
// so it cannot tell the sources apart. It is IO, so it lives here and not
// in the pure core.
import type { PoseFrame } from '../core';

/** The one outcome a start attempt reports. */
export type StartOutcome = 'ready' | 'denied' | 'no-camera' | 'model-failed';

export interface PoseSource {
  /** Begin producing frames. Resolves with exactly one outcome. */
  start(): Promise<StartOutcome>;
  /**
   * The newest frame, or null before the first one. Never a queue: a slow consumer
   * sees only the latest frame, older frames are dropped.
   */
  latest(): PoseFrame | null;
  /** Release every resource. Safe to call more than once; later calls do nothing. */
  dispose(): void;
}
