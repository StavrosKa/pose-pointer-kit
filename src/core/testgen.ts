// fast-check generators for the core property tests. Test code only: reached by
// relative import, never exported from the package. Generator ranges are test
// parameters, not tuning values.
import fc from 'fast-check';
import type { HitArea, PointerInput } from './dwell';
import type { Vec2, WristId } from './frame';
import { clamp } from './geometry';
import type { MappingParams } from './mapping';
import { TUNING } from './tuning';


/** A camera-space coordinate, 0..1 with both edges: where a valid landmark lies. */
export function genUnit(): fc.Arbitrary<number> {
  return genSpread(0, UNIT_EXTENT);
}

export const ASPECT_MIN = 1.0;
export const ASPECT_MAX = 2.4;

/**
 * How far outside its space a point from genVec2Camera or genVec2Screen can lie, on
 * each axis. With 1, camera points lie in -1..2 on both axes, and screen points in
 * -1..A + 1 on x and -1..2 on y. A test parameter, not a tuning value. It is finite,
 * so no point holds NaN or an infinity.
 */
export const OUTSIDE_MARGIN = 1;

/** Camera space is 0..1 on each axis, and screen space is 0..1 on y. Geometry, not a tuning value. */
const UNIT_EXTENT = 1;

/** A number in lo..hi, with lo and hi themselves drawn often. */
export function genClosed(lo: number, hi: number): fc.Arbitrary<number> {
  return genSpread(lo, hi);
}

/**
 * A coordinate on an axis of a space that spans 0..extent: inside it, with both edges
 * drawn often, or anywhere from OUTSIDE_MARGIN below it to OUTSIDE_MARGIN above it.
 */
export function genAxis(extent: number): fc.Arbitrary<number> {
  return fc.oneof(genClosed(0, extent), genSpread(-OUTSIDE_MARGIN, extent + OUTSIDE_MARGIN));
}

/**
 * Mapping parameters: A and a in ASPECT_MIN..ASPECT_MAX, the gain in
 * reachGainMin..reachGainMax, and the centre inside the play area [0, A] x [0, 1].
 * Every range includes its ends, and the ends are drawn often. In some samples a
 * equals A exactly, so A > a, A < a and A = a all occur.
 */
export function genMappingParams(): fc.Arbitrary<MappingParams> {
  const aspect = genClosed(ASPECT_MIN, ASPECT_MAX);
  return fc
    .record({
      playAspect: aspect,
      // undefined stands for a frame aspect equal to the play aspect.
      frameAspect: fc.option(aspect, { nil: undefined }),
      gain: genClosed(TUNING.reachGainMin, TUNING.reachGainMax),
      // The centre as fractions of the play area's width and height. A fraction of
      // exactly 1 gives exactly A, and no fraction gives more than A.
      centre: fc.record({ x: genUnit(), y: genUnit() }),
    })
    .map(({ playAspect, frameAspect, gain, centre }) => ({
      playAspect,
      frameAspect: frameAspect ?? playAspect,
      gain,
      centre: { x: centre.x * playAspect, y: centre.y },
    }));
}

/**
 * A camera-space point. Each coordinate lies in the frame, 0..1 with both
 * edges, or outside it within OUTSIDE_MARGIN. So points occur inside the frame,
 * outside it on one axis, and outside it on both. Never NaN or infinite.
 */
export function genVec2Camera(): fc.Arbitrary<Vec2> {
  return fc.record({ x: genAxis(UNIT_EXTENT), y: genAxis(UNIT_EXTENT) });
}

/**
 * A screen-space point for the play aspect A. Each coordinate lies in the
 * play area [0, A] x [0, 1], with every edge, or outside it within OUTSIDE_MARGIN.
 * Never NaN or infinite.
 */
export function genVec2Screen(playAspect: number): fc.Arbitrary<Vec2> {
  return fc.record({ x: genAxis(playAspect), y: genAxis(UNIT_EXTENT) });
}

/**
 * How many steps genEven divides its range into: Number.MAX_SAFE_INTEGER, finer than the
 * spacing of doubles in any range these generators use. A test parameter.
 */
const EVEN_STEPS = Number.MAX_SAFE_INTEGER;

/**
 * How near an end genSpread's near-end draws lie, as a share of the range's width: 2^-20,
 * about 1e-6. A test parameter.
 */
export const NEAR_END_SHARE = 2 ** -20;

/**
 * A number spread evenly over lo..hi, both included: k / EVEN_STEPS of the way from lo to
 * hi, for a whole k drawn with fc.noBias. Without it fast-check favours small k, and so
 * values near lo. Exactly lo at k = 0 and exactly hi at k = EVEN_STEPS.
 */
function genEven(lo: number, hi: number): fc.Arbitrary<number> {
  return fc.noBias(fc.integer({ min: 0, max: EVEN_STEPS })).map((k) => {
    const t = k / EVEN_STEPS;
    return clamp(lo * (1 - t) + hi * t, lo, hi);
  });
}

/** A number within (hi - lo) * NEAR_END_SHARE of lo or of hi, inside lo..hi; often the end itself. */
function genNearEnd(lo: number, hi: number): fc.Arbitrary<number> {
  const width = (hi - lo) * NEAR_END_SHARE;
  return fc
    .tuple(fc.boolean(), fc.double({ min: 0, max: width, noNaN: true }))
    .map(([nearHi, offset]) => (nearHi ? hi - offset : lo + offset));
}

/**
 * A number in lo..hi, both included, that covers the whole range: lo or hi exactly
 * (weight 1), a number spread evenly between them (weight 3), or one within
 * NEAR_END_SHARE of the range's width from an end (weight 1).
 *
 * Use this, not fc.double, for a number in a range. fc.double spreads its draws evenly
 * over bit patterns, not values, so a range that starts at 0 is dominated by tiny numbers:
 * over 0..1 about 91% of its draws lie below 1e-6, and the middle half of the range is
 * almost never drawn (seed 42, 1000 samples). Within one binade, such as 1..1.6, its draws
 * are even. The fc.double left in this file draws numbers that have no range: genDt's
 * any-double branch and the positions of invalid landmarks.
 */
export function genSpread(lo: number, hi: number): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.constantFrom(lo, hi), weight: 1 },
    { arbitrary: genEven(lo, hi), weight: 3 },
    { arbitrary: genNearEnd(lo, hi), weight: 1 },
  );
}

/** The most targets in a dwell run. A test parameter. */
export const DWELL_TARGETS_MAX = 3;
/** The shortest and the longest dwell run, in steps. A test parameter. */
export const DWELL_STEPS_MIN = 24;
export const DWELL_STEPS_MAX = 160;
/** How many activation ids a target draws from, so that an id can come back (A, B, A). A test parameter. */
export const DWELL_ACTIVATIONS = 3;
/** The most segments in a supply timeline or in a path. A test parameter. */
export const DWELL_SEGMENTS_MAX = 8;
/** How far from the centre of a target a pointer can lie, in hit radii. A test parameter. */
export const DWELL_FAR = 3;
/** How far the centre of a hit area moves between two supply segments, on each axis. A test parameter. */
export const DWELL_SHIFT_MAX = 0.02;
/** How far apart the targets' centres can lie, in the largest hit radius. A test parameter. */
export const DWELL_CLUSTER = 3;
/** "Clearly inside" and "clearly outside", in hit radii, for the paths that must not touch the circle. A test parameter. */
export const DWELL_CLEAR_IN = 0.8;
export const DWELL_CLEAR_OUT = 1.2;
/** The most steps before the owner of genTwoPointerInterleaving is first inside. A test parameter. */
export const DWELL_APPROACH_MAX = 6;
/** A full turn, for the angles of the pointer paths. Geometry, not a tuning value. */
const FULL_TURN = 2 * Math.PI;

/** One step of a dwell run: what stepDwell is given. */
export interface DwellStepCase {
  readonly dt: number;
  readonly pointers: readonly PointerInput[];
  readonly hitAreas: readonly HitArea[];
}

/** A target's own geometry, where its pointers are placed in a step in which it is not supplied. */
export interface DwellTargetBase {
  readonly targetId: string;
  readonly centre: Vec2;
  readonly radius: number;
}

/** The targets of a dwell run and the hit areas supplied in each step. */
export interface DwellWorld {
  readonly bases: readonly DwellTargetBase[];
  readonly areas: readonly (readonly HitArea[])[];
}

/** One step of a pointer path: its validity and its position, which an invalid pointer carries too. */
export interface DwellPathPoint {
  readonly valid: boolean;
  readonly pos: Vec2;
}

/** The longest short and medium segment and the longest long one, in steps, and the shortest long one. Test parameters. */
export const DWELL_SHORT_RUN_MAX = 5;
export const DWELL_MEDIUM_RUN_MAX = 40;
export const DWELL_LONG_RUN_MIN = 30;
export const DWELL_LONG_RUN_MAX = 90;

/** The length of a segment in steps: short stints, medium ones and long rests. */
function genRunLength(): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.integer({ min: 1, max: DWELL_SHORT_RUN_MAX }), weight: 1 },
    { arbitrary: fc.integer({ min: DWELL_SHORT_RUN_MAX + 1, max: DWELL_MEDIUM_RUN_MAX }), weight: 3 },
    { arbitrary: fc.integer({ min: DWELL_LONG_RUN_MIN, max: DWELL_LONG_RUN_MAX }), weight: 2 },
  );
}

/** Each segment repeated for its `steps`, as `count` segments: the last one goes on if they run out. */
function expandSegments<T extends { readonly steps: number }>(segments: readonly T[], count: number): T[] {
  const out: T[] = [];
  for (const segment of segments) {
    for (let i = 0; i < segment.steps && out.length < count; i++) out.push(segment);
  }
  const last = segments[segments.length - 1];
  while (out.length < count && last !== undefined) out.push(last);
  return out;
}

/** One stretch of the supply of a target: present or not, under one activation id, with one radius and a shift of its centre. */
interface SupplySegment {
  readonly present: boolean;
  readonly activation: number;
  readonly radius: number;
  readonly shift: Vec2;
  readonly steps: number;
}

function genSupply(): fc.Arbitrary<SupplySegment> {
  return fc.record(
    {
      present: fc.oneof(
        { arbitrary: fc.constant(true), weight: 3 },
        { arbitrary: fc.constant(false), weight: 1 },
      ),
      activation: fc.integer({ min: 0, max: DWELL_ACTIVATIONS - 1 }),
      radius: genSpread(TUNING.hitRadiusMin, TUNING.hitRadiusMax),
      shift: fc.record(
        { x: genSpread(-DWELL_SHIFT_MAX, DWELL_SHIFT_MAX), y: genSpread(-DWELL_SHIFT_MAX, DWELL_SHIFT_MAX) },
        { noNullPrototype: true },
      ),
      steps: genRunLength(),
    },
    { noNullPrototype: true },
  );
}

/**
 * The hit areas of a dwell run of `steps` steps: 1 to
 * DWELL_TARGETS_MAX targets t0, t1, ... whose centres lie within DWELL_CLUSTER largest radii of
 * the first, so that they often overlap. Each target has a timeline of up to DWELL_SEGMENTS_MAX
 * stretches: present or removed, under one of DWELL_ACTIVATIONS activation ids, so that an id changes
 * and can come back, with a radius in hitRadiusMin..hitRadiusMax and a centre moved by up to
 * DWELL_SHIFT_MAX, so that the radius and the centre also change under the same activation id.
 * Every number comes from genSpread.
 */
export function genHitAreas(steps: number): fc.Arbitrary<DwellWorld> {
  const target = fc.record(
    {
      distance: genSpread(0, DWELL_CLUSTER * TUNING.hitRadiusMax),
      angle: genSpread(0, FULL_TURN),
      radius: genSpread(TUNING.hitRadiusMin, TUNING.hitRadiusMax),
      supplies: fc.array(genSupply(), { minLength: 1, maxLength: DWELL_SEGMENTS_MAX, size: 'max' }),
    },
    { noNullPrototype: true },
  );
  return fc
    .record(
      {
        origin: fc.record(
          { x: genSpread(0, ASPECT_MAX), y: genSpread(0, UNIT_EXTENT) },
          { noNullPrototype: true },
        ),
        targets: fc.array(target, { minLength: 1, maxLength: DWELL_TARGETS_MAX, size: 'max' }),
      },
      { noNullPrototype: true },
    )
    .map(({ origin, targets }) => {
      const bases: DwellTargetBase[] = targets.map((t, j) => ({
        targetId: `t${j}`,
        centre:
          j === 0
            ? origin
            : { x: origin.x + t.distance * Math.cos(t.angle), y: origin.y + t.distance * Math.sin(t.angle) },
        radius: t.radius,
      }));
      const timelines = targets.map((t) => expandSegments(t.supplies, steps));
      const areas: HitArea[][] = [];
      for (let step = 0; step < steps; step++) {
        const supplied: HitArea[] = [];
        bases.forEach((base, j) => {
          const segment = timelines[j]?.[step];
          if (segment === undefined || !segment.present) return;
          supplied.push({
            targetId: base.targetId,
            activationId: `a${segment.activation}`,
            centre: { x: base.centre.x + segment.shift.x, y: base.centre.y + segment.shift.y },
            radius: segment.radius,
          });
        });
        areas.push(supplied);
      }
      return { bases, areas };
    });
}

/** What a stretch of a path does: valid and inside the target's circle, valid and outside it, or invalid (anywhere). */
export type DwellPathMode = 'inside' | 'outside' | 'invalid';

/** One stretch of a path, relative to one target. */
interface PathSegment {
  readonly mode: DwellPathMode;
  /** The target the pointer lies relative to, modulo the number of targets. */
  readonly target: number;
  /** A draw in 0..1 that sets the distance from the centre inside the range of the mode. */
  readonly unit: number;
  readonly angle: number;
  readonly steps: number;
}

function genPathSegment(): fc.Arbitrary<PathSegment> {
  return fc.record(
    {
      mode: fc.oneof(
        { arbitrary: fc.constant<DwellPathMode>('inside'), weight: 3 },
        { arbitrary: fc.constant<DwellPathMode>('outside'), weight: 2 },
        { arbitrary: fc.constant<DwellPathMode>('invalid'), weight: 1 },
      ),
      target: fc.integer({ min: 0, max: DWELL_TARGETS_MAX - 1 }),
      unit: genUnit(),
      angle: genSpread(0, FULL_TURN),
      steps: genRunLength(),
    },
    { noNullPrototype: true },
  );
}

/** The distance from a centre, in hit radii: inside 0..1, outside 1..DWELL_FAR, invalid 0..DWELL_FAR. */
function factorOf(mode: DwellPathMode, unit: number): number {
  if (mode === 'inside') return unit;
  if (mode === 'outside') return 1 + unit * (DWELL_FAR - 1);
  return unit * DWELL_FAR;
}

/**
 * The point at `factor` hit radii from the centre of target `target` (modulo their number) in the
 * given direction, measured on the hit area supplied in that step, or on the target's own geometry
 * when it is not supplied. An invalid point has a position like any other.
 */
function pointAt(world: DwellWorld, step: number, target: number, mode: DwellPathMode, factor: number, angle: number): DwellPathPoint {
  const base = world.bases[target % world.bases.length] as DwellTargetBase;
  const anchor = world.areas[step]?.find((a) => a.targetId === base.targetId) ?? base;
  return {
    valid: mode !== 'invalid',
    pos: {
      x: anchor.centre.x + factor * anchor.radius * Math.cos(angle),
      y: anchor.centre.y + factor * anchor.radius * Math.sin(angle),
    },
  };
}

/** The points of steps from..to - 1 of a path made of `segments`. */
function pathFrom(segments: readonly PathSegment[], world: DwellWorld, from: number, to: number): DwellPathPoint[] {
  return expandSegments(segments, to - from).map((s, i) =>
    pointAt(world, from + i, s.target, s.mode, factorOf(s.mode, s.unit), s.angle),
  );
}

/**
 * One pointer's path over the steps of `world`: up to DWELL_SEGMENTS_MAX
 * stretches, each valid and inside, valid and outside, or invalid, relative to one target, at a fixed
 * distance and direction from its centre, so that the pointer enters, leaves, crosses and rests on
 * targets, and the circles overlap. An invalid pointer lies anywhere, often inside a circle.
 */
export function genTargetPath(world: DwellWorld): fc.Arbitrary<readonly DwellPathPoint[]> {
  return fc
    .array(genPathSegment(), { minLength: 1, maxLength: DWELL_SEGMENTS_MAX, size: 'max' })
    .map((segments) => pathFrom(segments, world, 0, world.areas.length));
}

/**
 * The deltas of `count` steps: each from genSpread over 0..maxClockStepMs, or every one
 * maxClockStepMs, or every one half of it. The last two make sums come out exactly on the windows
 * and on dwellMs, which a spread alone rarely does.
 */
function genDeltas(count: number): fc.Arbitrary<readonly number[]> {
  const max = TUNING.maxClockStepMs;
  return fc.oneof(
    { arbitrary: fc.array(genSpread(0, max), { minLength: count, maxLength: count }), weight: 3 },
    { arbitrary: fc.constant(Array.from({ length: count }, () => max)), weight: 1 },
    { arbitrary: fc.constant(Array.from({ length: count }, () => max / 2)), weight: 1 },
  );
}

/** The pointer a path point stands for. An invalid one carries its position too, which the reducer must never read. */
function pointerFor(wrist: WristId, point: DwellPathPoint): PointerInput {
  return point.valid
    ? { wrist, valid: true, pos: point.pos }
    : ({ wrist, valid: false, pos: point.pos } as PointerInput);
}

/**
 * A run of dwell steps: DWELL_STEPS_MIN to DWELL_STEPS_MAX steps with
 * the hit areas of genHitAreas, the right wrist, the left wrist or both, each on its own path from
 * genTargetPath, and the deltas of genDeltas.
 */
export function genDwellRun(): fc.Arbitrary<readonly DwellStepCase[]> {
  return fc.integer({ min: DWELL_STEPS_MIN, max: DWELL_STEPS_MAX }).chain((count) =>
    genHitAreas(count).chain((world) =>
      fc
        .record(
          {
            wrists: fc.constantFrom<readonly WristId[]>(['right'], ['left'], ['left', 'right']),
            left: genTargetPath(world),
            right: genTargetPath(world),
            dts: genDeltas(count),
          },
          { noNullPrototype: true },
        )
        .map(({ wrists, left, right, dts }) =>
          world.areas.map((hitAreas, i) => ({
            dt: dts[i] ?? 0,
            pointers: wrists.flatMap((wrist) => {
              const point = (wrist === 'left' ? left : right)[i];
              return point === undefined ? [] : [pointerFor(wrist, point)];
            }),
            hitAreas,
          })),
        ),
    ),
  );
}

/** A world of one target, t0, supplied in every step with the same hit area. */
function genStaticWorld(count: number): fc.Arbitrary<DwellWorld> {
  return fc
    .record(
      {
        x: genSpread(0, ASPECT_MAX),
        y: genSpread(0, UNIT_EXTENT),
        radius: genSpread(TUNING.hitRadiusMin, TUNING.hitRadiusMax),
      },
      { noNullPrototype: true },
    )
    .map(({ x, y, radius }) => {
      const area: HitArea = { targetId: 't0', activationId: 'a0', centre: { x, y }, radius };
      return {
        bases: [{ targetId: 't0', centre: area.centre, radius }],
        areas: Array.from({ length: count }, () => [area]),
      };
    });
}

/** A point of step `step` that is not valid and inside the first target: invalid anywhere, or valid clearly outside. */
function genBlockedPoint(world: DwellWorld, step: number): fc.Arbitrary<DwellPathPoint> {
  const spot = fc.record({ unit: genUnit(), angle: genSpread(0, FULL_TURN) }, { noNullPrototype: true });
  return fc.oneof(
    spot.map(({ unit, angle }) => pointAt(world, step, 0, 'invalid', factorOf('invalid', unit), angle)),
    spot.map(({ unit, angle }) =>
      pointAt(world, step, 0, 'outside', DWELL_CLEAR_OUT + unit * (DWELL_FAR - DWELL_CLEAR_OUT), angle),
    ),
  );
}

/** The blocked points of steps 0..count - 1. */
function genBlockedPrefix(world: DwellWorld, count: number): fc.Arbitrary<DwellPathPoint[]> {
  return fc.tuple(...Array.from({ length: count }, (_, step) => genBlockedPoint(world, step)));
}

/** Two pointers on one target for the ownership property. */
export interface TwoPointerCase {
  /** The pointer that is first valid and inside the target. */
  readonly owner: WristId;
  /** The step in which the owner is first inside, and so acquires the target. */
  readonly acquireAt: number;
  readonly steps: readonly DwellStepCase[];
  /** The same steps, with the other pointer's path replaced by another one. */
  readonly replaced: readonly DwellStepCase[];
}

/**
 * Two pointers on one target: the owner is clearly outside or
 * invalid for 0..DWELL_APPROACH_MAX steps and then clearly inside, and goes on with any path. The
 * other pointer is clearly outside or invalid for as long, and the step in which the owner arrives,
 * and goes on with any path, so that it is inside, nearer the centre, outside and invalid at times.
 * `replaced` has the same steps with another such path for the other pointer. The owner's path, the
 * hit area and the deltas are the same in both.
 */
export function genTwoPointerInterleaving(): fc.Arbitrary<TwoPointerCase> {
  return fc
    .record(
      {
        owner: fc.constantFrom<WristId>('left', 'right'),
        approach: fc.integer({ min: 0, max: DWELL_APPROACH_MAX }),
        rest: fc.integer({ min: DWELL_STEPS_MIN, max: DWELL_STEPS_MAX }),
      },
      { noNullPrototype: true },
    )
    .chain(({ owner, approach, rest }) => {
      const count = approach + 1 + rest;
      const segments = fc.array(genPathSegment(), { minLength: 1, maxLength: DWELL_SEGMENTS_MAX, size: 'max' });
      return genStaticWorld(count).chain((world) =>
        fc
          .record(
            {
              ownerApproach: genBlockedPrefix(world, approach),
              arrival: fc.record({ unit: genUnit(), angle: genSpread(0, FULL_TURN) }, { noNullPrototype: true }),
              ownerRest: segments,
              otherBlocked: genBlockedPrefix(world, approach + 1),
              otherRest: segments,
              replacedBlocked: genBlockedPrefix(world, approach + 1),
              replacedRest: segments,
              dts: genDeltas(count),
            },
            { noNullPrototype: true },
          )
          .map((draw) => {
            const arrival = pointAt(world, approach, 0, 'inside', DWELL_CLEAR_IN * draw.arrival.unit, draw.arrival.angle);
            const ownerPath = [...draw.ownerApproach, arrival, ...pathFrom(draw.ownerRest, world, approach + 1, count)];
            const otherPath = [...draw.otherBlocked, ...pathFrom(draw.otherRest, world, approach + 1, count)];
            const replacedPath = [...draw.replacedBlocked, ...pathFrom(draw.replacedRest, world, approach + 1, count)];
            const other: WristId = owner === 'left' ? 'right' : 'left';
            const build = (otherSide: readonly DwellPathPoint[]): DwellStepCase[] =>
              world.areas.map((hitAreas, i) => {
                const mine = ownerPath[i];
                const theirs = otherSide[i];
                const pointers: PointerInput[] = [];
                for (const wrist of ['left', 'right'] as const) {
                  const point = wrist === owner ? mine : wrist === other ? theirs : undefined;
                  if (point !== undefined) pointers.push(pointerFor(wrist, point));
                }
                return { dt: draw.dts[i] ?? 0, pointers, hitAreas };
              });
            return { owner, acquireAt: approach, steps: build(otherPath), replaced: build(replacedPath) };
          }),
      );
    });
}

/** The fewest and the most cycles in a genReselectRun. A test parameter. */
export const RESELECT_CYCLES_MIN = 3;
export const RESELECT_CYCLES_MAX = 6;
/** The most steps a cycle rests beyond the one that selects, and the most steps it spends away. A test parameter. */
export const RESELECT_EXTRA_MAX = 3;
export const RESELECT_AWAY_MAX = 3;

/** How a cycle of genReselectRun ends: the pointer goes valid and outside, goes invalid, stays inside, or stays inside while the target is not supplied. */
type ReselectLeave = 'outside' | 'invalid' | 'stay' | 'removed';

/**
 * A pointer that selects one target again and again:
 * RESELECT_CYCLES_MIN to RESELECT_CYCLES_MAX cycles. In each the right wrist rests inside for
 * the dwell time under one of DWELL_ACTIVATIONS activation ids (so an id repeats, or comes back
 * after another one), with steps of maxClockStepMs or half of it, and then goes valid and
 * outside, goes invalid (with its position still at the centre), stays inside, or goes outside
 * while the target is not supplied, for up to RESELECT_AWAY_MAX steps. So the target is selected,
 * left or not left, and offered again under another id, which can be an id that has been used.
 * Sometimes the left wrist is there too, inside, outside or invalid throughout, so that it is
 * latched along with the right one, or is not.
 */
export function genReselectRun(): fc.Arbitrary<readonly DwellStepCase[]> {
  const cycle = fc.record(
    {
      activation: fc.integer({ min: 0, max: DWELL_ACTIVATIONS - 1 }),
      extra: fc.integer({ min: 0, max: RESELECT_EXTRA_MAX }),
      leave: fc.oneof(
        { arbitrary: fc.constant<ReselectLeave>('outside'), weight: 2 },
        { arbitrary: fc.constant<ReselectLeave>('invalid'), weight: 1 },
        { arbitrary: fc.constant<ReselectLeave>('stay'), weight: 1 },
        { arbitrary: fc.constant<ReselectLeave>('removed'), weight: 1 },
      ),
      away: fc.integer({ min: 1, max: RESELECT_AWAY_MAX }),
    },
    { noNullPrototype: true },
  );
  return fc
    .record(
      {
        x: genSpread(0, ASPECT_MAX),
        y: genSpread(0, UNIT_EXTENT),
        radius: genSpread(TUNING.hitRadiusMin, TUNING.hitRadiusMax),
        dt: fc.constantFrom(TUNING.maxClockStepMs, TUNING.maxClockStepMs / 2),
        // The left wrist: not there, or inside, outside or invalid in every step. Inside, it is latched with the right.
        second: fc.oneof(
          { arbitrary: fc.constant<StintKind | null>(null), weight: 4 },
          { arbitrary: fc.constant<StintKind | null>('inside'), weight: 1 },
          { arbitrary: fc.constant<StintKind | null>('outside'), weight: 1 },
          { arbitrary: fc.constant<StintKind | null>('invalid'), weight: 1 },
        ),
        cycles: fc.array(cycle, { minLength: RESELECT_CYCLES_MIN, maxLength: RESELECT_CYCLES_MAX, size: 'max' }),
      },
      { noNullPrototype: true },
    )
    .map(({ x, y, radius, dt, second, cycles }) => {
      const centre = { x, y };
      const toSelect = Math.ceil(TUNING.dwellMs / dt);
      const steps: DwellStepCase[] = [];
      const pointerOfKind = (wrist: WristId, kind: StintKind): PointerInput =>
        kind === 'inside'
          ? { wrist, valid: true, pos: centre }
          : kind === 'outside'
            ? { wrist, valid: true, pos: { x: x + DWELL_FAR * radius, y } }
            : ({ wrist, valid: false, pos: centre } as PointerInput);
      const push = (kind: StintKind, activation: number, supplied: boolean): void => {
        steps.push({
          dt,
          pointers:
            second === null ? [pointerOfKind('right', kind)] : [pointerOfKind('right', kind), pointerOfKind('left', second)],
          hitAreas: supplied ? [{ targetId: 't0', activationId: `a${activation}`, centre, radius }] : [],
        });
      };
      for (const c of cycles) {
        // The step that acquires adds no progress, then toSelect full steps reach dwellMs.
        for (let i = 0; i < 1 + toSelect + c.extra; i++) push('inside', c.activation, true);
        // Away: valid and outside, invalid, or valid and outside while the target is not supplied.
        if (c.leave === 'outside' || c.leave === 'invalid') {
          for (let i = 0; i < c.away; i++) push(c.leave, c.activation, true);
        } else if (c.leave === 'removed') {
          for (let i = 0; i < c.away; i++) push('outside', c.activation, false);
        }
      }
      return steps;
    });
}

/** The fewest and the most steps of a tracking run, and the most stretches of each of its three timelines. Test parameters. */
export const STINT_ODD_STEP_MS = 7;
/** The most stints in a genStintRun, and the fewest. A test parameter. */
export const STINT_COUNT_MIN = 2;
export const STINT_COUNT_MAX = 10;

/** What the pointer does for one stint: valid and inside the circle, valid and outside it, or invalid (with a position at the centre). */
export type StintKind = 'inside' | 'outside' | 'invalid';

/** One stint: a kind and a duration in whole milliseconds. */
export interface Stint {
  readonly kind: StintKind;
  readonly ms: number;
}

/** A run of one pointer on one target in stints. */
export interface StintRun {
  /** Whether every Outside stint is at most outsideWindowMs and every Invalid stint at most invalidWindowMs, with none next to one of its own kind. */
  readonly bounded: boolean;
  readonly stints: readonly Stint[];
  /** The one hit area, supplied in every step. */
  readonly area: HitArea;
  /** The acquiring step (the right wrist inside), then every stint cut into steps of at most maxClockStepMs. */
  readonly steps: readonly DwellStepCase[];
}

/**
 * A duration in whole milliseconds for a stint: at or next to its window, or spread over 0..twice
 * the window. The window of an Inside stint is dwellMs, so that some runs reach a selection. A
 * bounded run keeps its Outside and Invalid stints from 0 to their window and no longer.
 */
function genStintMs(kind: StintKind, bounded: boolean): fc.Arbitrary<number> {
  // Not called `window`: tests/dependency-graph.test.ts reads that name as the DOM global.
  const limit =
    kind === 'outside' ? TUNING.outsideWindowMs : kind === 'invalid' ? TUNING.invalidWindowMs : TUNING.dwellMs;
  const capped = bounded && kind !== 'inside';
  const edges = capped ? [limit - 1, limit] : [limit - 1, limit, limit + 1];
  return fc.oneof(
    { arbitrary: fc.constantFrom(...edges), weight: 3 },
    { arbitrary: genSpread(0, capped ? limit : 2 * limit).map(Math.round), weight: 3 },
  );
}

/** A duration cut into steps of at most `size`, summing to it exactly; a duration of 0 is one step of delta 0. */
function cutInto(ms: number, size: number): number[] {
  if (ms <= 0) return [0];
  const parts: number[] = [];
  for (let left = ms; left > 0; left -= size) parts.push(Math.min(size, left));
  return parts;
}

/**
 * A pointer that rests, leaves and goes invalid in stints of exact lengths: the right wrist is inside in the first step, which acquires the target, then
 * STINT_COUNT_MIN to STINT_COUNT_MAX stints of valid-and-inside, valid-and-outside or invalid (with
 * its position at the centre), each of whole milliseconds that is at, just under or just over its
 * window or spread over 0..twice the window, cut into steps of maxClockStepMs, half of it or
 * STINT_ODD_STEP_MS, so that the sums come out exactly. With `bounded`, no Outside stint is longer
 * than outsideWindowMs and no Invalid stint longer than invalidWindowMs, and a stint next to one of
 * its own kind becomes an inside stint, so that the stints of one kind never join.
 */
export function genStintRun(bounded: boolean): fc.Arbitrary<StintRun> {
  const stint = fc
    .oneof(
      { arbitrary: fc.constant<StintKind>('inside'), weight: 1 },
      { arbitrary: fc.constant<StintKind>('outside'), weight: 3 },
      { arbitrary: fc.constant<StintKind>('invalid'), weight: 3 },
    )
    .chain((kind) => genStintMs(kind, bounded).map((ms): Stint => ({ kind, ms })));
  return fc
    .record(
      {
        x: genSpread(0, ASPECT_MAX),
        y: genSpread(0, UNIT_EXTENT),
        radius: genSpread(TUNING.hitRadiusMin, TUNING.hitRadiusMax),
        acquireDt: genSpread(0, TUNING.maxClockStepMs),
        stints: fc.array(stint, { minLength: STINT_COUNT_MIN, maxLength: STINT_COUNT_MAX, size: 'max' }),
        size: fc.constantFrom(TUNING.maxClockStepMs, TUNING.maxClockStepMs / 2, STINT_ODD_STEP_MS),
      },
      { noNullPrototype: true },
    )
    .map(({ x, y, radius, acquireDt, stints, size }) => {
      const area: HitArea = { targetId: 't0', activationId: 'a0', centre: { x, y }, radius };
      const kept = stints.map((s, i): Stint => {
        const previous = stints[i - 1];
        const joins = bounded && s.kind !== 'inside' && previous !== undefined && previous.kind === s.kind;
        return joins ? { kind: 'inside', ms: Math.min(s.ms, TUNING.maxClockStepMs) } : s;
      });
      const pointer = (kind: StintKind): PointerInput => {
        if (kind === 'inside') return { wrist: 'right', valid: true, pos: area.centre };
        if (kind === 'outside') {
          return { wrist: 'right', valid: true, pos: { x: x + DWELL_FAR * radius, y } };
        }
        return { wrist: 'right', valid: false, pos: area.centre } as PointerInput;
      };
      const steps: DwellStepCase[] = [{ dt: acquireDt, pointers: [pointer('inside')], hitAreas: [area] }];
      for (const s of kept) {
        for (const dt of cutInto(s.ms, size)) steps.push({ dt, pointers: [pointer(s.kind)], hitAreas: [area] });
      }
      return { bounded, stints: kept, area, steps };
    });
}
