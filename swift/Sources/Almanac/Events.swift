import Foundation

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
//
// Mirrors typescript/src/events.ts function-for-function.

/// A Sun event kind: a horizon or twilight crossing, or upper transit.
public enum SunEventKind: String, CaseIterable, Sendable {
    case rise, set, civilDawn, civilDusk, nauticalDawn, nauticalDusk, astroDawn, astroDusk, transit
}

/// A Sun event.
public struct SunEvent: Sendable { public let time: Date; public let kind: SunEventKind }

/// A Moon event kind: the upper limb crossing the horizon.
public enum MoonEventKind: String, Sendable { case rise, set }

/// A Moon event.
public struct MoonEvent: Sendable { public let time: Date; public let kind: MoonEventKind }

/// A planet's point center crossing the apparent horizon.
public enum PlanetEventKind: String, Sendable { case rise, set }
public struct PlanetEvent: Sendable {
    public let time: Date; public let kind: PlanetEventKind
    public init(time: Date, kind: PlanetEventKind) { self.time = time; self.kind = kind }
}

/// The Sun's center crossing a caller-chosen altitude, upward or downward.
public enum AltitudeEventKind: String, CaseIterable, Sendable { case rising, falling }

/// A Sun altitude crossing.
public struct AltitudeEvent: Sendable {
    public let time: Date; public let kind: AltitudeEventKind
    public init(time: Date, kind: AltitudeEventKind) { self.time = time; self.kind = kind }
}

/// A body crossing the local meridian: highest at `upper`, lowest at `lower`.
public enum TransitEventKind: String, CaseIterable, Sendable { case upper, lower }

/// A meridian transit.
public struct TransitEvent: Sendable {
    public let time: Date; public let kind: TransitEventKind
    public init(time: Date, kind: TransitEventKind) { self.time = time; self.kind = kind }
}

/// A quarter lunar phase kind.
public enum MoonPhaseName: String, Sendable { case new, firstQuarter, full, lastQuarter }

/// A quarter lunar phase event.
public struct MoonPhaseEvent: Sendable { public let time: Date; public let phase: MoonPhaseName }

// ---------------------------------------------------------------- constants

private let civilAltDeg = -6.0
private let nauticalAltDeg = -12.0
private let astroAltDeg = -18.0

/** Body radii, for the semidiameter that lowers each rise/set target.
 *  INTERNAL, shared with Eclipse.swift's shadow geometry — not `private`. */
let moonMeanRadiusKm = 1737.4
/** UPSTREAM: `SUN_RADIUS_KM`, astronomy.ts line 134. INTERNAL, see above. */
let sunRadiusKm = 695700.0
private let horizonRefractionDeg = 34.0 / 60.0

/**
 * The upper-limb rise/set target: unrefracted centre altitude at
 * −(34′ + the body's true semidiameter at the distance the observer sees).
 * Spec, Conventions: the same rule for both bodies — a fixed 16′ for the Sun
 * sits ~10″ off USNO near aphelion and perihelion, which a high-latitude graze
 * turns into a minute.
 */
private func upperLimbTargetDeg(_ radiusKm: Double, _ distanceAu: Double) -> Double {
    -horizonRefractionDeg - RAD2DEG * asin(radiusKm / (distanceAu * KM_PER_AU))
}

/** Mean hour-angle advance. The Sun's is a mean solar day by definition. */
private let sunHaRateDegPerDay = 360.0
private let sunCycleDays = 1.0
/** Mean lunar day, 24h50m28s. */
private let moonCycleDays = 1.035050
private let moonHaRateDegPerDay = 360.0 / moonCycleDays

private let secondDays = 1.0 / 86400
/** Every search stops under a second; events are reported to the ms. */
private let timeTolDays = secondDays
/** An extremum this close to the target grazes it without crossing: no event. */
private let tangentEpsDeg = 1e-6
/** Initial half-bracket around the hour-angle estimate of an extremum. */
private let extremumHalfWidthDays = 2.0 / 24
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
private let flatCycleLatitudeDeg = 85.0

private let goldenSectionCap = 100
private let bisectionCap = 60
private let secantCap = 8
private let hourAngleIterCap = 20
private let moonPhaseIterCap = 50
private let invPhi = 0.6180339887498949

private let minUt = utDays(supportedMin)
private let maxUt = utDays(supportedMax)

/**
 * Clamps a probe into the supported interval. The altitude-search chain
 * (searchAltitudeEvents) applies this to every probe it samples, so it never
 * evaluates the model outside [minUt, maxUt]. The phase-search walk
 * (searchMoonPhases) only clamps its first probe — later quarter-to-quarter
 * probes can land past maxUt and evaluate the model there harmlessly; it is
 * the half-open window filter on emitted results, not this clamp, that keeps
 * reported answers inside the interval.
 */
func clampUt(_ ut: Double) -> Double {
    ut < minUt ? minUt : (ut > maxUt ? maxUt : ut)
}

/**
 * Truncates a ut-days root to the same integer-ms precision `dateFromUt` +
 * `normalized` report it at (TimeClip). A root finder's raw `ut` carries
 * sub-ms precision; comparing that raw value against a half-open window
 * bound can pass while the truncated instant it is actually reported as
 * lands exactly on the excluded end (a pre-1970 negative offset truncates
 * UP, toward the boundary). The half-open filter must judge the reported
 * instant, not the root. Bypasses `normalized`'s finite check since a
 * root-finder result is always finite.
 */
func quantizedUt(_ ut: Double) -> Double {
    let ms = (dateFromUt(ut).timeIntervalSince1970 * 1000).rounded(.towardZero)
    return utDays(Date(timeIntervalSince1970: ms / 1000))
}

/**
 * Hitting an iteration cap is a bug, not a runtime condition — see the spec.
 * Deviation from TS: TS throws a plain `Error` here, uncaught by any real
 * caller (same rationale as `equatorialFromVector`'s unreachable branch in
 * Nutation.swift) — this port crashes rather than threading a new error case
 * through every internal helper for a branch nothing exercises.
 */
func assertReached(_ condition: Bool, _ what: String) {
    if !condition { fatalError("almanac internal: \(what) did not converge") }
}

// ------------------------------------------------------- altitude sampling

/**
 * One evaluation of a body's unrefracted topocentric geometry. `riseSetAltDeg`
 * is the body's own horizon target at this instant: constant for the Sun,
 * distance-dependent for the Moon.
 */
struct Sample { let ut: Double; let altDeg: Double; let hourAngleDeg: Double; let riseSetAltDeg: Double }
typealias Sampler = (Double) -> Sample

func sunSampler(_ observer: Observer, _ dip: Double) -> Sampler {
    { ut in
        let p = topoAltAzUnrefracted(sunGeoVectorEqj(ttDaysFromUt(ut)), ut, observer)
        return Sample(ut: ut, altDeg: p.altDeg, hourAngleDeg: p.hourAngleDeg,
                      riseSetAltDeg: dip + upperLimbTargetDeg(sunRadiusKm, p.distanceAu))
    }
}

private func moonSampler(_ observer: Observer, _ dip: Double) -> Sampler {
    { ut in
        let p = topoAltAzUnrefracted(moonGeoVectorEqj(ttDaysFromUt(ut)), ut, observer)
        return Sample(ut: ut, altDeg: p.altDeg, hourAngleDeg: p.hourAngleDeg,
                      riseSetAltDeg: dip + upperLimbTargetDeg(moonMeanRadiusKm, p.distanceAu))
    }
}

func planetSampler(_ planet: Planet, _ observer: Observer, _ dip: Double) -> Sampler {
    { ut in
        let p = topoAltAzUnrefracted(planetGeoVectorEqj(planet, ttDaysFromUt(ut)), ut, observer)
        return Sample(ut: ut, altDeg: p.altDeg, hourAngleDeg: p.hourAngleDeg, riseSetAltDeg: dip-horizonRefractionDeg)
    }
}

/** A search target: an absolute altitude, or `nil` for the body's own rise/set target. */
private typealias Level = Double?

private func offsetDeg(_ s: Sample, _ level: Level) -> Double {
    s.altDeg - (level ?? s.riseSetAltDeg)
}

// The midpoint may touch the level at a grazing extremum. Use the sample
// farther from the level, half a day apart, to determine the side.
func aboveWithoutCrossing(_ sample: Sampler, _ level: Double?, _ middleUt: Double) -> Bool {
    let a = offsetDeg(sample(middleUt), level)
    let b = offsetDeg(sample(middleUt + 0.5), level)
    return (abs(a) > abs(b) ? a : b) > 0
}

/** −1 below, +1 above, 0 grazing (within {tangentEpsDeg}: touches, never crosses). */
private func crossingSign(_ s: Sample, _ level: Level) -> Int {
    let f = offsetDeg(s, level)
    if abs(f) <= tangentEpsDeg { return 0 }
    return f > 0 ? 1 : -1
}

// ----------------------------------------------------------- root findings

/** Wrap an hour-angle difference into (−180, 180]. */
func angleOffset(_ diff: Double) -> Double {
    var offset = diff.truncatingRemainder(dividingBy: 360)
    if offset <= -180 { offset += 360 } else if offset > 180 { offset -= 360 }
    return offset
}

/**
 * Time of the next local hour angle `targetHaDeg` strictly after `afterUt`:
 * one advance at the body's mean rate, then fixed-point refinement at the same
 * rate. The rate is right to a few percent, so each step cuts the error by ~20×
 * and the loop settles in three or four iterations. This is both the bracket
 * centre for an altitude extremum and — for `targetHaDeg = 0` — the transit
 * event itself.
 */
private func nextHourAngle(_ sample: Sampler, _ afterUt: Double, _ targetHaDeg: Double, _ rateDegPerDay: Double) -> Double {
    var deficit = (targetHaDeg - sample(afterUt).hourAngleDeg).truncatingRemainder(dividingBy: 360)
    deficit = (deficit + 360).truncatingRemainder(dividingBy: 360)
    if deficit == 0 { deficit = 360 }          // already there: take the next one, not this one
    var ut = afterUt + deficit / rateDegPerDay
    for _ in 0..<hourAngleIterCap {
        let step = angleOffset(targetHaDeg - sample(ut).hourAngleDeg) / rateDegPerDay
        ut += step
        if abs(step) < timeTolDays { return ut }
    }
    assertReached(false, "hour-angle iteration")
    return ut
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
private func refineExtremum(
    _ sample: Sampler, _ centreUt: Double, _ wantMax: Bool, _ halfWidthDays: Double, _ afterUt: Double,
    _ flatCycle: Bool
) -> Sample {
    let a = max(clampUt(centreUt - halfWidthDays), afterUt)
    let b = clampUt(centreUt + halfWidthDays)
    if !flatCycle {
        if let best = brentExtremum(sample, a, b, wantMax) { return best }
    }
    return goldenExtremum(sample, a, b, wantMax)
}

/**
 * Brent's parabolic-plus-golden minimizer on `[a, b]`, scored for a maximum
 * or minimum. Each step evaluates one sample; a parabola through the three
 * best points supplies the step whenever it is finite, lands strictly inside
 * the bracket, and contracts faster than the step before last, and golden
 * section takes over otherwise. Returns `nil` when the search hits its cap or
 * settles within a tolerance of the original bracket edge, where the flat,
 * asymmetric altitude curve has made the parabola unreliable; the caller then
 * runs the golden search unchanged.
 */
private func brentExtremum(_ sample: Sampler, _ a0: Double, _ b0: Double, _ wantMax: Bool) -> Sample? {
    let cost: (Sample) -> Double = { wantMax ? -$0.altDeg : $0.altDeg }
    var a = a0
    var b = b0
    var x = a + (1 - invPhi) * (b - a)
    var w = x
    var v = x
    var sx = sample(x)
    var fx = cost(sx)
    var fw = fx
    var fv = fx
    var d = 0.0        // the last step taken
    var e = 0.0        // the step before last, which the parabolic step must beat
    for _ in 0..<goldenSectionCap {
        if b - a < timeTolDays {
            return x - a0 < timeTolDays || b0 - x < timeTolDays ? nil : sx
        }
        let tol1 = max(timeTolDays / 16, 4 * Double.ulpOfOne * abs(x))
        let xm = (a + b) / 2
        var golden = true
        if abs(e) > tol1 {
            let r = (x - w) * (fx - fv)
            var q = (x - v) * (fx - fw)
            var p = (x - v) * q - (x - w) * r
            q = 2 * (q - r)
            if q > 0 { p = -p }
            q = abs(q)
            let eTemp = e
            e = d
            if (p / q).isFinite && abs(p) < abs(0.5 * q * eTemp) && p > q * (a - x) && p < q * (b - x) {
                d = p / q
                // Near an edge the parabola only re-proposes the best point; step across it instead.
                if x + d - a < 2 * tol1 || b - (x + d) < 2 * tol1 { d = xm >= x ? tol1 : -tol1 }
                golden = false
            }
        }
        if golden {
            e = x >= xm ? a - x : b - x
            d = (1 - invPhi) * e
        }
        let u = abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1)
        let su = sample(u)
        let fu = cost(su)
        if fu <= fx {
            if u >= x { a = x } else { b = x }
            v = w; fv = fw
            w = x; fw = fx
            x = u; fx = fu; sx = su
        } else {
            if u < x { a = u } else { b = u }
            if fu <= fw || w == x {
                v = w; fv = fw
                w = u; fw = fu
            } else if fu <= fv || v == x || v == w {
                v = u; fv = fu
            }
        }
    }
    return nil
}

/** Golden-section search of the extremum on `[a, b]`: slow, and safe on any curve shape. */
private func goldenExtremum(_ sample: Sampler, _ a: Double, _ b: Double, _ wantMax: Bool) -> Sample {
    var a = a
    var b = b
    var x1 = b - invPhi * (b - a)
    var x2 = a + invPhi * (b - a)
    var s1 = sample(x1)
    var s2 = sample(x2)
    let score: (Sample) -> Double = { wantMax ? $0.altDeg : -$0.altDeg }
    var converged = false
    for _ in 0..<goldenSectionCap {
        if b - a < timeTolDays { converged = true; break }
        if score(s1) > score(s2) {
            b = x2; x2 = x1; s2 = s1
            x1 = b - invPhi * (b - a)
            s1 = sample(x1)
        } else {
            a = x1; x1 = x2; s1 = s2
            x2 = a + invPhi * (b - a)
            s2 = sample(x2)
        }
    }
    assertReached(converged, "golden-section extremum refinement")
    return score(s1) > score(s2) ? s1 : s2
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
private func solveCrossing(_ sample: Sampler, _ level: Level, _ s0: Sample, _ s1: Sample) -> Double {
    var a = s0.ut
    var b = s1.ut
    let belowAtA = offsetDeg(s0, level) < 0
    // Normalized to an ascending crossing. Endpoint geometry has already been evaluated.
    func f(_ ut: Double) -> Double {
        (belowAtA ? 1 : -1) * offsetDeg(
            ut == s0.ut ? s0 : ut == s1.ut ? s1 : sample(ut), level
        )
    }
    let targetDeg = level ?? (s0.riseSetAltDeg + s1.riseSetAltDeg) / 2
    if let secant = secantCrossing(f, a, b, s0, s1, targetDeg) { return secant }
    if let root = search(f, a, b, 0.25, iterLimit: bisectionCap, what: "altitude crossing") {
        // A derivative-based estimate alone does not establish a time bound.
        // Accept only a verified half-second bracket, including near grazes.
        let left = max(a, root - timeTolDays / 4)
        let right = min(b, root + timeTolDays / 4)
        if f(left) < 0 && f(right) >= 0 { return (left + right) / 2 }
    }
    for _ in 0..<bisectionCap {
        if b - a < timeTolDays { return (a + b) / 2 }
        let mid = (a + b) / 2
        if (offsetDeg(sample(mid), level) < 0) == belowAtA { a = mid } else { b = mid }
    }
    assertReached(false, "crossing bisection")
    return (a + b) / 2
}

/**
 * Secant refinement of the ascending crossing of `f` on `[a, b]`, started from
 * the half cosine that the sine of altitude follows between two extrema.
 * Returns the root inside a proven half-second bracket, or `nil` when the
 * caller should run the bracketed search.
 */
private func secantCrossing(
    _ f: (Double) -> Double, _ a: Double, _ b: Double, _ s0: Sample, _ s1: Sample, _ targetDeg: Double
) -> Double? {
    // sin(alt) ≈ c + amp·cos(π (t − a) / (b − a)) passes through both extrema; a
    // constant declination and no parallax would make it exact.
    let g0 = sin(s0.altDeg * DEG2RAD)
    let g1 = sin(s1.altDeg * DEG2RAD)
    let c = (g0 + g1) / 2
    let amp = (g0 - g1) / 2
    let ratio = (sin(targetDeg * DEG2RAD) - c) / amp
    if !(abs(ratio) < 1) { return nil }
    let theta = acos(ratio)
    var t = a + theta * (b - a) / Double.pi
    var slope = abs(amp) * sin(theta) * Double.pi / (b - a) / cos(targetDeg * DEG2RAD) * RAD2DEG
    var ft = f(t)
    for _ in 0..<secantCap {
        let step = -ft / slope
        if !step.isFinite { return nil }
        if abs(step) < timeTolDays / 4 {
            // The last sign says which side the root is on: prove a half-second
            // bracket there, then report the secant root itself, held inside the
            // bracket, so the answer does not jump with the side the probe picked.
            if ft < 0 {
                let right = min(b, t + timeTolDays / 2)
                return f(right) >= 0 ? min(t + step, right) : nil
            }
            let left = max(a, t - timeTolDays / 2)
            return f(left) < 0 ? max(left, t + step) : nil
        }
        let next = t + step
        if next <= a || next >= b { return nil }
        let fNext = f(next)
        slope = (fNext - ft) / (next - t)
        t = next
        ft = fNext
    }
    return nil
}

// ------------------------------------------------------ the altitude search

private struct LevelSpec<K: Sendable>: Sendable { let level: Level; let rising: K; let falling: K }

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
private func searchAltitudeEvents<K>(
    sample: @escaping Sampler,
    levels: [LevelSpec<K>],
    transitKind: K?,
    lowerTransitKind: K?,
    startUt: Double,
    endUt: Double,
    haRateDegPerDay: Double,
    cycleDays: Double,
    flatCycle: Bool, minimumUt: Double = minUt
) throws -> [(time: Date, kind: K)] {
    let halfWidthDays = flatCycle ? cycleDays / 2 : extremumHalfWidthDays
    var found: [(ut: Double, kind: K)] = []
    func emit(_ ut: Double, _ kind: K) {
        let q = quantizedUt(ut)
        if q >= startUt && q < endUt { found.append((ut, kind)) }   // half-open [start, end), judged on the reported instant
    }

    // The chain's first point need not be an extremum: between any instant and
    // the next extremum after it the altitude is already monotonic.
    var s0 = sample(max(minimumUt, startUt - cycleDays))
    let firstMax = nextHourAngle(sample, s0.ut, 0, haRateDegPerDay)
    let firstMin = nextHourAngle(sample, s0.ut, 180, haRateDegPerDay)
    var nextIsMax = firstMax <= firstMin
    var nextEst = nextIsMax ? firstMax : firstMin

    // A polar sample inside the graze tolerance can lie on a continuous
    // slope. Compare the definite sides around it to distinguish a crossing.
    var previous = Array(repeating: s0, count: levels.count)
    var pending = false
    let stepCap = Int((2 * (endUt - s0.ut) / cycleDays).rounded(.up)) + 8
    var steps = 0
    while (s0.ut < endUt || pending) && s0.ut < maxUt {
        assertReached(steps < stepCap, "extremum chain")
        steps += 1
        let atRangeEnd = nextEst >= maxUt
        // At the supported-interval edge the boundary instant stands in for the
        // extremum we are not allowed to probe past. The segment up to it is
        // still monotonic, so any crossing inside the window is still found.
        let s1 = atRangeEnd ? sample(maxUt)
            : levels.isEmpty ? sample(nextEst)
            : refineExtremum(sample, nextEst, nextIsMax, halfWidthDays, s0.ut, flatCycle)
        assertReached(s1.ut > s0.ut, "extremum chain ordering")

        pending = false
        let canEmit = quantizedUt(s1.ut) >= startUt
        for (i, spec) in levels.enumerated() {
            let sign = crossingSign(s1, spec.level)
            if sign == 0 { pending = true; continue }
            let left = previous[i]
            previous[i] = s1
            if canEmit && crossingSign(left, spec.level) * sign < 0 {
                emit(solveCrossing(sample, spec.level, left, s1), sign > 0 ? spec.rising : spec.falling)
            }
        }
        if let transit = nextIsMax ? transitKind : lowerTransitKind, !atRangeEnd { emit(nextEst, transit) }

        s0 = s1
        if atRangeEnd { break }
        nextIsMax.toggle()
        nextEst = nextHourAngle(sample, nextEst, nextIsMax ? 0 : 180, haRateDegPerDay)
    }

    found.sort { $0.ut < $1.ut }
    return try found.map { (try normalized(dateFromUt($0.ut)), $0.kind) }
}

private let sunLevels: [LevelSpec<SunEventKind>] = [
    LevelSpec(level: nil, rising: .rise, falling: .set),
    LevelSpec(level: civilAltDeg, rising: .civilDawn, falling: .civilDusk),
    LevelSpec(level: nauticalAltDeg, rising: .nauticalDawn, falling: .nauticalDusk),
    LevelSpec(level: astroAltDeg, rising: .astroDawn, falling: .astroDusk),
]

private let moonLevels: [LevelSpec<MoonEventKind>] = [
    LevelSpec(level: nil, rising: .rise, falling: .set),
]

private func flatCycle(_ observer: Observer) -> Bool {
    abs(observer.latitudeDeg) >= flatCycleLatitudeDeg
}

/// Whether the Sun's upper limb is above the modeled horizon, using the sunrise/set convention.
public func sunIsUp(_ time: Date, observer: Observer, heightAboveGroundM: Double = 0) throws -> Bool {
    let time = try normalized(time)
    try assertSupported(time)
    let dip = try horizonDip(observer: observer, heightAboveGroundM: heightAboveGroundM)
    let sample = sunSampler(observer, dip)(utDays(time))
    return sample.altDeg > sample.riseSetAltDeg
}

/**
 * Sun rise, set, the three twilights and upper transit within the half-open
 * window `[from, to)`, sorted ascending.
 *
 * Rise and set use the supplied horizon dip minus (34′ + the
 * Sun's true semidiameter at distance) — the upper-limb convention with the
 * actual disc, the same rule the Moon gets; the twilights are centre altitude
 * −6°, −12° and −18° with no refraction term; transit is local hour angle
 * zero. An empty list is a valid answer — polar day and polar night drop
 * the crossings — while transit is reported regardless of whether the Sun is
 * above the horizon when it happens.
 */
public func sunEvents(from startUtc: Date, to endUtc: Date, observer: Observer, heightAboveGroundM: Double = 0) throws -> [SunEvent] {
    let startUtc = try normalized(startUtc)
    let endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    let dip = try horizonDip(observer: observer, heightAboveGroundM: heightAboveGroundM)
    if startUtc >= endUtc { return [] }
    let raw = try searchAltitudeEvents(
        sample: sunSampler(observer, dip), levels: sunLevels, transitKind: .transit, lowerTransitKind: nil,
        startUt: utDays(startUtc), endUt: utDays(endUtc),
        haRateDegPerDay: sunHaRateDegPerDay, cycleDays: sunCycleDays,
        flatCycle: flatCycle(observer)
    )
    return raw.map { SunEvent(time: $0.time, kind: $0.kind) }
}

/**
 * Moonrise and moonset within the half-open window `[from, to)`, sorted
 * ascending — the apparent topocentric upper limb crossing the horizon, so
 * refraction (34′), topocentric parallax and the true semidiameter at the
 * Moon's distance are all included — the same upper-limb rule as the Sun's.
 * An empty list is a valid answer.
 */
public func moonEvents(from startUtc: Date, to endUtc: Date, observer: Observer, heightAboveGroundM: Double = 0) throws -> [MoonEvent] {
    let startUtc = try normalized(startUtc)
    let endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    let dip = try horizonDip(observer: observer, heightAboveGroundM: heightAboveGroundM)
    if startUtc >= endUtc { return [] }
    let raw = try searchAltitudeEvents(
        sample: moonSampler(observer, dip), levels: moonLevels, transitKind: nil, lowerTransitKind: nil,
        startUt: utDays(startUtc), endUt: utDays(endUtc),
        haRateDegPerDay: moonHaRateDegPerDay, cycleDays: moonCycleDays,
        flatCycle: flatCycle(observer)
    )
    return raw.map { MoonEvent(time: $0.time, kind: $0.kind) }
}

/// Rise/set of a point center at geometric altitude horizonDip minus 34 arcminutes.
public func planetEvents(_ planet: Planet, from startUtc: Date, to endUtc: Date, observer: Observer, heightAboveGroundM: Double = 0) throws -> [PlanetEvent] {
    try assertSkyPlanet(planet)
    let startUtc = try normalized(startUtc), endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    let dip = try horizonDip(observer: observer, heightAboveGroundM: heightAboveGroundM)
    if startUtc >= endUtc { return [] }
    let cycleDays = 0.9972695717592592
    let raw = try searchAltitudeEvents(sample: planetSampler(planet, observer, dip), levels: moonLevels, transitKind: nil, lowerTransitKind: nil,
        startUt: utDays(startUtc), endUt: utDays(endUtc), haRateDegPerDay: 360/cycleDays, cycleDays: cycleDays, flatCycle: flatCycle(observer))
    return raw.map { PlanetEvent(time: $0.time, kind: $0.kind == .rise ? .rise : .set) }
}

/**
 * The Sun's unrefracted geometric center crossing `altitudeDeg` within the
 * half-open window `[from, to)`, sorted ascending: `rising` upward, `falling`
 * downward. The twilight convention, so `-6` returns the civil twilight
 * instants. A window with no crossing, as in polar day or night, returns an
 * empty list.
 */
public func sunAltitudeEvents(from startUtc: Date, to endUtc: Date, observer: Observer, altitudeDeg: Double) throws -> [AltitudeEvent] {
    guard altitudeDeg >= -90 && altitudeDeg <= 90 else { throw AlmanacError.invalidArgument("altitudeDeg \(altitudeDeg)") }
    let startUtc = try normalized(startUtc)
    let endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    if startUtc >= endUtc { return [] }
    let raw = try searchAltitudeEvents(
        sample: sunSampler(observer, 0), levels: [LevelSpec<AltitudeEventKind>(level: altitudeDeg, rising: .rising, falling: .falling)],
        transitKind: nil, lowerTransitKind: nil,
        startUt: utDays(startUtc), endUt: utDays(endUtc),
        haRateDegPerDay: sunHaRateDegPerDay, cycleDays: sunCycleDays,
        flatCycle: flatCycle(observer)
    )
    return raw.map { AltitudeEvent(time: $0.time, kind: $0.kind) }
}

/**
 * The Sun's upper (local hour angle 0) and lower (180°) transits within the
 * half-open window `[from, to)`, sorted ascending, whether or not the Sun is
 * above the horizon. The upper transit is `sunEvents`' `transit`.
 */
public func sunTransits(from startUtc: Date, to endUtc: Date, observer: Observer) throws -> [TransitEvent] {
    let startUtc = try normalized(startUtc)
    let endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    if startUtc >= endUtc { return [] }
    let raw = try searchAltitudeEvents(
        sample: sunSampler(observer, 0), levels: [LevelSpec<TransitEventKind>](), transitKind: .upper, lowerTransitKind: .lower,
        startUt: utDays(startUtc), endUt: utDays(endUtc),
        haRateDegPerDay: sunHaRateDegPerDay, cycleDays: sunCycleDays,
        flatCycle: flatCycle(observer)
    )
    return raw.map { TransitEvent(time: $0.time, kind: $0.kind) }
}

/**
 * The Moon's upper and lower transits within the half-open window `[from, to)`,
 * sorted ascending, from the topocentric hour angle, so parallax is included,
 * whether or not the Moon is above the horizon.
 */
// Windows begin as early as 1949-12-29 UTC. Seed one millisecond earlier to include a crossing rounded to midnight.
public func moonTransits(from startUtc: Date, to endUtc: Date, observer: Observer) throws -> [TransitEvent] {
    let startUtc = try normalized(startUtc)
    let endUtc = try normalized(endUtc)
    try assertSupported(startUtc, minimum: moonTransitMin)
    try assertSupportedWindowEnd(endUtc, minimum: moonTransitMin)
    if startUtc >= endUtc { return [] }
    let raw = try searchAltitudeEvents(
        sample: moonSampler(observer, 0), levels: [LevelSpec<TransitEventKind>](), transitKind: .upper, lowerTransitKind: .lower,
        startUt: utDays(startUtc), endUt: utDays(endUtc),
        haRateDegPerDay: moonHaRateDegPerDay, cycleDays: moonCycleDays,
        flatCycle: flatCycle(observer), minimumUt: utDays(moonTransitMin.addingTimeInterval(-0.001))
    )
    return raw.map { TransitEvent(time: $0.time, kind: $0.kind) }
}

// -------------------------------------------------------------- moon phases

/**
 * UPSTREAM: `MEAN_SYNODIC_MONTH`, astronomy.ts line 129. The elongation it
 * searches is `moonPhaseDeg` (Illumination.swift), apparent on both sides per
 * the spec's moon-phase definition — upstream's `PairLongitude` uses
 * geometric longitudes, which sit a flat ~40 s off the USNO catalogue.
 */
let meanSynodicMonth = 29.530588
private let phaseNames: [MoonPhaseName] = [.new, .firstQuarter, .full, .lastQuarter]

private struct QuadRoot { let t: Double; let dfdt: Double }

/** UPSTREAM: `QuadInterp`, astronomy.ts ~4528. */
private func quadInterp(_ tm: Double, _ dt: Double, _ fa: Double, _ fm: Double, _ fb: Double) -> QuadRoot? {
    let q = (fb + fa) / 2 - fm
    let r = (fb - fa) / 2
    let s = fm
    var x: Double

    if q == 0 {
        if r == 0 { return nil }               // horizontal line: no progress possible
        x = -s / r
        if x < -1 || x > 1 { return nil }
    } else {
        let u = r * r - 4 * q * s
        if u <= 0 { return nil }
        let ru = u.squareRoot()
        let x1 = (-r + ru) / (2 * q)
        let x2 = (-r - ru) / (2 * q)
        if -1 <= x1 && x1 <= 1 {
            if -1 <= x2 && x2 <= 1 { return nil }
            x = x1
        } else if -1 <= x2 && x2 <= 1 {
            x = x2
        } else {
            return nil
        }
    }
    return QuadRoot(t: tm + x * dt, dfdt: (2 * q * x + r) / dt)
}

/**
 * UPSTREAM: `Search`, astronomy.ts ~4634 — bisection with quadratic
 * acceleration for the ascending zero crossing of `f` in `[t1, t2]`. Times are
 * days since J2000 UT rather than upstream's `AstroTime`.
 *
 * INTERNAL, shared with Eclipse.swift's shadow searches — not `private`. `what`
 * labels a non-convergence failure so an eclipse-side search doesn't report
 * itself as a moon-phase one.
 */
func search(
    _ f: (Double) -> Double, _ t1In: Double, _ t2In: Double, _ dtToleranceSeconds: Double,
    iterLimit: Int = moonPhaseIterCap, what: String = "moon-phase search"
) -> Double? {
    let dtDays = abs(dtToleranceSeconds * secondDays)
    var t1 = t1In, t2 = t2In
    var f1 = f(t1)
    var f2 = f(t2)
    var fmid = Double.nan
    var calcFmid = true

    var iter = 0
    while true {
        assertReached(iter < iterLimit, what)
        iter += 1
        let tmid = (t1 + t2) / 2
        let dt = tmid - t1
        // A caller may clip the initial bracket to a short range. Small
        // width alone does not prove that it contains an ascending root.
        if abs(dt) < dtDays { return f1 <= 0 && f2 >= 0 ? tmid : nil }

        if calcFmid { fmid = f(tmid) } else { calcFmid = true }

        if let q = quadInterp(tmid, t2 - tmid, f1, fmid, f2), q.dfdt != 0 {
            let fq = f(q.t)
            if abs(fq / q.dfdt) < dtDays { return q.t }
            let dtGuess = 1.2 * abs(fq / q.dfdt)
            if dtGuess < dt / 10 {
                let tleft = q.t - dtGuess
                let tright = q.t + dtGuess
                if (tleft - t1) * (tleft - t2) < 0 && (tright - t1) * (tright - t2) < 0 {
                    let fleft = f(tleft)
                    let fright = f(tright)
                    if fleft < 0 && fright >= 0 {
                        f1 = fleft; f2 = fright; t1 = tleft; t2 = tright
                        fmid = fq; calcFmid = false
                        continue
                    }
                }
            }
        }

        if f1 < 0 && fmid >= 0 { t2 = tmid; f2 = fmid; continue }
        if fmid < 0 && f2 >= 0 { t1 = tmid; f1 = fmid; continue }
        return nil    // no ascending crossing here, or the window is too wide
    }
}

/**
 * UPSTREAM: `SearchMoonPhase`, astronomy.ts ~5260 — a negative limit searches
 * backward. The phase repeats every synodic month, so the
 * time of the next occurrence is predicted from the current offset and then
 * bracketed ±1.5 days: the Moon's eccentricity has been seen to move a quarter
 * more than 0.9 days off the simple prediction.
 *
 * INTERNAL, shared with Eclipse.swift's full-moon probe — not `private`.
 */
func searchMoonPhase(_ targetLonDeg: Double, _ startUt: Double, _ limitDays: Double) -> Double? {
    let moonOffset: (Double) -> Double = { ut in angleOffset(moonPhaseDeg(ttDaysFromUt(ut)) - targetLonDeg) }
    let uncertainty = 1.5
    var ya = moonOffset(startUt)
    let dt1: Double, dt2: Double
    if limitDays < 0 {
        if ya < 0 { ya += 360 }
        let estDt = -(meanSynodicMonth * ya) / 360
        dt2 = estDt + uncertainty
        if dt2 < limitDays { return nil }
        dt1 = max(limitDays, estDt - uncertainty)
    } else {
        if ya > 0 { ya -= 360 }
        let estDt = -(meanSynodicMonth * ya) / 360
        dt1 = estDt - uncertainty
        if dt1 > limitDays { return nil }
        dt2 = min(limitDays, estDt + uncertainty)
    }
    return search(moonOffset, startUt + dt1, startUt + dt2, 0.1)
}

/**
 * The four quarter moon phases within the half-open window `[from, to)`,
 * sorted ascending.
 *
 * A phase is the instant the Moon's geocentric ecliptic longitude leads the
 * Sun's by 0° (new), 90° (first quarter), 180° (full) or 270° (last quarter).
 */
public func searchMoonPhases(from startUtc: Date, to endUtc: Date) throws -> [MoonPhaseEvent] {
    let startUtc = try normalized(startUtc)
    let endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    if startUtc >= endUtc { return [] }

    let startUt = utDays(startUtc)
    let endUt = utDays(endUtc)
    var events: [MoonPhaseEvent] = []

    // UPSTREAM `SearchMoonQuarter` finds the first quarter strictly after its
    // argument, so the walk starts a day early: a phase landing exactly on
    // startUtc belongs to this half-open window.
    var probeUt = clampUt(startUt - 1)
    var quarter = (Int((moonPhaseDeg(ttDaysFromUt(probeUt)) / 90).rounded(.down)) + 1) % 4

    while true {
        let result = searchMoonPhase(90 * Double(quarter), probeUt, 10)
        assertReached(result != nil, "moon quarter search")
        guard let ut = result else { break }
        let q = quantizedUt(ut)   // judge the half-open bounds on the reported instant, not the raw root
        if q >= endUt { break }
        if q >= startUt {
            events.append(MoonPhaseEvent(time: try normalized(dateFromUt(ut)), phase: phaseNames[quarter]))
        }
        // UPSTREAM `NextMoonQuarter`: skip 6 days, under the smallest observed
        // quarter-to-quarter interval, so the next search cannot re-find this one.
        probeUt = ut + 6
        quarter = (quarter + 1) % 4
    }
    return events
}
