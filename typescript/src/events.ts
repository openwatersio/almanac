// L3 event searches: sun rise/set, the three twilights, solar transit,
// moonrise/moonset, and the four quarter moon phases.
//
// Two different algorithms live here, for two different reasons.
//
// The altitude searches are NOT translated from upstream. Upstream's
// `SearchRiseSet` walks a fixed 0.42-day grid guarded by a maximum-slope prune;
// a grid can straddle both halves of a grazing pair (the polar-onset day where
// the Sun sets at 08:00 and rises again at 08:16) and report neither. Here each
// daily cycle's altitude extrema are located numerically and every monotonic
// segment between consecutive extrema is solved for each target level, so a
// pair of crossings minutes apart is bracketed by construction rather than by
// luck of the grid.
// Hour angle supplies only the initial bracket: HA 0/12h are not the exact
// extrema, because declination, distance and lunar parallax all drift within a
// cycle, and toward the poles the daily altitude cycle flattens until the
// extremum wanders hours away from transit.
//
// `searchMoonPhases` IS translated, from the cosinekitty/astronomy upstream at
// pinned sha 865d3da7d8112bbc7911238052c6af4aaf877181, source/js/astronomy.ts:
// `SearchMoonPhase` (~5260) and the `Search` (~4634) / `QuadInterp` (~4528)
// root finder it calls, plus the quarter walk of `SearchMoonQuarter` (~5339)
// and `NextMoonQuarter` (~5362).

import {
    Observer, type Planet, assertObserver, assertPlanet, assertSupported, assertSupportedWindowEnd,
    SUPPORTED_MIN, MOON_TRANSIT_MIN, SUPPORTED_MAX
} from './types.js';
import { dateFromUt, ttDaysFromUt, utDays } from './time.js';
import { DEG2RAD, KM_PER_AU, RAD2DEG } from './nutation.js';
import { topoAltAzUnrefracted } from './transforms.js';
import { sunGeoVectorEqj } from './sun.js';
import { moonGeoVectorEqj } from './moon.js';
import { moonPhaseDeg } from './illumination.js';
import { horizonDip } from './horizon.js';
import { planetGeoVectorEqj } from './planetModels.js';

/** A Sun event: a horizon or twilight crossing, or upper transit. */
export type SunEventKind =
    'rise' | 'set' | 'civilDawn' | 'civilDusk' | 'nauticalDawn' | 'nauticalDusk' |
    'astroDawn' | 'astroDusk' | 'transit';
export interface SunEvent { time: Date; kind: SunEventKind; }

/** A Moon event: the upper limb crossing the horizon. */
export type MoonEventKind = 'rise' | 'set';
export interface MoonEvent { time: Date; kind: MoonEventKind; }

/** A planet's point center crossing the apparent horizon. */
export type PlanetEventKind = 'rise' | 'set';
export interface PlanetEvent { time: Date; kind: PlanetEventKind; }

/** The Sun's center crossing a caller-chosen altitude, upward or downward. */
export type AltitudeEventKind = 'rising' | 'falling';
export interface AltitudeEvent { time: Date; kind: AltitudeEventKind; }

/** A body crossing the local meridian: highest at `upper`, lowest at `lower`. */
export type TransitEventKind = 'upper' | 'lower';
export interface TransitEvent { time: Date; kind: TransitEventKind; }

/** A quarter lunar phase. */
export type MoonPhaseName = 'new' | 'firstQuarter' | 'full' | 'lastQuarter';
export interface MoonPhaseEvent { time: Date; phase: MoonPhaseName; }

// ---------------------------------------------------------------- constants

const CIVIL_ALT_DEG = -6;
const NAUTICAL_ALT_DEG = -12;
const ASTRO_ALT_DEG = -18;

/**
 * Body radii, for the semidiameter that lowers each rise/set target — and, in
 * the L3 eclipse layer, for the Earth's shadow cone and the Moon it falls on.
 * INTERNAL: exported for `eclipse.ts`, not part of the public API.
 */
export const MOON_MEAN_RADIUS_KM = 1737.4;
/** UPSTREAM: `SUN_RADIUS_KM`, astronomy.ts line 134. INTERNAL, see above. */
export const SUN_RADIUS_KM = 695700;
const HORIZON_REFRACTION_DEG = 34 / 60;

/**
 * The upper-limb rise/set target: unrefracted centre altitude at
 * −(34′ + the body's true semidiameter at the distance the observer sees).
 * Spec, Conventions: the same rule for both bodies — a fixed 16′ for the Sun
 * sits ~10″ off USNO near aphelion and perihelion, which a high-latitude graze
 * turns into a minute.
 */
function upperLimbTargetDeg(radiusKm: number, distanceAu: number): number {
    return -HORIZON_REFRACTION_DEG - RAD2DEG * Math.asin(radiusKm / (distanceAu * KM_PER_AU));
}

/** Mean hour-angle advance. The Sun's is a mean solar day by definition. */
const SUN_HA_RATE_DEG_PER_DAY = 360;
const SUN_CYCLE_DAYS = 1;
/** Mean lunar day, 24h50m28s. */
const MOON_CYCLE_DAYS = 1.035050;
const MOON_HA_RATE_DEG_PER_DAY = 360 / MOON_CYCLE_DAYS;

const SECOND_DAYS = 1 / 86400;
/** Every search stops under a second; events are reported to the ms. */
const TIME_TOL_DAYS = SECOND_DAYS;
/** An extremum this close to the target grazes it without crossing: no event. */
const TANGENT_EPS_DEG = 1e-6;
/** Initial half-bracket around the hour-angle estimate of an extremum. */
const EXTREMUM_HALF_WIDTH_DAYS = 2 / 24;
/**
 * Where the daily cycle flattens the extremum drifts hours off transit — the
 * offset scales as 1/cos φ — so there the bracket is the whole half-cycle
 * instead. The threshold is 85°, not the 89° where the drift becomes dramatic:
 * the Moon's fast declination rate already puts the extremum 2.28 h off transit
 * at 88°N and 5.75 h at 88.9°N, past the ±2 h bracket, and golden section then
 * converges to a bracket edge and the monotonic-segment invariant breaks. The
 * cost of the wider threshold is a few extra golden-section steps at latitudes
 * almost nobody queries.
 */
const FLAT_CYCLE_LATITUDE_DEG = 85;

const GOLDEN_SECTION_CAP = 100;
const BISECTION_CAP = 60;
const SECANT_CAP = 8;
const HOUR_ANGLE_ITER_CAP = 20;
const MOON_PHASE_ITER_CAP = 50;
const INV_PHI = 0.6180339887498949;

const MIN_UT = utDays(new Date(SUPPORTED_MIN));
const MAX_UT = utDays(new Date(SUPPORTED_MAX));

/**
 * Clamps a probe into the supported interval. The altitude-search chain
 * (searchAltitudeEvents) applies this to every probe it samples, so it never
 * evaluates the model outside [MIN_UT, MAX_UT]. The phase-search walk
 * (searchMoonPhases) only clamps its first probe — later quarter-to-quarter
 * probes can land past MAX_UT and evaluate the model there harmlessly; it is
 * the half-open window filter on emitted results, not this clamp, that keeps
 * reported answers inside the interval.
 */
export function clampUt(ut: number): number {
    return ut < MIN_UT ? MIN_UT : (ut > MAX_UT ? MAX_UT : ut);
}

/**
 * Truncates a ut-days root to the same integer-ms precision `dateFromUt`
 * reports it at (TimeClip). A root finder's raw `ut` carries sub-ms
 * precision; comparing that raw value against a half-open window bound can
 * pass while the truncated instant it is actually reported as lands exactly
 * on the excluded end (a pre-1970 negative offset truncates UP, toward the
 * boundary). The half-open filter must judge the reported instant, not the
 * root. Exported for its direct micro-test, mirroring the Swift port's
 * (which relaxes the same function to `internal` for the same reason);
 * no other module consumes it.
 */
export function quantizedUt(ut: number): number {
    return utDays(dateFromUt(ut));
}

/** Hitting an iteration cap is a bug, not a runtime condition — see the spec. */
export function assertReached(condition: boolean, what: string): void {
    if (!condition) throw new Error(`almanac internal: ${what} did not converge`);
}

// ------------------------------------------------------- altitude sampling

/**
 * One evaluation of a body's unrefracted topocentric geometry. `riseSetAltDeg`
 * is the body's own horizon target at this instant: constant for the Sun,
 * distance-dependent for the Moon.
 */
interface Sample { ut: number; altDeg: number; hourAngleDeg: number; riseSetAltDeg: number; }
type Sampler = (ut: number) => Sample;

export function sunSampler(observer: Observer, dip: number): Sampler {
    return (ut) => {
        const p = topoAltAzUnrefracted(sunGeoVectorEqj(ttDaysFromUt(ut)), ut, observer);
        return {
            ut, altDeg: p.altDeg, hourAngleDeg: p.hourAngleDeg,
            riseSetAltDeg: dip + upperLimbTargetDeg(SUN_RADIUS_KM, p.distanceAu)
        };
    };
}

function moonSampler(observer: Observer, dip: number): Sampler {
    return (ut) => {
        const p = topoAltAzUnrefracted(moonGeoVectorEqj(ttDaysFromUt(ut)), ut, observer);
        return {
            ut, altDeg: p.altDeg, hourAngleDeg: p.hourAngleDeg,
            riseSetAltDeg: dip + upperLimbTargetDeg(MOON_MEAN_RADIUS_KM, p.distanceAu)
        };
    };
}

export function planetSampler(planet: Planet, observer: Observer, dip: number): Sampler {
    return (ut) => {
        const p = topoAltAzUnrefracted(planetGeoVectorEqj(planet, ttDaysFromUt(ut)), ut, observer);
        return { ut, altDeg: p.altDeg, hourAngleDeg: p.hourAngleDeg, riseSetAltDeg: dip-HORIZON_REFRACTION_DEG };
    };
}

/** A search target: an absolute altitude, or `null` for the body's own rise/set target. */
type Level = number | null;

function offsetDeg(s: Sample, level: Level): number {
    return s.altDeg - (level === null ? s.riseSetAltDeg : level);
}

/** A graze can put one probe just across the level without a crossing.
 * Use the larger clearance from probes half a day apart in the parade block. */
export function aboveWithoutCrossing(sample: Sampler, level: Level, middleUt: number): boolean {
    const a = offsetDeg(sample(middleUt), level);
    const b = offsetDeg(sample(middleUt + 0.5), level);
    return (Math.abs(a) > Math.abs(b) ? a : b) > 0;
}

/** −1 below, +1 above, 0 grazing (within {@link TANGENT_EPS_DEG}: touches, never crosses). */
function crossingSign(s: Sample, level: Level): number {
    const f = offsetDeg(s, level);
    return Math.abs(f) <= TANGENT_EPS_DEG ? 0 : Math.sign(f);
}

// ----------------------------------------------------------- root findings

/** Wrap a hour-angle difference into (−180, 180]. */
export function angleOffset(diff: number): number {
    let offset = diff % 360;
    if (offset <= -180) offset += 360;
    else if (offset > 180) offset -= 360;
    return offset;
}

/**
 * Time of the next local hour angle `targetHaDeg` strictly after `afterUt`:
 * one advance at the body's mean rate, then fixed-point refinement at the same
 * rate. The rate is right to a few percent, so each step cuts the error by ~20×
 * and the loop settles in three or four iterations. This is both the bracket
 * centre for an altitude extremum and — for `targetHaDeg = 0` — the transit
 * event itself.
 */
function nextHourAngle(sample: Sampler, afterUt: number, targetHaDeg: number, rateDegPerDay: number): number {
    let deficit = ((targetHaDeg - sample(afterUt).hourAngleDeg) % 360 + 360) % 360;
    if (deficit === 0) deficit = 360;          // already there: take the next one, not this one
    let ut = afterUt + deficit / rateDegPerDay;
    for (let i = 0; i < HOUR_ANGLE_ITER_CAP; i++) {
        const step = angleOffset(targetHaDeg - sample(ut).hourAngleDeg) / rateDegPerDay;
        ut += step;
        if (Math.abs(step) < TIME_TOL_DAYS) return ut;
    }
    assertReached(false, 'hour-angle iteration');
    return ut;
}

/**
 * Refinement of the altitude extremum bracketed around `centreUt`. Evaluating the true extremum is what makes a grazing pair
 * findable: the segment on either side of it is monotonic, so bisection can
 * only miss a crossing if the extremum itself was never seen.
 *
 * `afterUt` is the previous extremum. It matters only under the widened
 * high-latitude bracket, where the half-cycle window would otherwise reach back
 * past it — and at the pole, where the daily cycle degenerates into the
 * declination's slow annual drift, unclamped golden section will happily walk
 * backwards and break the chain's ordering.
 */
function refineExtremum(
    sample: Sampler, centreUt: number, wantMax: boolean, halfWidthDays: number, afterUt: number,
    flatCycle: boolean
): Sample {
    const a = Math.max(clampUt(centreUt - halfWidthDays), afterUt);
    const b = clampUt(centreUt + halfWidthDays);
    if (!flatCycle) {
        const best = brentExtremum(sample, a, b, wantMax);
        if (best !== null) return best;
    }
    return goldenExtremum(sample, a, b, wantMax);
}

/**
 * Brent's parabolic-plus-golden minimizer on `[a, b]`, scored for a maximum
 * or minimum. Each step evaluates one sample; a parabola through the three
 * best points supplies the step whenever it is finite, lands strictly inside
 * the bracket, and contracts faster than the step before last, and golden
 * section takes over otherwise. Returns `null` when the search hits its cap or
 * settles within a tolerance of the original bracket edge, where the flat,
 * asymmetric altitude curve has made the parabola unreliable; the caller then
 * runs the golden search unchanged.
 */
function brentExtremum(sample: Sampler, a0: number, b0: number, wantMax: boolean): Sample | null {
    const cost = (s: Sample) => (wantMax ? -s.altDeg : s.altDeg);
    let a = a0;
    let b = b0;
    let x = a + (1 - INV_PHI) * (b - a);
    let w = x;
    let v = x;
    let sx = sample(x);
    let fx = cost(sx);
    let fw = fx;
    let fv = fx;
    let d = 0;         // the last step taken
    let e = 0;         // the step before last, which the parabolic step must beat
    for (let i = 0; i < GOLDEN_SECTION_CAP; i++) {
        if (b - a < TIME_TOL_DAYS) {
            return x - a0 < TIME_TOL_DAYS || b0 - x < TIME_TOL_DAYS ? null : sx;
        }
        const tol1 = Math.max(TIME_TOL_DAYS / 16, 4 * Number.EPSILON * Math.abs(x));
        const xm = (a + b) / 2;
        let golden = true;
        if (Math.abs(e) > tol1) {
            const r = (x - w) * (fx - fv);
            let q = (x - v) * (fx - fw);
            let p = (x - v) * q - (x - w) * r;
            q = 2 * (q - r);
            if (q > 0) p = -p;
            q = Math.abs(q);
            const eTemp = e;
            e = d;
            if (Number.isFinite(p / q) && Math.abs(p) < Math.abs(0.5 * q * eTemp) && p > q * (a - x) && p < q * (b - x)) {
                d = p / q;
                // Near an edge the parabola only re-proposes the best point; step across it instead.
                if (x + d - a < 2 * tol1 || b - (x + d) < 2 * tol1) d = xm >= x ? tol1 : -tol1;
                golden = false;
            }
        }
        if (golden) {
            e = x >= xm ? a - x : b - x;
            d = (1 - INV_PHI) * e;
        }
        const u = Math.abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1);
        const su = sample(u);
        const fu = cost(su);
        if (fu <= fx) {
            if (u >= x) a = x; else b = x;
            v = w; fv = fw;
            w = x; fw = fx;
            x = u; fx = fu; sx = su;
        } else {
            if (u < x) a = u; else b = u;
            if (fu <= fw || w === x) {
                v = w; fv = fw;
                w = u; fw = fu;
            } else if (fu <= fv || v === x || v === w) {
                v = u; fv = fu;
            }
        }
    }
    return null;
}

/** Golden-section search of the extremum on `[a, b]`: slow, and safe on any curve shape. */
function goldenExtremum(sample: Sampler, a: number, b: number, wantMax: boolean): Sample {
    let x1 = b - INV_PHI * (b - a);
    let x2 = a + INV_PHI * (b - a);
    let s1 = sample(x1);
    let s2 = sample(x2);
    const score = (s: Sample) => (wantMax ? s.altDeg : -s.altDeg);
    let converged = false;
    for (let i = 0; i < GOLDEN_SECTION_CAP; i++) {
        if (b - a < TIME_TOL_DAYS) { converged = true; break; }
        if (score(s1) > score(s2)) {
            b = x2; x2 = x1; s2 = s1;
            x1 = b - INV_PHI * (b - a);
            s1 = sample(x1);
        } else {
            a = x1; x1 = x2; s1 = s2;
            x2 = a + INV_PHI * (b - a);
            s2 = sample(x2);
        }
    }
    assertReached(converged, 'golden-section extremum refinement');
    return score(s1) > score(s2) ? s1 : s2;
}

/**
 * The single crossing of `level` on a monotonic segment between two extrema,
 * reported from inside a verified half-second bracket.
 *
 * Between extrema the altitude offset is close to a half cosine, so the cosine
 * through the two endpoints predicts the crossing to within a minute for the
 * Sun and a few minutes for the Moon, with no probe at all. Secant steps from
 * that estimate reach the second in one or two probes, and one more probe on
 * the side the last sign points to proves the bracket. Anything that escapes
 * the segment, stalls, or fails the proof falls back to the quadratically
 * accelerated bracketed search with bisection behind it.
 */
function solveCrossing(sample: Sampler, level: Level, s0: Sample, s1: Sample): number {
    let a = s0.ut;
    let b = s1.ut;
    const belowAtA = offsetDeg(s0, level) < 0;
    // Normalized to an ascending crossing. Endpoint geometry has already been evaluated.
    const f = (ut: number) => (belowAtA ? 1 : -1) * offsetDeg(
        ut === s0.ut ? s0 : ut === s1.ut ? s1 : sample(ut), level
    );
    const targetDeg = level === null ? (s0.riseSetAltDeg + s1.riseSetAltDeg) / 2 : level;
    const secant = secantCrossing(f, a, b, s0, s1, targetDeg);
    if (secant !== null) return secant;
    const root = search(f, a, b, 0.25, BISECTION_CAP, 'altitude crossing');
    if (root !== null) {
        // A derivative-based estimate alone does not establish a time bound.
        // Accept only a verified half-second bracket, including near grazes.
        const left = Math.max(a, root - TIME_TOL_DAYS / 4);
        const right = Math.min(b, root + TIME_TOL_DAYS / 4);
        if (f(left) < 0 && f(right) >= 0) return (left + right) / 2;
    }
    for (let i = 0; i < BISECTION_CAP; i++) {
        if (b - a < TIME_TOL_DAYS) return (a + b) / 2;
        const mid = (a + b) / 2;
        if ((offsetDeg(sample(mid), level) < 0) === belowAtA) a = mid;
        else b = mid;
    }
    assertReached(false, 'crossing bisection');
    return (a + b) / 2;
}

/**
 * Secant refinement of the ascending crossing of `f` on `[a, b]`, started from
 * the half cosine that the sine of altitude follows between two extrema.
 * Returns the root inside a proven half-second bracket, or `null` when the
 * caller should run the bracketed search.
 */
function secantCrossing(
    f: (ut: number) => number, a: number, b: number, s0: Sample, s1: Sample, targetDeg: number
): number | null {
    // sin(alt) ≈ c + amp·cos(π (t − a) / (b − a)) passes through both extrema; a
    // constant declination and no parallax would make it exact.
    const g0 = Math.sin(s0.altDeg * DEG2RAD);
    const g1 = Math.sin(s1.altDeg * DEG2RAD);
    const c = (g0 + g1) / 2;
    const amp = (g0 - g1) / 2;
    const ratio = (Math.sin(targetDeg * DEG2RAD) - c) / amp;
    if (!(Math.abs(ratio) < 1)) return null;
    const theta = Math.acos(ratio);
    let t = a + theta * (b - a) / Math.PI;
    let slope = Math.abs(amp) * Math.sin(theta) * Math.PI / (b - a) / Math.cos(targetDeg * DEG2RAD) * RAD2DEG;
    let ft = f(t);
    for (let i = 0; i < SECANT_CAP; i++) {
        const step = -ft / slope;
        if (!Number.isFinite(step)) return null;
        if (Math.abs(step) < TIME_TOL_DAYS / 4) {
            // The last sign says which side the root is on: prove a half-second
            // bracket there, then report the secant root itself, held inside the
            // bracket, so the answer does not jump with the side the probe picked.
            if (ft < 0) {
                const right = Math.min(b, t + TIME_TOL_DAYS / 2);
                return f(right) >= 0 ? Math.min(t + step, right) : null;
            }
            const left = Math.max(a, t - TIME_TOL_DAYS / 2);
            return f(left) < 0 ? Math.max(left, t + step) : null;
        }
        const next = t + step;
        if (next <= a || next >= b) return null;
        const fNext = f(next);
        slope = (fNext - ft) / (next - t);
        t = next;
        ft = fNext;
    }
    return null;
}

// ------------------------------------------------------ the altitude search

interface LevelSpec<K extends string> { level: Level; rising: K; falling: K; }

/**
 * Walk the window one half-cycle at a time, refining each altitude extremum and
 * solving every monotonic segment between consecutive extrema for every target
 * level. The chain starts a full cycle before `startUt` so the segment
 * containing the window's first instant is covered, and runs one extremum past
 * `endUt` so an event just inside the window's end is too. `transitKind` is
 * emitted at each hour angle 0 and `lowerTransitKind` at each hour angle 180.
 * With no levels the extrema are never refined: the hour-angle chain alone
 * places the transits.
 */
function searchAltitudeEvents<K extends string>(
    sample: Sampler,
    levels: readonly LevelSpec<K>[],
    transitKind: K | null,
    lowerTransitKind: K | null,
    startUt: number,
    endUt: number,
    haRateDegPerDay: number,
    cycleDays: number,
    flatCycle: boolean, minUt = MIN_UT
): { time: Date; kind: K }[] {
    const extremumHalfWidthDays = flatCycle ? cycleDays / 2 : EXTREMUM_HALF_WIDTH_DAYS;
    const found: { ut: number; kind: K }[] = [];
    const emit = (ut: number, kind: K) => {
        const q = quantizedUt(ut);
        if (q >= startUt && q < endUt) found.push({ ut, kind });   // half-open [start, end), judged on the reported instant
    };

    // The chain's first point need not be an extremum: between any instant and
    // the next extremum after it the altitude is already monotonic.
    let s0 = sample(Math.max(minUt, startUt - cycleDays));
    const firstMax = nextHourAngle(sample, s0.ut, 0, haRateDegPerDay);
    const firstMin = nextHourAngle(sample, s0.ut, 180, haRateDegPerDay);
    let nextIsMax = firstMax <= firstMin;
    let nextEst = nextIsMax ? firstMax : firstMin;

    // In a flat polar cycle a sample inside the graze tolerance can lie on
    // a continuous slope. Keep the last definite side of each level until
    // the next definite sample distinguishes a touch from a crossing.
    const previous = levels.map(() => s0);
    let pending = false;
    const stepCap = Math.ceil(2 * (endUt - s0.ut) / cycleDays) + 8;
    let steps = 0;
    while ((s0.ut < endUt || pending) && s0.ut < MAX_UT) {
        assertReached(steps++ < stepCap, 'extremum chain');
        const atRangeEnd = nextEst >= MAX_UT;
        // At the supported-interval edge the boundary instant stands in for the
        // extremum we are not allowed to probe past. The segment up to it is
        // still monotonic, so any crossing inside the window is still found.
        const s1 = atRangeEnd ? sample(MAX_UT)
            : levels.length === 0 ? sample(nextEst)
            : refineExtremum(sample, nextEst, nextIsMax, extremumHalfWidthDays, s0.ut, flatCycle);
        assertReached(s1.ut > s0.ut, 'extremum chain ordering');

        pending = false;
        const canEmit = quantizedUt(s1.ut) >= startUt;
        for (let i = 0; i < levels.length; i++) {
            const spec = levels[i];
            const sign = crossingSign(s1, spec.level);
            if (sign === 0) { pending = true; continue; }
            const left = previous[i];
            previous[i] = s1;
            if (canEmit && crossingSign(left, spec.level) * sign < 0)
                emit(solveCrossing(sample, spec.level, left, s1), sign > 0 ? spec.rising : spec.falling);
        }
        const transit = nextIsMax ? transitKind : lowerTransitKind;
        if (transit !== null && !atRangeEnd) emit(nextEst, transit);

        s0 = s1;
        if (atRangeEnd) break;
        nextIsMax = !nextIsMax;
        nextEst = nextHourAngle(sample, nextEst, nextIsMax ? 0 : 180, haRateDegPerDay);
    }

    found.sort((a, b) => a.ut - b.ut);
    return found.map((e) => ({ time: dateFromUt(e.ut), kind: e.kind }));
}

const SUN_LEVELS: readonly LevelSpec<SunEventKind>[] = [
    { level: null, rising: 'rise', falling: 'set' },
    { level: CIVIL_ALT_DEG, rising: 'civilDawn', falling: 'civilDusk' },
    { level: NAUTICAL_ALT_DEG, rising: 'nauticalDawn', falling: 'nauticalDusk' },
    { level: ASTRO_ALT_DEG, rising: 'astroDawn', falling: 'astroDusk' },
];

const MOON_LEVELS: readonly LevelSpec<MoonEventKind>[] = [
    { level: null, rising: 'rise', falling: 'set' },
];

function flatCycle(observer: Observer): boolean {
    return Math.abs(observer.latitudeDeg) >= FLAT_CYCLE_LATITUDE_DEG;
}

/** Whether the Sun's upper limb is above the modeled horizon, using the sunrise/set convention. */
export function sunIsUp(time: Date, observer: Observer, heightAboveGroundM = 0): boolean {
    assertSupported(time);
    const dip = horizonDip(observer, heightAboveGroundM);
    const sample = sunSampler(observer, dip)(utDays(time));
    return sample.altDeg > sample.riseSetAltDeg;
}

/**
 * Sun rise, set, the three twilights and upper transit within the half-open
 * window `[startUtc, endUtc)`, sorted ascending.
 *
 * Rise and set use the supplied horizon dip minus (34′ + the
 * Sun's true semidiameter at distance) — the upper-limb convention with the
 * actual disc, the same rule the Moon gets; the twilights are centre altitude
 * −6°, −12° and −18° with no refraction term; transit is local hour angle
 * zero. An empty list is a valid answer — polar day and polar night drop
 * the crossings — while transit is reported regardless of whether the Sun is
 * above the horizon when it happens.
 */
export function sunEvents(startUtc: Date, endUtc: Date, observer: Observer, heightAboveGroundM = 0): SunEvent[] {
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    const dip = horizonDip(observer, heightAboveGroundM);
    if (startUtc.getTime() >= endUtc.getTime()) return [];
    return searchAltitudeEvents(
        sunSampler(observer, dip), SUN_LEVELS, 'transit', null,
        utDays(startUtc), utDays(endUtc),
        SUN_HA_RATE_DEG_PER_DAY, SUN_CYCLE_DAYS, flatCycle(observer)
    );
}

/**
 * Moonrise and moonset within the half-open window `[startUtc, endUtc)`,
 * sorted ascending — the apparent topocentric upper limb crossing the horizon,
 * so refraction (34′), topocentric parallax and the true semidiameter at the
 * Moon's distance are all included — the same upper-limb rule as the Sun's. An empty list is a valid answer.
 */
export function moonEvents(startUtc: Date, endUtc: Date, observer: Observer, heightAboveGroundM = 0): MoonEvent[] {
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    const dip = horizonDip(observer, heightAboveGroundM);
    if (startUtc.getTime() >= endUtc.getTime()) return [];
    return searchAltitudeEvents(
        moonSampler(observer, dip), MOON_LEVELS, null, null,
        utDays(startUtc), utDays(endUtc),
        MOON_HA_RATE_DEG_PER_DAY, MOON_CYCLE_DAYS, flatCycle(observer)
    );
}

/** Rise/set of a point center at geometric altitude horizonDip minus 34 arcminutes. */
export function planetEvents(planet: Planet, startUtc: Date, endUtc: Date, observer: Observer, heightAboveGroundM = 0): PlanetEvent[] {
    assertPlanet(planet);
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    const dip = horizonDip(observer, heightAboveGroundM);
    if (startUtc.getTime() >= endUtc.getTime()) return [];
    const cycleDays = 0.9972695717592592;
    return searchAltitudeEvents(planetSampler(planet, observer, dip), MOON_LEVELS, null, null,
        utDays(startUtc), utDays(endUtc), 360/cycleDays, cycleDays, flatCycle(observer));
}

/**
 * The Sun's unrefracted geometric center crossing `altitudeDeg` within the
 * half-open window `[startUtc, endUtc)`, sorted ascending: `rising` upward,
 * `falling` downward. The twilight convention, so `-6` returns the civil
 * twilight instants. A window with no crossing, as in polar day or night,
 * returns an empty list.
 */
export function sunAltitudeEvents(startUtc: Date, endUtc: Date, observer: Observer, altitudeDeg: number): AltitudeEvent[] {
    if (!(altitudeDeg >= -90 && altitudeDeg <= 90)) throw new RangeError(`altitudeDeg out of range: ${altitudeDeg}`);
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    assertObserver(observer);
    if (startUtc.getTime() >= endUtc.getTime()) return [];
    const levels: LevelSpec<AltitudeEventKind>[] = [{ level: altitudeDeg, rising: 'rising', falling: 'falling' }];
    return searchAltitudeEvents(
        sunSampler(observer, 0), levels, null, null,
        utDays(startUtc), utDays(endUtc),
        SUN_HA_RATE_DEG_PER_DAY, SUN_CYCLE_DAYS, flatCycle(observer)
    );
}

/**
 * The Sun's upper (local hour angle 0) and lower (180°) transits within the
 * half-open window `[startUtc, endUtc)`, sorted ascending, whether or not the
 * Sun is above the horizon. The upper transit is `sunEvents`' `transit`.
 */
export function sunTransits(startUtc: Date, endUtc: Date, observer: Observer): TransitEvent[] {
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    assertObserver(observer);
    if (startUtc.getTime() >= endUtc.getTime()) return [];
    return searchAltitudeEvents<TransitEventKind>(
        sunSampler(observer, 0), [], 'upper', 'lower',
        utDays(startUtc), utDays(endUtc),
        SUN_HA_RATE_DEG_PER_DAY, SUN_CYCLE_DAYS, flatCycle(observer)
    );
}

/**
 * The Moon's upper and lower transits within the half-open window
 * `[startUtc, endUtc)`, sorted ascending, from the topocentric hour angle, so
 * parallax is included, whether or not the Moon is above the horizon.
 */
// Windows begin as early as 1949-12-29 UTC. Seed one millisecond earlier to include a crossing rounded to midnight.
export function moonTransits(startUtc: Date, endUtc: Date, observer: Observer): TransitEvent[] {
    assertSupported(startUtc, MOON_TRANSIT_MIN);
    assertSupportedWindowEnd(endUtc, MOON_TRANSIT_MIN);
    assertObserver(observer);
    if (startUtc.getTime() >= endUtc.getTime()) return [];
    return searchAltitudeEvents<TransitEventKind>(
        moonSampler(observer, 0), [], 'upper', 'lower',
        utDays(startUtc), utDays(endUtc),
        MOON_HA_RATE_DEG_PER_DAY, MOON_CYCLE_DAYS, flatCycle(observer), utDays(new Date(MOON_TRANSIT_MIN - 1))
    );
}

// -------------------------------------------------------------- moon phases

/**
 * UPSTREAM: `MEAN_SYNODIC_MONTH`, astronomy.ts line 129. The elongation it
 * searches is {@link moonPhaseDeg}, apparent on both sides per the spec's
 * moon-phase definition — upstream's `PairLongitude` uses geometric longitudes,
 * which sit a flat ~40 s off the USNO catalogue.
 */
export const MEAN_SYNODIC_MONTH = 29.530588;
const PHASE_NAMES: readonly MoonPhaseName[] = ['new', 'firstQuarter', 'full', 'lastQuarter'];

interface QuadRoot { t: number; dfdt: number; }

/** UPSTREAM: `QuadInterp`, astronomy.ts ~4528. */
function quadInterp(tm: number, dt: number, fa: number, fm: number, fb: number): QuadRoot | null {
    const Q = (fb + fa) / 2 - fm;
    const R = (fb - fa) / 2;
    const S = fm;
    let x: number;

    if (Q === 0) {
        if (R === 0) return null;                 // horizontal line: no progress possible
        x = -S / R;
        if (x < -1 || x > +1) return null;
    } else {
        const u = R * R - 4 * Q * S;
        if (u <= 0) return null;
        const ru = Math.sqrt(u);
        const x1 = (-R + ru) / (2 * Q);
        const x2 = (-R - ru) / (2 * Q);
        if (-1 <= x1 && x1 <= +1) {
            if (-1 <= x2 && x2 <= +1) return null;
            x = x1;
        } else if (-1 <= x2 && x2 <= +1) {
            x = x2;
        } else {
            return null;
        }
    }
    return { t: tm + x * dt, dfdt: (2 * Q * x + R) / dt };
}

/**
 * UPSTREAM: `Search`, astronomy.ts ~4634 — bisection with quadratic
 * acceleration for the ascending zero crossing of `f` in `[t1, t2]`. Times are
 * days since J2000 UT rather than upstream's `AstroTime`.
 */
export function search(
    f: (ut: number) => number,
    t1: number,
    t2: number,
    dtToleranceSeconds: number,
    iterLimit = MOON_PHASE_ITER_CAP,
    what = 'moon-phase search'
): number | null {
    const dtDays = Math.abs(dtToleranceSeconds * SECOND_DAYS);
    let f1 = f(t1);
    let f2 = f(t2);
    let fmid = NaN;
    let calcFmid = true;

    for (let iter = 0; ; iter++) {
        assertReached(iter < iterLimit, what);
        const tmid = (t1 + t2) / 2;
        const dt = tmid - t1;
        // A caller may clip the initial bracket to a short range. Small
        // width alone does not prove that it contains an ascending root.
        if (Math.abs(dt) < dtDays) return f1 <= 0 && f2 >= 0 ? tmid : null;

        if (calcFmid) fmid = f(tmid);
        else calcFmid = true;

        const q = quadInterp(tmid, t2 - tmid, f1, fmid, f2);
        if (q && q.dfdt !== 0) {
            const fq = f(q.t);
            if (Math.abs(fq / q.dfdt) < dtDays) return q.t;
            const dtGuess = 1.2 * Math.abs(fq / q.dfdt);
            if (dtGuess < dt / 10) {
                const tleft = q.t - dtGuess;
                const tright = q.t + dtGuess;
                if ((tleft - t1) * (tleft - t2) < 0 && (tright - t1) * (tright - t2) < 0) {
                    const fleft = f(tleft);
                    const fright = f(tright);
                    if (fleft < 0 && fright >= 0) {
                        f1 = fleft; f2 = fright; t1 = tleft; t2 = tright;
                        fmid = fq; calcFmid = false;
                        continue;
                    }
                }
            }
        }

        if (f1 < 0 && fmid >= 0) { t2 = tmid; f2 = fmid; continue; }
        if (fmid < 0 && f2 >= 0) { t1 = tmid; f1 = fmid; continue; }
        return null;    // no ascending crossing here, or the window is too wide
    }
}

/**
 * UPSTREAM: `SearchMoonPhase`, astronomy.ts ~5260 — a negative limit searches
 * backward. The phase repeats every synodic month, so the
 * time of the next occurrence is predicted from the current offset and then
 * bracketed ±1.5 days: the Moon's eccentricity has been seen to move a quarter
 * more than 0.9 days off the simple prediction.
 */
export function searchMoonPhase(targetLonDeg: number, startUt: number, limitDays: number): number | null {
    const moonOffset = (ut: number) => angleOffset(moonPhaseDeg(ttDaysFromUt(ut)) - targetLonDeg);
    const uncertainty = 1.5;
    let ya = moonOffset(startUt);
    let dt1: number, dt2: number;
    if (limitDays < 0) {
        if (ya < 0) ya += 360;
        const estDt = -(MEAN_SYNODIC_MONTH * ya) / 360;
        dt2 = estDt + uncertainty;
        if (dt2 < limitDays) return null;
        dt1 = Math.max(limitDays, estDt - uncertainty);
    } else {
        if (ya > 0) ya -= 360;
        const estDt = -(MEAN_SYNODIC_MONTH * ya) / 360;
        dt1 = estDt - uncertainty;
        if (dt1 > limitDays) return null;
        dt2 = Math.min(limitDays, estDt + uncertainty);
    }
    return search(moonOffset, startUt + dt1, startUt + dt2, 0.1);
}

/**
 * The four quarter moon phases within the half-open window
 * `[startUtc, endUtc)`, sorted ascending.
 *
 * A phase is the instant the Moon's geocentric ecliptic longitude leads the
 * Sun's by 0° (new), 90° (first quarter), 180° (full) or 270° (last quarter).
 */
export function searchMoonPhases(startUtc: Date, endUtc: Date): MoonPhaseEvent[] {
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    if (startUtc.getTime() >= endUtc.getTime()) return [];

    const startUt = utDays(startUtc);
    const endUt = utDays(endUtc);
    const events: MoonPhaseEvent[] = [];

    // UPSTREAM `SearchMoonQuarter` finds the first quarter strictly after its
    // argument, so the walk starts a day early: a phase landing exactly on
    // startUtc belongs to this half-open window.
    let probeUt = clampUt(startUt - 1);
    let quarter = (Math.floor(moonPhaseDeg(ttDaysFromUt(probeUt)) / 90) + 1) % 4;

    for (;;) {
        const ut = searchMoonPhase(90 * quarter, probeUt, 10);
        assertReached(ut !== null, 'moon quarter search');
        if (ut === null) break;
        const q = quantizedUt(ut);   // judge the half-open bounds on the reported instant, not the raw root
        if (q >= endUt) break;
        if (q >= startUt) events.push({ time: dateFromUt(ut), phase: PHASE_NAMES[quarter] });
        // UPSTREAM `NextMoonQuarter`: skip 6 days, under the smallest observed
        // quarter-to-quarter interval, so the next search cannot re-find this one.
        probeUt = ut + 6;
        quarter = (quarter + 1) % 4;
    }
    return events;
}
