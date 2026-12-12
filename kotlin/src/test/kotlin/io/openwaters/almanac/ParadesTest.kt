package io.openwaters.almanac

import java.time.Instant
import kotlin.math.abs
import kotlin.test.*
import kotlinx.serialization.json.*

internal class ParadesTest {
    private val reference = fixture("planets/parades").obj()
    private val site = reference.getValue("observer").obj().observer()
    private val start = reference.instant("startUtc")
    private val end = reference.instant("endUtc")
    private val pole = Observer(90.0, 0.0)

    @Test fun independentHorizonsGridsAndSnapshotValues() {
        val found = planetParades(start, end, site, reference.getValue("minimumPlanets").jsonPrimitive.int)
        val expected = reference.array("windows")
        assertEquals(expected.size, found.size)
        for ((i, window) in found.withIndex()) {
            val row = expected[i].obj()
            assertTrue(abs(window.startUtc.toEpochMilli() - row.instant("startUtc").toEpochMilli()) < 60_000)
            assertTrue(abs(window.endUtc.toEpochMilli() - row.instant("endUtc").toEpochMilli()) < 60_000)
            assertEquals(row.array("planets").map { it.jsonPrimitive.content }, window.planets.map { it.planet.toString() })
            val t = window.representativeTime
            assertEquals(window.startUtc.plusMillis((window.endUtc.toEpochMilli() - window.startUtc.toEpochMilli()) / 2), t)
            for (p in window.planets) {
                val light = planetIllumination(p.planet, t)
                assertEquals(ParadePlanet(p.planet, planetAltAz(p.planet, t, site).altDeg, light.elongationDeg, light.magnitude), p)
            }
        }
    }

    @Test fun venusSettingKeepsTheTwoPlanetWindowOpen() {
        val two = planetParades(start, end, site, 2)
        val three = planetParades(start, end, site, 3)
        val sets = planetEvents(Planet.URANUS, start, end, site).filter { it.kind == PlanetEventKind.SET }
        assertEquals(2, two.size)
        for ((i, window) in two.withIndex()) {
            assertEquals(three[i].copy(endUtc = sets[i].time), window)
            val tail = planetParades(three[i].endUtc, window.endUtc, site, 2).single()
            assertEquals(listOf(Planet.JUPITER, Planet.URANUS), tail.planets.map { it.planet })
        }
    }

    @Test fun twilightAndEyeHeightMoveDifferentBoundaries() {
        val normal = planetParades(start, end, site, 3)
        val raised = planetParades(start, end, site, 3, heightAboveGroundM = 100.0)
        val darker = planetParades(start, end, site, 3, sunAltitudeDeg = -12.0)
        val dusk = sunAltitudeEvents(start, end, site, -12.0).filter { it.kind == AltitudeEventKind.FALLING }
        assertEquals(dusk.map { it.time }, darker.map { it.startUtc })
        for ((i, window) in normal.withIndex()) {
            assertEquals(window.startUtc, raised[i].startUtc)
            assertTrue(window.endUtc < raised[i].endUtc)
            assertTrue(window.startUtc < darker[i].startUtc)
            assertEquals(window.endUtc, darker[i].endUtc)
        }
    }

    @Test fun simultaneousDuskAndSetCannotCreateAnInstantaneousWindow() {
        val dayEnd = start.plusSeconds(86400)
        val set = planetEvents(Planet.VENUS, start, dayEnd, site).single { it.kind == PlanetEventKind.SET }.time
        // Choose a twilight crossing in the middle of Venus's reported set millisecond.
        val level = sunSampler(site, 0.0)(utDays(set) + 0.5 / 86400000).altDeg
        assertEquals(set, sunAltitudeEvents(start, dayEnd, site, level).first().time)
        assertTrue(planetParades(start, dayEnd, site, 3, level).isEmpty())
        val two = planetParades(start, dayEnd, site, 2, level).single()
        assertEquals(set, two.startUtc)
        assertEquals(listOf(Planet.JUPITER, Planet.URANUS), two.planets.map { it.planet })
    }

    @Test fun clipsToTheMillisecondAtBothBoundaries() {
        val windows = planetParades(start, end, site, 3)
        for (split in listOf(windows.first().startUtc, windows.first().endUtc))
            assertEquals(windows, planetParades(start, split, site, 3) + planetParades(split, end, site, 3))
        for (w in windows) {
            val a = w.startUtc
            val b = w.endUtc
            assertEquals(w, planetParades(a, b, site, 3).single())
            assertTrue(planetParades(a.minusMillis(1), a, site, 3).isEmpty())
            assertTrue(planetParades(b, b.plusMillis(1), site, 3).isEmpty())
            for (t in listOf(a, b.minusMillis(1))) {
                val clipped = planetParades(t, t.plusMillis(1), site, 3).single()
                assertEquals(t, clipped.startUtc)
                assertEquals(t, clipped.representativeTime)
                assertEquals(t.plusMillis(1), clipped.endUtc)
            }
        }
    }

    @Test fun daylightSavingDaysRetainShortWindowsAndTiesFavorTheEarlierStretch() {
        val spring = Instant.parse("2025-03-09T00:00:00-08:00")
        val springEnd = Instant.parse("2025-03-10T00:00:00-07:00")
        val shortDay = planetParades(spring, springEnd, site, 3)
        assertEquals(2, shortDay.size)
        assertEquals(spring, shortDay.first().startUtc)
        assertEquals(springEnd, shortDay.last().endUtc)

        val fall = Instant.parse("2025-11-02T00:00:00-07:00")
        val fallEnd = Instant.parse("2025-11-03T00:00:00-08:00")
        val longDay = planetParades(fall, fallEnd, site, 4)
        assertEquals(4, longDay.size)
        assertEquals(fall, longDay.first().startUtc)
        assertEquals(fallEnd, longDay.last().endUtc)
        val set = planetEvents(Planet.MERCURY, fall, fallEnd, site).single { it.kind == PlanetEventKind.SET }.time
        val rise = planetEvents(Planet.URANUS, fall, fallEnd, site).single { it.kind == PlanetEventKind.RISE }.time
        assertEquals(set, longDay[1].endUtc)
        assertEquals(rise, longDay[2].startUtc)
        assertTrue(rise.toEpochMilli() - set.toEpochMilli() in 21_000L..22_000L)
        assertTrue(longDay[2].endUtc.toEpochMilli() - rise.toEpochMilli() in 17_000L..18_000L)

        // A three-planet window spans the gap. Clip both four-planet stretches to ten seconds.
        val tied = planetParades(set.minusSeconds(10), rise.plusSeconds(10), site, 3).single()
        assertEquals(set.minusSeconds(5), tied.representativeTime)
        assertEquals(longDay[1].planets.map { it.planet }, tied.planets.map { it.planet })
        val later = planetParades(set.minusSeconds(10), rise.plusSeconds(10).plusMillis(1), site, 3).single()
        assertEquals(rise.plusSeconds(5), later.representativeTime)
        assertEquals(longDay[2].planets.map { it.planet }, later.planets.map { it.planet })
    }

    @Test fun polarDayAndNightWithoutCrossingsSpanWeekBoundaries() {
        val winter = Instant.parse("2026-12-15T00:00:00Z")
        val winterEnd = winter.plusSeconds(11 * 86400L)
        val night = planetParades(winter, winterEnd, pole, 4, -18.0).single()
        assertEquals(winter, night.startUtc)
        assertEquals(winterEnd, night.endUtc)
        assertEquals(Instant.parse("2026-12-20T12:00:00Z"), night.representativeTime)
        assertEquals(listOf(Planet.MARS, Planet.JUPITER, Planet.SATURN, Planet.URANUS), night.planets.map { it.planet })
        assertTrue(planetParades(winter, winterEnd, pole, 7).isEmpty())
        assertTrue(planetParades(winter, winterEnd, pole, 1, -90.0).isEmpty())
        val summer = Instant.parse("2026-06-15T00:00:00Z")
        assertTrue(planetParades(summer, summer.plusSeconds(11 * 86400L), pole, 1, 0.0).isEmpty())
    }

    @Test fun polarDawnEndsAParadeEvenWhenAProbeLandsOnTheThreshold() {
        val a = Instant.parse("2026-03-05T00:00:00Z")
        val b = Instant.parse("2026-03-12T00:00:00Z")
        val dawn = sunAltitudeEvents(a, b, pole, -6.0).single().time
        val window = planetParades(a, b, Observer(90.0, -124.24), 2).single()
        assertEquals(a, window.startUtc)
        assertTrue(abs(window.endUtc.toEpochMilli() - dawn.toEpochMilli()) < 1000)
        assertEquals(listOf(Planet.JUPITER, Planet.URANUS), window.planets.map { it.planet })
    }

    @Test fun crossingOnAWeekBoundaryDoesNotExtendTheWindowIntoTheNextWeek() {
        val observer = Observer(90.0, -90.0)
        val a = Instant.parse("2025-12-25T00:00:00Z")
        val boundary = Instant.parse("2026-01-01T00:00:00Z")
        val b = Instant.parse("2026-01-08T00:00:00Z")
        val level = sunSampler(observer, 0.0)(utDays(boundary)).altDeg
        val window = planetParades(a, b, observer, 1, level).single()
        assertEquals(a, window.startUtc)
        assertTrue(abs(window.endUtc.toEpochMilli() - boundary.toEpochMilli()) <= 1, window.endUtc.toString())
        assertTrue(planetParades(boundary.plusMillis(1), b, observer, 1, level).isEmpty())
    }

    @Test fun solarGrazeAtTheWeekMidpointCannotMakeTheWholeWeekDark() {
        val a = Instant.parse("2025-12-18T01:00:00Z")
        val observer = Observer(48.0, 179.5462)
        assertTrue(planetParades(a, a.plusSeconds(3600), observer, 2, -65.43905).isEmpty())
    }

    @Test fun planetaryGrazeAtTheWeekMidpointCannotMakeAPlanetStayUp() {
        val a = Instant.parse("2026-07-09T00:00:00Z")
        val observer = Observer(-73.512971, 1.5933)
        assertTrue(planetParades(a, a.plusSeconds(11 * 3600L), observer, 3).isEmpty())
    }

    @Test fun supportedEdgesAndTimeClipBeforeTheUnixEpoch() {
        for (t in listOf(defaultSupportedStart, defaultSupportedEnd.minusMillis(1))) {
            val w = planetParades(t, t.plusMillis(1), pole, 1).single()
            assertEquals(t, w.startUtc)
            assertEquals(t.plusMillis(1), w.endUtc)
            assertEquals(t, w.representativeTime)
        }
        val w = planetParades(Instant.ofEpochMilli(-3).minusNanos(1), Instant.EPOCH.minusNanos(1), pole, 1).single()
        assertEquals(Instant.ofEpochMilli(-3), w.startUtc)
        assertEquals(Instant.ofEpochMilli(-2), w.representativeTime)
        assertEquals(Instant.EPOCH, w.endUtc)
    }

    @Test fun invalidInputPrecedesEmptyWindows() {
        assertTrue(planetParades(start, start, site, 3).isEmpty())
        assertTrue(planetParades(end, start, site, 3).isEmpty())
        for (n in listOf(0, 8)) assertFailsWith<IllegalArgumentException> { planetParades(start, start, site, n) }
        for (alt in listOf(-90.1, 0.1, Double.NaN, Double.POSITIVE_INFINITY))
            assertFailsWith<IllegalArgumentException> { planetParades(start, start, site, 3, alt) }
        for (eye in listOf(-1.0, 601.0, Double.NaN))
            assertFailsWith<IllegalArgumentException> { planetParades(start, start, site, 3, heightAboveGroundM = eye) }
        assertFailsWith<AlmanacOutOfRangeException> { planetParades(defaultSupportedEnd, start, site, 3) }
        assertFailsWith<AlmanacOutOfRangeException> { planetParades(start, defaultSupportedStart.minusMillis(1), site, 3) }
    }

    @Test fun yearOfFourPlanetWindowsFitsThePlanetaryPerformanceBudget() {
        val clock = System.nanoTime()
        val windows = planetParades(Instant.parse("2026-01-01T00:00:00Z"), Instant.parse("2027-01-01T00:00:00Z"), site, 4)
        assertTrue(windows.isNotEmpty() && windows.all { it.planets.size >= 4 })
        assertTrue(windows.all { it.startUtc <= it.representativeTime && it.representativeTime < it.endUtc })
        assertTrue(windows.zipWithNext().all { (a, b) -> a.endUtc < b.startUtc })
        assertTrue((System.nanoTime() - clock) / 1e9 < 10)
    }
}
