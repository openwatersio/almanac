package io.openwaters.almanac

import java.time.Instant
import kotlin.math.abs
import kotlin.test.*
import kotlinx.serialization.json.*

internal class EarthApsidesTest {
    @Test fun pinnedOracleAndEveryMillisecondBoundary() {
        val start = Instant.ofEpochMilli(SUPPORTED_MIN)
        val end = Instant.ofEpochMilli(SUPPORTED_MAX)
        val all = earthApsides(start,end)
        val rows = fixture("raw/earth-apsides/reference").obj()["rows"]!!.jsonArray
        val horizons = fixture("apsides/horizons-earth-apsides").jsonArray
        val usno = fixture("apsides/usno-earth-apsides").jsonArray
        assertEquals(horizons.size,all.size)
        assertEquals(usno.size,all.size)
        assertEquals(302,all.size)
        assertEquals(rows.size,all.size)
        for ((i,a) in all.withIndex()) {
            val row = rows[i].obj()
            assertEquals(row.string("kind"),a.kind.toString())
            assertTrue(abs(a.time.toEpochMilli()-row.instant("utc").toEpochMilli()) < 2000)
            near(a.distanceKm,row.number("distanceKm"),0.001)
            // Horizons range-rate zeros are labeled in TT.
            val reference = horizons[i].obj()
            assertEquals(reference.string("kind"),a.kind.toString())
            val ttMs = Instant.parse("2000-01-01T12:00:00Z").toEpochMilli()+ttDaysFromUt(utDays(a.time))*86400000.0
            assertTrue(abs(ttMs-reference.instant("tt").toEpochMilli()) < 60000)
            near(a.distanceKm,reference.number("distanceKm"),5.0)
            // USNO rounds to the minute, and its Delta-T projection diverges after 2050.
            val published = usno[i].obj()
            assertEquals(published.string("kind"),a.kind.toString())
            val limit = if (published.string("utc") < "2050") 90000 else 150000
            assertTrue(abs(a.time.toEpochMilli()-published.instant("utc").toEpochMilli()) < limit)
            assertTrue(earthApsides(a.time.minusMillis(1),a.time).isEmpty())
            assertEquals(listOf(a),earthApsides(a.time,a.time.plusMillis(1)))
            val p = planetHeliocentricPosition(Planet.EARTH,a.time)
            // planetHeliocentricPosition keeps upstream's shortened radius series, about 2,070 km from the complete series at an apsis.
            near(kotlin.math.sqrt(p.xAu*p.xAu+p.yAu*p.yAu+p.zAu*p.zAu)*KM_PER_AU,a.distanceKm,2500.0)
        }
        assertTrue(all.zipWithNext().all { it.first.time < it.second.time && it.first.kind != it.second.kind })
        val split = Instant.parse("2026-04-01T00:00:00Z")
        assertEquals(all,earthApsides(start,split)+earthApsides(split,end))
        assertTrue(earthApsides(start,start).isEmpty())
        assertTrue(earthApsides(split,start).isEmpty())
        for ((a,b) in listOf(Instant.MIN to end,start to Instant.MAX,start.minusMillis(1) to end,start to end.plusMillis(1),end to start))
            assertFailsWith<AlmanacOutOfRangeException> { earthApsides(a,b) }
        assertEquals(earthApsides(Instant.ofEpochSecond(-1000),split),earthApsides(Instant.ofEpochSecond(-1001,999100000),split))
    }
}
