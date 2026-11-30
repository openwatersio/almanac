package io.openwaters.almanac

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonPrimitive

class TidalAstronomyTest {
    @Test
    fun matchesSlackwaterReference() {
        val fixture = fixture("tidal-astronomy").obj()
        val keys = fixture.array("keys")
        for (sample in fixture.array("cases")) {
            val row = sample.obj()
            val time = row.instant("time")
            val state = tidalAstronomy(time)
            val arguments = listOf(
                state.ninety, state.s, state.h, state.p, state.N, state.pp, state.omega,
                state.i, state.I, state.xi, state.nu, state.nup, state.nupp, state.thMinusS, state.P
            )
            val expected = row.array("arguments")
            assertEquals(expected.size, arguments.size)
            for ((index, actual) in arguments.withIndex()) {
                val reference = expected[index].obj()
                val label = "${keys[index].jsonPrimitive.content} at $time"
                near(actual.value, reference.number("value"), 1e-6, label)
                if (reference.getValue("speed") == JsonNull) assertNull(actual.speed, label)
                else near(assertNotNull(actual.speed), reference.number("speed"), 1e-12, label)
            }
        }
    }

    @Test
    fun j2000Rates() {
        val state = tidalAstronomy(Instant.parse("2000-01-01T12:00:00Z"))
        near(assertNotNull(state.s.speed), 0.5490165198977413, 1e-12)
        near(assertNotNull(state.thMinusS.speed), 14.492052120109104, 1e-12)
        assertEquals(0.0, state.ninety.speed)
        assertEquals(0.0, state.i.speed)
    }

    @Test
    fun rejectsInstantsOutsideTimeClip() {
        assertFailsWith<AlmanacOutOfRangeException> {
            tidalAstronomy(Instant.ofEpochMilli(8_640_000_000_000_001L))
        }
        assertFailsWith<AlmanacOutOfRangeException> {
            tidalAstronomy(Instant.ofEpochMilli(-8_640_000_000_000_001L))
        }
    }
}
