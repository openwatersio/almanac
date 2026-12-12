package io.openwaters.almanac

import java.time.Instant

/** Appearance at the representative time, with airless visual magnitude. */
public data class ParadePlanet(
    public val planet: Planet,
    public val altDeg: Double,
    public val elongationDeg: Double,
    public val magnitude: Double
)

/** A continuous half-open window. Membership is for [representativeTime]. */
public data class PlanetParade(
    public val startUtc: Instant,
    public val endUtc: Instant,
    public val representativeTime: Instant,
    public val planets: List<ParadePlanet>
)

private val SKY_PLANETS = Planet.entries.filter { it != Planet.EARTH }
private const val WEEK_MS = 7 * 86_400_000L

private data class StateChange(val ms: Long, val planet: Planet?, val above: Boolean)
private data class Stretch(val start: Long, val duration: Long, val planets: List<Planet>)

private fun snapshot(start: Long, end: Long, best: Stretch, observer: Observer): PlanetParade {
    val representativeTime = Instant.ofEpochMilli(best.start + best.duration / 2)
    val planets = best.planets.map { planet ->
        val altDeg = planetAltAz(planet, representativeTime, observer).altDeg
        val illumination = planetIllumination(planet, representativeTime)
        ParadePlanet(planet, altDeg, illumination.elongationDeg, illumination.magnitude)
    }
    return PlanetParade(Instant.ofEpochMilli(start), Instant.ofEpochMilli(end), representativeTime, planets)
}

/**
 * Find continuous windows with at least [minimumPlanets] (1–7) above the
 * rise/set horizon and the Sun below [sunAltitudeDeg] (−90 to 0, default −6).
 * Includes Uranus and Neptune. No angular spread or brightness filter.
 */
public fun planetParades(
    startUtc: Instant, endUtc: Instant, observer: Observer, minimumPlanets: Int,
    sunAltitudeDeg: Double = -6.0, heightAboveGroundM: Double = 0.0
): List<PlanetParade> {
    require(minimumPlanets in 1..SKY_PLANETS.size) { "minimumPlanets must be an integer from 1 to 7" }
    require(sunAltitudeDeg in -90.0..0.0) { "sunAltitudeDeg must be in [-90, 0]" }
    assertSupported(startUtc)
    assertSupportedWindowEnd(endUtc)
    val dip = horizonDip(observer, heightAboveGroundM)
    val start = normalized(startUtc).toEpochMilli()
    val end = normalized(endUtc).toEpochMilli()
    if (start >= end) return emptyList()

    val results = mutableListOf<PlanetParade>()
    val up = mutableSetOf<Planet>()
    var dark = false
    var cursor = start
    var windowStart = start
    var best: Stretch? = null

    // Equal timestamps leave no stretch to score, so simultaneous changes cannot split a window.
    fun advance(to: Long) {
        if (to <= cursor) return
        val previous = best
        if (dark && up.size >= minimumPlanets) {
            if (previous == null) windowStart = cursor
            val duration = to - cursor
            if (previous == null || up.size > previous.planets.size ||
                (up.size == previous.planets.size && duration > previous.duration)) {
                best = Stretch(cursor, duration, SKY_PLANETS.filter { it in up })
            }
        } else if (previous != null) {
            results.add(snapshot(windowStart, cursor, previous, observer))
            best = null
        }
        cursor = to
    }

    // Fixed bounds keep crossing times stable across split queries.
    val first = Math.floorDiv(start, WEEK_MS) * WEEK_MS
    for (week in first until end step WEEK_MS) {
        val a = Instant.ofEpochMilli(maxOf(week, SUPPORTED_MIN))
        val b = Instant.ofEpochMilli(minOf(week + WEEK_MS, SUPPORTED_MAX))
        val middleUt = (utDays(a) + utDays(b)) / 2
        val changes = mutableListOf<StateChange>()
        val sun = sunAltitudeEvents(a, b, observer, sunAltitudeDeg)
        // Reconcile the starting state each week. A crossing at a shared boundary can round
        // out of both adjacent searches when the two solver estimates differ by a fraction of a ms.
        if (sun.firstOrNull()?.time != a) {
            val above = if (sun.isNotEmpty()) sun.first().kind == AltitudeEventKind.FALLING
                        else aboveWithoutCrossing(sunSampler(observer, 0.0), sunAltitudeDeg, middleUt)
            changes.add(StateChange(a.toEpochMilli(), null, above))
        }
        for (e in sun) changes.add(StateChange(e.time.toEpochMilli(), null, e.kind == AltitudeEventKind.RISING))
        for (planet in SKY_PLANETS) {
            val events = planetEvents(planet, a, b, observer, heightAboveGroundM)
            if (events.firstOrNull()?.time != a) {
                val above = if (events.isNotEmpty()) events.first().kind == PlanetEventKind.SET
                            else aboveWithoutCrossing(planetSampler(planet, observer, dip), null, middleUt)
                changes.add(StateChange(a.toEpochMilli(), planet, above))
            }
            for (e in events) changes.add(StateChange(e.time.toEpochMilli(), planet, e.kind == PlanetEventKind.RISE))
        }
        changes.sortBy { it.ms }
        for ((ms, planet, above) in changes) {
            if (ms >= end) break
            val wasAbove = if (planet == null) !dark else planet in up
            if (wasAbove == above) continue
            advance(ms)
            if (planet == null) dark = !above
            else if (above) up.add(planet)
            else up.remove(planet)
        }
    }
    advance(end)
    best?.let { results.add(snapshot(windowStart, end, it, observer)) }
    return results
}
