package io.openwaters.almanac

import java.time.Instant
import kotlin.math.*

public enum class SunEventKind(private val rawValue: String) {
    RISE("rise"), SET("set"), CIVIL_DAWN("civilDawn"), CIVIL_DUSK("civilDusk"), NAUTICAL_DAWN("nauticalDawn"), NAUTICAL_DUSK("nauticalDusk"), ASTRO_DAWN("astroDawn"), ASTRO_DUSK("astroDusk"), TRANSIT("transit");
    override fun toString(): String = rawValue
}

public enum class MoonEventKind(private val rawValue: String) {
    RISE("rise"), SET("set");
    override fun toString(): String = rawValue
}

public enum class PlanetEventKind(private val rawValue: String) {
    RISE("rise"), SET("set");
    override fun toString(): String = rawValue
}

public enum class AltitudeEventKind(private val rawValue: String) {
    RISING("rising"), FALLING("falling");
    override fun toString(): String = rawValue
}

public enum class TransitEventKind(private val rawValue: String) {
    UPPER("upper"), LOWER("lower");
    override fun toString(): String = rawValue
}

public enum class MoonPhaseName(private val rawValue: String) {
    NEW("new"), FIRST_QUARTER("firstQuarter"), FULL("full"), LAST_QUARTER("lastQuarter");
    override fun toString(): String = rawValue
}

public data class SunEvent(public val time: Instant, public val kind: SunEventKind)
public data class MoonEvent(public val time: Instant, public val kind: MoonEventKind)
public data class PlanetEvent(public val time: Instant, public val kind: PlanetEventKind)
public data class AltitudeEvent(public val time: Instant, public val kind: AltitudeEventKind)
public data class TransitEvent(public val time: Instant, public val kind: TransitEventKind)
public data class MoonPhaseEvent(public val time: Instant, public val phase: MoonPhaseName)

internal val MOON_MEAN_RADIUS_KM = 1737.4
internal val SUN_RADIUS_KM = 695700.0
internal val MEAN_SYNODIC_MONTH = 29.530588
private val HORIZON_REFRACTION_DEG = 34.0 / 60
private val MOON_CYCLE_DAYS = 1.035050
private val MOON_HA_RATE_DEG_PER_DAY = 360 / MOON_CYCLE_DAYS
private val SECOND_DAYS = 1.0 / 86400
private val TIME_TOL_DAYS = SECOND_DAYS
private val TANGENT_EPS_DEG = 1e-6
private val EXTREMUM_HALF_WIDTH_DAYS = 2.0 / 24
private val GOLDEN_SECTION_CAP = 100
private val SECANT_CAP = 8
private val HOUR_ANGLE_ITER_CAP = 20
private val INV_PHI = 0.6180339887498949
internal val MIN_UT = utDays(Instant.ofEpochMilli(SUPPORTED_MIN))
internal val MAX_UT = utDays(Instant.ofEpochMilli(SUPPORTED_MAX))

internal fun clampUt(ut: Double): Double = if (ut < MIN_UT) MIN_UT else if (ut > MAX_UT) MAX_UT else ut
// Judge half-open windows on the TimeClipped instant because negative epochs truncate upward.
internal fun quantizedUt(ut: Double): Double = utDays(dateFromUt(ut))
internal fun assertReached(condition: Boolean, what: String) {
    if (!condition) error("almanac internal: $what did not converge")
}

internal data class Sample(val ut: Double, val altDeg: Double, val hourAngleDeg: Double, val riseSetAltDeg: Double)
internal typealias Sampler = (Double) -> Sample
private fun upperLimbTargetDeg(radiusKm: Double, distanceAu: Double): Double = -HORIZON_REFRACTION_DEG - RAD2DEG * asin(radiusKm / (distanceAu * KM_PER_AU))
internal fun sunSampler(observer: Observer, dip: Double): Sampler = { ut ->
    val p = topoAltAzUnrefracted(sunGeoVectorEqj(ttDaysFromUt(ut)), ut, observer)
    Sample(ut, p.altDeg, p.hourAngleDeg, dip + upperLimbTargetDeg(SUN_RADIUS_KM, p.distanceAu))
}
private fun moonSampler(observer: Observer, dip: Double): Sampler = { ut ->
    val p = topoAltAzUnrefracted(moonGeoVectorEqj(ttDaysFromUt(ut)), ut, observer)
    Sample(ut, p.altDeg, p.hourAngleDeg, dip + upperLimbTargetDeg(MOON_MEAN_RADIUS_KM, p.distanceAu))
}
internal fun planetSampler(planet: Planet, observer: Observer, dip: Double): Sampler = { ut ->
    val p = topoAltAzUnrefracted(planetGeoVectorEqj(planet, ttDaysFromUt(ut)), ut, observer)
    Sample(ut, p.altDeg, p.hourAngleDeg, dip - HORIZON_REFRACTION_DEG)
}
private fun offsetDeg(s: Sample, level: Double?): Double = s.altDeg - (level ?: s.riseSetAltDeg)

// A tangent at the midpoint can put that sample on the wrong side of the level.
// Use the farther of two samples half a day apart within the same crossing-free block.
internal fun aboveWithoutCrossing(sample: Sampler, level: Double?, middleUt: Double): Boolean {
    val a = offsetDeg(sample(middleUt), level)
    val b = offsetDeg(sample(middleUt + 0.5), level)
    return (if (abs(a) > abs(b)) a else b) > 0
}

private fun crossingSign(s: Sample, level: Double?): Int {
    val f = offsetDeg(s, level)
    // Only one side is available at a support limit. Treating the endpoint as
    // a graze could hide a shallow crossing just inside the supported range.
    if (s.ut == MIN_UT || s.ut == MAX_UT) return sign(f).toInt()
    return if (abs(f) <= TANGENT_EPS_DEG) 0 else sign(f).toInt()
}
internal fun angleOffset(diff: Double): Double {
    var offset = diff % 360
    if (offset <= -180) offset += 360
    else if (offset > 180) offset -= 360
    return offset
}
internal fun nextHourAngle(sample: Sampler, afterUt: Double, targetHaDeg: Double, rateDegPerDay: Double): Double {
    var deficit = ((targetHaDeg - sample(afterUt).hourAngleDeg) % 360 + 360) % 360
    if (deficit == 0.0) deficit = 360.0
    var ut = afterUt + deficit / rateDegPerDay
    repeat(HOUR_ANGLE_ITER_CAP) {
        val step = angleOffset(targetHaDeg - sample(ut).hourAngleDeg) / rateDegPerDay
        ut += step
        if (abs(step) < TIME_TOL_DAYS) return ut
    }
    error("almanac internal: hour-angle iteration did not converge")
}
private fun refineExtremum(sample: Sampler, a: Double, b: Double, wantMax: Boolean): Sample =
    brentExtremum(sample, a, b, wantMax) ?: goldenExtremum(sample, a, b, wantMax)

// Declination drift can put both a maximum and a minimum between successive
// transits. Find each reversal of the altitude slope before solving crossings.
private fun polarExtrema(sample: Sampler, a: Double, b: Double, visit: (Sample) -> Unit) {
    fun slope(ut: Double) = sample(clampUt(ut + 30 * SECOND_DAYS)).altDeg -
        sample(clampUt(ut - 30 * SECOND_DAYS)).altDeg
    val fa = slope(a)
    val fb = slope(b)
    var m = (a + b) / 2
    var fm = slope(m)
    // Two close turns can lie on the same side of the midpoint. If the
    // quadratic through the three slopes bends toward zero inside the
    // interval, check its prediction against the actual slope extremum.
    if (fa * fm > 0 && fb * fm > 0 && 2 * (fa - 2 * fm + fb) * sign(fm) > abs(fa - fb)) {
        val pivot = brentExtremum({ ut -> Sample(ut, slope(ut), 0.0, 0.0) }, a, b, fm < 0)
        if (pivot != null && pivot.altDeg * fm < 0) {
            m = pivot.ut
            fm = pivot.altDeg
        }
    }
    if ((fa > 0) != (fm > 0)) visit(refineExtremum(sample, a, m, fa > 0))
    if ((fm > 0) != (fb > 0)) visit(refineExtremum(sample, m, b, fm > 0))
}
internal fun brentExtremum(sample: Sampler, a0: Double, b0: Double, wantMax: Boolean): Sample? {
    val cost: (Sample) -> Double = { if (wantMax) -it.altDeg else it.altDeg }
    var a = a0
    var b = b0
    var x = a + (1 - INV_PHI) * (b - a)
    var w = x
    var v = x
    var sx = sample(x)
    var fx = cost(sx)
    var fw = fx
    var fv = fx
    var d = 0.0
    var e = 0.0
    repeat(GOLDEN_SECTION_CAP) {
        if (b - a < TIME_TOL_DAYS) return if (x - a0 < TIME_TOL_DAYS || b0 - x < TIME_TOL_DAYS) null else sx
        val tol1 = max(TIME_TOL_DAYS / 16, 4 * 2.220446049250313e-16 * abs(x))
        val xm = (a + b) / 2
        var golden = true
        if (abs(e) > tol1) {
            val r = (x - w) * (fx - fv)
            var q = (x - v) * (fx - fw)
            var p = (x - v) * q - (x - w) * r
            q = 2 * (q - r)
            if (q > 0) p = -p
            q = abs(q)
            val eTemp = e
            e = d
            if ((p / q).isFinite() && abs(p) < abs(0.5 * q * eTemp) && p > q * (a - x) && p < q * (b - x)) {
                d = p / q
                if (x + d - a < 2 * tol1 || b - (x + d) < 2 * tol1) d = if (xm >= x) tol1 else -tol1
                golden = false
            }
        }
        if (golden) {
            e = if (x >= xm) a - x else b - x
            d = (1 - INV_PHI) * e
        }
        val u = if (abs(d) >= tol1) x + d else x + (if (d >= 0) tol1 else -tol1)
        val su = sample(u)
        val fu = cost(su)
        if (fu <= fx) {
            if (u >= x) a = x else b = x
            v = w; fv = fw
            w = x; fw = fx
            x = u; fx = fu; sx = su
        } else {
            if (u < x) a = u else b = u
            if (fu <= fw || w == x) {
                v = w; fv = fw
                w = u; fw = fu
            } else if (fu <= fv || v == x || v == w) {
                v = u; fv = fu
            }
        }
    }
    return null
}
internal fun goldenExtremum(sample: Sampler, a0: Double, b0: Double, wantMax: Boolean): Sample {
    var a = a0
    var b = b0
    var x1 = b - INV_PHI * (b - a)
    var x2 = a + INV_PHI * (b - a)
    var s1 = sample(x1)
    var s2 = sample(x2)
    val score: (Sample) -> Double = { if (wantMax) it.altDeg else -it.altDeg }
    var converged = false
    for (i in 0 until GOLDEN_SECTION_CAP) {
        if (b - a < TIME_TOL_DAYS) { converged = true; break }
        if (score(s1) > score(s2)) {
            b = x2; x2 = x1; s2 = s1
            x1 = b - INV_PHI * (b - a)
            s1 = sample(x1)
        } else {
            a = x1; x1 = x2; s1 = s2
            x2 = a + INV_PHI * (b - a)
            s2 = sample(x2)
        }
    }
    assertReached(converged, "golden-section extremum refinement")
    return if (score(s1) > score(s2)) s1 else s2
}

// The sign normalizes both directions to an ascending crossing. Every query
// resolves the crossing on the same integer millisecond grid.
internal fun crossingTime(sample: Sampler, level: Double?, left: Sample, right: Sample, sign: Int): Instant {
    assertReached(left.ut < right.ut, "altitude crossing bracket")
    fun offset(ms: Long) = sign * offsetDeg(sample(utDays(Instant.ofEpochMilli(ms))), level)
    val targetDeg = level ?: ((left.riseSetAltDeg + right.riseSetAltDeg) / 2)
    var lo = dateFromUt(left.ut).toEpochMilli() - 1
    var hi = dateFromUt(right.ut).toEpochMilli() + 1
    val ms = secantCrossing(::offset, lo, hi, left, right, targetDeg)
    if (ms != null) return Instant.ofEpochMilli(ms)

    // A flat or asymmetric segment can defeat the cosine estimate. Bisect
    // the original bracket until its endpoints are adjacent milliseconds.
    while (hi - lo > 1) {
        val mid = Math.floorDiv(lo + hi, 2L)
        val f = offset(mid)
        assertReached(f.isFinite(), "altitude crossing")
        if (f == 0.0) return Instant.ofEpochMilli(mid)
        if (f < 0) lo = mid else hi = mid
    }
    return Instant.ofEpochMilli(if (lo >= 0) lo else hi) // TimeClip truncates toward zero.
}

// Start with a half cosine through the extrema. Accept a secant estimate
// only at an exact zero or between adjacent milliseconds of opposite sign.
internal fun secantCrossing(
    f: (Long) -> Double, lo: Long, hi: Long, s0: Sample, s1: Sample, targetDeg: Double
): Long? {
    val g0 = sin(s0.altDeg * DEG2RAD)
    val g1 = sin(s1.altDeg * DEG2RAD)
    val c = (g0 + g1) / 2
    val amp = (g0 - g1) / 2
    val ratio = (sin(targetDeg * DEG2RAD) - c) / amp
    if (!(abs(ratio) < 1)) return null
    val theta = acos(ratio)
    val span = s1.ut - s0.ut
    var ms = dateFromUt(s0.ut + theta * span / PI).toEpochMilli()
    var slope = abs(amp) * sin(theta) * PI / span / cos(targetDeg * DEG2RAD) * RAD2DEG
    var ft = f(ms)
    repeat(SECANT_CAP) {
        if (ft == 0.0) return ms
        val estimate = -ft * 86400000 / slope
        if (!estimate.isFinite()) return null
        var step = Math.round(estimate)
        // A sub-ms step still needs a probe on the other side.
        if (step == 0L) step = if (ft < 0) 1L else -1L
        // Check the step before adding it so a large estimate cannot overflow.
        if (step <= lo - ms || step >= hi - ms) return null
        val next = ms + step
        val fn = f(next)
        if (!fn.isFinite()) return null
        if (fn == 0.0) return next
        if (abs(step) == 1L && ft * fn < 0) return if (abs(ms) < abs(next)) ms else next
        slope = (fn - ft) * 86400000 / step
        ms = next
        ft = fn
    }
    return null
}

private data class LevelSpec<K>(val level: Double?, val rising: K, val falling: K)
private data class TimedEvent<K>(val time: Instant, val kind: K)
// Refined extrema make each segment monotonic, including both halves of a polar grazing pair.
private fun <K> searchAltitudeEvents(sample: Sampler, levels: List<LevelSpec<K>>, transitKind: K?, lowerTransitKind: K?, startUt: Double, endUt: Double, haRateDegPerDay: Double, cycleDays: Double, flatCycle: Boolean, minUt: Double = MIN_UT): List<TimedEvent<K>> {
    val found = mutableListOf<TimedEvent<K>>()
    fun emit(time: Instant, kind: K) {
        val q = utDays(time)
        if (q >= startUt && q < endUt) found.add(TimedEvent(time, kind))
    }
    var s0 = sample(max(minUt, startUt - cycleDays))
    val firstMax = nextHourAngle(sample, s0.ut, 0.0, haRateDegPerDay)
    val firstMin = nextHourAngle(sample, s0.ut, 180.0, haRateDegPerDay)
    var nextIsMax = firstMax <= firstMin
    var nextEst = if (nextIsMax) firstMax else firstMin
    // A flattened polar cycle can pass through the graze tolerance on a continuous slope.
    // Keep each level's last definite side until a new sample resolves a touch or a crossing.
    val previous = Array(levels.size) { s0 }
    var pending = false
    fun visit(s1: Sample) {
        pending = false
        val canEmit = quantizedUt(s1.ut) >= startUt
        for ((i, spec) in levels.withIndex()) {
            val sign = crossingSign(s1, spec.level)
            if (sign == 0) { pending = true; continue }
            val left = previous[i]
            previous[i] = s1
            if (canEmit && crossingSign(left, spec.level) * sign < 0)
                emit(crossingTime(sample, spec.level, left, s1, sign),
                    if (sign > 0) spec.rising else spec.falling)
        }
    }
    val stepCap = ceil(2 * (endUt - s0.ut) / cycleDays).toLong() + 8
    var steps = 0L
    while ((s0.ut < endUt || pending) && s0.ut < MAX_UT) {
        assertReached(steps++ < stepCap, "extremum chain")
        val atRangeEnd = nextEst >= MAX_UT
        val s1 = if (atRangeEnd || flatCycle || levels.isEmpty()) sample(min(nextEst, MAX_UT))
            else refineExtremum(sample, max(s0.ut, clampUt(nextEst - EXTREMUM_HALF_WIDTH_DAYS)),
                clampUt(nextEst + EXTREMUM_HALF_WIDTH_DAYS), nextIsMax)
        assertReached(s1.ut > s0.ut, "extremum chain ordering")
        if (flatCycle && levels.isNotEmpty()) polarExtrema(sample, s0.ut, s1.ut, ::visit)
        visit(s1)
        val transit = if (nextIsMax) transitKind else lowerTransitKind
        if (transit != null && !atRangeEnd) emit(dateFromUt(nextEst), transit)
        s0 = s1
        if (atRangeEnd) break
        nextIsMax = !nextIsMax
        nextEst = nextHourAngle(sample, nextEst, if (nextIsMax) 0.0 else 180.0, haRateDegPerDay)
    }
    found.sortBy { it.time }
    return found
}
private val SUN_LEVELS = listOf(
    LevelSpec(null, SunEventKind.RISE, SunEventKind.SET),
    LevelSpec(-6.0, SunEventKind.CIVIL_DAWN, SunEventKind.CIVIL_DUSK),
    LevelSpec(-12.0, SunEventKind.NAUTICAL_DAWN, SunEventKind.NAUTICAL_DUSK),
    LevelSpec(-18.0, SunEventKind.ASTRO_DAWN, SunEventKind.ASTRO_DUSK)
)
private fun flatCycle(observer: Observer): Boolean = abs(observer.latitudeDeg) >= 85

/** Whether the Sun's upper limb is above the modeled horizon, using the sunrise/set convention. */
public fun sunIsUp(time: Instant, observer: Observer, heightAboveGroundM: Double = 0.0): Boolean {
    assertSupported(time)
    val dip = horizonDip(observer, heightAboveGroundM)
    val sample = sunSampler(observer, dip)(utDays(time))
    return sample.altDeg > sample.riseSetAltDeg
}

public fun sunEvents(startUtc: Instant, endUtc: Instant, observer: Observer, heightAboveGroundM: Double = 0.0): List<SunEvent> {
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    val dip = horizonDip(observer, heightAboveGroundM)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    return searchAltitudeEvents(sunSampler(observer,dip),SUN_LEVELS,SunEventKind.TRANSIT,null,utDays(startUtc),utDays(endUtc),360.0,1.0,flatCycle(observer)).map { SunEvent(it.time,it.kind) }
}
public fun moonEvents(startUtc: Instant, endUtc: Instant, observer: Observer, heightAboveGroundM: Double = 0.0): List<MoonEvent> {
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    val dip = horizonDip(observer, heightAboveGroundM)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    return searchAltitudeEvents(moonSampler(observer,dip),listOf(LevelSpec(null,MoonEventKind.RISE,MoonEventKind.SET)),null,null,utDays(startUtc),utDays(endUtc),MOON_HA_RATE_DEG_PER_DAY,MOON_CYCLE_DAYS,flatCycle(observer)).map { MoonEvent(it.time,it.kind) }
}
public fun planetEvents(planet: Planet, startUtc: Instant, endUtc: Instant, observer: Observer, heightAboveGroundM: Double = 0.0): List<PlanetEvent> {
    assertPlanet(planet)
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    val dip = horizonDip(observer, heightAboveGroundM)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    val cycleDays = 0.9972695717592592
    return searchAltitudeEvents(planetSampler(planet,observer,dip),listOf(LevelSpec(null,PlanetEventKind.RISE,PlanetEventKind.SET)),null,null,utDays(startUtc),utDays(endUtc),360/cycleDays,cycleDays,flatCycle(observer)).map { PlanetEvent(it.time,it.kind) }
}
public fun sunAltitudeEvents(startUtc: Instant, endUtc: Instant, observer: Observer, altitudeDeg: Double): List<AltitudeEvent> {
    require(altitudeDeg.isFinite() && altitudeDeg in -90.0..90.0) { "altitudeDeg out of range: $altitudeDeg" }
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    return searchAltitudeEvents(sunSampler(observer,0.0),listOf(LevelSpec(altitudeDeg,AltitudeEventKind.RISING,AltitudeEventKind.FALLING)),null,null,utDays(startUtc),utDays(endUtc),360.0,1.0,flatCycle(observer)).map { AltitudeEvent(it.time,it.kind) }
}
public fun sunTransits(startUtc: Instant, endUtc: Instant, observer: Observer): List<TransitEvent> {
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    return searchAltitudeEvents(sunSampler(observer,0.0),emptyList(),TransitEventKind.UPPER,TransitEventKind.LOWER,utDays(startUtc),utDays(endUtc),360.0,1.0,flatCycle(observer)).map { TransitEvent(it.time,it.kind) }
}
// Windows begin as early as 1949-12-29 UTC. Seed one millisecond earlier to include a crossing rounded to midnight.
public fun moonTransits(startUtc: Instant, endUtc: Instant, observer: Observer): List<TransitEvent> {
    assertSupported(startUtc, MOON_TRANSIT_MIN)
    assertSupportedWindowEnd(endUtc, MOON_TRANSIT_MIN)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    return searchAltitudeEvents(moonSampler(observer,0.0),emptyList(),TransitEventKind.UPPER,TransitEventKind.LOWER,utDays(startUtc),utDays(endUtc),MOON_HA_RATE_DEG_PER_DAY,MOON_CYCLE_DAYS,flatCycle(observer), utDays(Instant.ofEpochMilli(MOON_TRANSIT_MIN - 1))).map { TransitEvent(it.time,it.kind) }
}
internal data class QuadRoot(val t: Double, val dfdt: Double)
// QuadInterp and Search: https://github.com/cosinekitty/astronomy/blob/865d3da7d8112bbc7911238052c6af4aaf877181/source/js/astronomy.ts#L4528
internal fun quadInterp(tm: Double, dt: Double, fa: Double, fm: Double, fb: Double): QuadRoot? {
    val Q = (fb + fa) / 2 - fm
    val R = (fb - fa) / 2
    val S = fm
    val x: Double
    if (Q == 0.0) {
        if (R == 0.0) return null
        x = -S / R
        if (x < -1 || x > 1) return null
    } else {
        val u = R*R - 4*Q*S
        if (u <= 0) return null
        val ru = sqrt(u)
        val x1 = (-R + ru) / (2 * Q)
        val x2 = (-R - ru) / (2 * Q)
        if (-1 <= x1 && x1 <= 1) {
            if (-1 <= x2 && x2 <= 1) return null
            x = x1
        } else if (-1 <= x2 && x2 <= 1) x = x2
        else return null
    }
    return QuadRoot(tm + x*dt, (2*Q*x + R)/dt)
}
internal fun search(f: (Double) -> Double, t1: Double, t2: Double, dtToleranceSeconds: Double, iterLimit: Int = 50, what: String = "moon-phase search"): Double? {
    var t1 = t1
    var t2 = t2
    val dtDays = abs(dtToleranceSeconds * SECOND_DAYS)
    var f1 = f(t1)
    var f2 = f(t2)
    var fmid = Double.NaN
    var calcFmid = true
    var iter = 0
    while (true) {
        assertReached(iter++ < iterLimit, what)
        val tmid = (t1 + t2) / 2
        val dt = tmid - t1
        if (abs(dt) < dtDays) return if (f1 <= 0 && f2 >= 0) tmid else null
        if (calcFmid) fmid = f(tmid) else calcFmid = true
        val q = quadInterp(tmid,t2-tmid,f1,fmid,f2)
        if (q != null && q.dfdt != 0.0) {
            val fq = f(q.t)
            if (abs(fq/q.dfdt) < dtDays) return q.t
            val dtGuess = 1.2 * abs(fq/q.dfdt)
            if (dtGuess < dt/10) {
                val tleft = q.t - dtGuess
                val tright = q.t + dtGuess
                if ((tleft-t1)*(tleft-t2) < 0 && (tright-t1)*(tright-t2) < 0) {
                    val fleft = f(tleft)
                    val fright = f(tright)
                    if (fleft < 0 && fright >= 0) {
                        f1 = fleft; f2 = fright; t1 = tleft; t2 = tright
                        fmid = fq; calcFmid = false
                        continue
                    }
                }
            }
        }
        if (f1 < 0 && fmid >= 0) { t2 = tmid; f2 = fmid; continue }
        if (fmid < 0 && f2 >= 0) { t1 = tmid; f1 = fmid; continue }
        return null
    }
}
internal fun searchMoonPhase(targetLonDeg: Double, startUt: Double, limitDays: Double): Double? {
    val moonOffset: (Double) -> Double = { angleOffset(moonPhaseDeg(ttDaysFromUt(it)) - targetLonDeg) }
    val uncertainty = 1.5
    var ya = moonOffset(startUt)
    val dt1: Double
    val dt2: Double
    if (limitDays < 0) {
        if (ya < 0) ya += 360
        val estDt = -(MEAN_SYNODIC_MONTH*ya)/360
        dt2 = estDt + uncertainty
        if (dt2 < limitDays) return null
        dt1 = max(limitDays, estDt - uncertainty)
    } else {
        if (ya > 0) ya -= 360
        val estDt = -(MEAN_SYNODIC_MONTH*ya)/360
        dt1 = estDt - uncertainty
        if (dt1 > limitDays) return null
        dt2 = min(limitDays, estDt + uncertainty)
    }
    return search(moonOffset,startUt+dt1,startUt+dt2,0.1)
}
public fun searchMoonPhases(startUtc: Instant, endUtc: Instant): List<MoonPhaseEvent> {
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    if (normalized(startUtc) >= normalized(endUtc)) return emptyList()
    val startUt = utDays(startUtc)
    val endUt = utDays(endUtc)
    val events = mutableListOf<MoonPhaseEvent>()
    var probeUt = clampUt(startUt-1)
    var quarter = (floor(moonPhaseDeg(ttDaysFromUt(probeUt))/90).toInt()+1)%4
    while (true) {
        val ut = checkNotNull(searchMoonPhase(90.0*quarter,probeUt,10.0)) { "almanac internal: moon quarter search did not converge" }
        val q = quantizedUt(ut)
        if (q >= endUt) break
        if (q >= startUt) events.add(MoonPhaseEvent(dateFromUt(ut),MoonPhaseName.entries[quarter]))
        probeUt = ut+6
        quarter = (quarter+1)%4
    }
    return events
}
