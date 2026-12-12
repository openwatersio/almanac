package io.openwaters.almanac

import java.time.Instant
import kotlin.math.*
import kotlin.test.*

internal class SearchEdgesTest {
    @Test fun eclipseExhaustionDistinguishesSupportedBoundaryFromModelFailure() {
        val anchor = Instant.parse("2026-01-01T00:00:00Z")
        assertFailsWith<AlmanacOutOfRangeException> { throw lunarSearchFailure(anchor,0L,SUPPORTED_MAX,1) }
        assertFailsWith<AlmanacOutOfRangeException> { throw lunarSearchFailure(anchor,SUPPORTED_MIN,0L,-1) }
        assertFailsWith<IllegalStateException> { throw lunarSearchFailure(anchor,anchor.toEpochMilli(),anchor.plusSeconds(730*86400L).toEpochMilli(),1) }
    }
    @Test fun quadraticInterpolationRejectsAbsentAmbiguousAndOutsideRoots() {
        assertNull(quadInterp(0.0,1.0,1.0,1.0,1.0))
        assertNull(quadInterp(0.0,1.0,1.0,2.0,3.0))
        assertNull(quadInterp(0.0,1.0,2.0,1.0,2.0))
        assertNull(quadInterp(0.0,1.0,.75,-.25,.75))
        assertNull(quadInterp(0.0,1.0,9.0,4.0,1.0))
        // Both real roots of this quadratic lie beyond the search interval.
        assertNull(search({ (it - 2) * (it - 3) }, -1.0, 1.0, 0.1))
        val descending = assertNotNull(quadInterp(0.0,1.0,3.0,0.0,-1.0))
        near(descending.t,0.0,0.0)
        assertTrue(descending.dfdt < 0)
    }
    @Test fun extremumAndCrossingFallbacksRemainBounded() {
        val invalid: Sampler = { Sample(it,Double.NaN,0.0,0.0) }
        assertNull(brentExtremum(invalid,0.0,Double.NaN,true))
        val left = Sample(0.0, -1.0, 0.0, 0.0)
        val right = Sample(1.0, 1.0, 0.0, 0.0)
        assertFailsWith<IllegalStateException> { crossingTime(invalid, 0.0, left, right.copy(ut = Double.NaN), 1) }
        assertFailsWith<IllegalStateException> { crossingTime(invalid, 0.0, left, right, 1) }
        for (slope in listOf(1.0,10.0,100.0,1000.0,10000.0)) {
            val sample: Sampler = { Sample(it,tanh(slope*(it-.313333333)),0.0,0.0) }
            assertEquals(dateFromUt(.313333333), crossingTime(sample, 0.0, sample(0.0), sample(1.0), 1))
        }
        val lo = dateFromUt(0.0).toEpochMilli() - 1
        val hi = dateFromUt(1.0).toEpochMilli() + 1
        for (value in listOf(Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY, 1e18, -1e18))
            assertNull(secantCrossing({ value }, lo, hi, left, right, 0.0))
        val middle = dateFromUt(0.5).toEpochMilli()
        assertNull(secantCrossing({ if (it == middle) -1e-12 else Double.POSITIVE_INFINITY }, lo, hi, left, right, 0.0))
        var solved = 0
        for (frequency in 1..60) {
            fun offset(ms: Long) = sin(frequency * utDays(Instant.ofEpochMilli(ms))) - .2
            val root = secantCrossing(::offset, lo, hi, left, right, 0.0) ?: continue
            assertTrue(root > lo && root < hi)
            assertTrue(offset(root) * offset(root + 1) <= 0)
            solved++
        }
        assertTrue(solved in 1..59)
    }

    @Test fun bisectionTruncatesFractionalMillisecondsTowardTheUnixEpoch() {
        // A constant altitude and a moving target force the cosine estimate to fail.
        for (time in listOf(Instant.parse("1960-01-01T00:00:00Z"), Instant.parse("2026-01-01T00:00:00Z"))) {
            val center = utDays(time)
            for (delta in listOf(-0.5, 0.0, 0.5)) {
                val root = center + delta / 86400000
                val sample: Sampler = { Sample(it, 0.0, 0.0, it - root) }
                // The asymmetric bracket makes the exact zero a later bisection probe.
                for (right in listOf(center + 1, center + 0.5)) {
                    val event = crossingTime(sample, null, sample(center - 1), sample(right), -1)
                    assertEquals(Instant.ofEpochMilli((time.toEpochMilli() + delta).toLong()), event)
                }
            }
        }
    }
    @Test fun poleAndAxisResidualValidation() {
        val shadow = calcShadow(1737.4,0.0,Vec3(.01,0.0,0.0),Vec3(1.0,0.0,0.0))
        assertEquals(90.0,geodeticPlace(shadow,ttDaysFromUt(0.0),0.0,0.0,1.0).latitudeDeg)
        assertEquals(-90.0,geodeticPlace(shadow,ttDaysFromUt(0.0),0.0,0.0,-1.0).latitudeDeg)
        assertFailsWith<IllegalStateException> { axisGround(shadow,DilatedAxis(ttDaysFromUt(0.0),Vec3(1.0,1.0,1.0),Vec3(0.0,0.0,0.0),3.0,0.0,0.0),1.0) }
    }
}
