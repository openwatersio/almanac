package io.openwaters.almanac

import java.time.Instant
import kotlin.math.acos
import kotlin.math.atan
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.tan

/** Tidal angle in degrees and its rate in degrees per hour, where defined. */
@ConsistentCopyVisibility
public data class TidalArgument internal constructor(public val value: Double, public val speed: Double?)

@ConsistentCopyVisibility
public data class TidalAstronomy internal constructor(
    public val ninety: TidalArgument,
    public val s: TidalArgument,
    public val h: TidalArgument,
    public val p: TidalArgument,
    public val N: TidalArgument,
    public val pp: TidalArgument,
    public val omega: TidalArgument,
    public val i: TidalArgument,
    @get:JvmName("getSchuremanInclination")
    public val I: TidalArgument,
    public val xi: TidalArgument,
    public val nu: TidalArgument,
    public val nup: TidalArgument,
    public val nupp: TidalArgument,
    public val thMinusS: TidalArgument,
    @get:JvmName("getSchuremanPerigee")
    public val P: TidalArgument
)

// Slackwater's tidal polynomials at J2000. Obliquity follows Meeus 21.3.
private val lunarLongitude = doubleArrayOf(218.3164591, 481267.88134236, -0.0013268, 1.0 / 538841 - 1.0 / 65194000)
private val solarLongitude = doubleArrayOf(280.46645, 36000.76983, 0.0003032)
private val lunarPerigee = doubleArrayOf(83.353243, 4069.0137111, -0.0103238, -1.0 / 80053, 1.0 / 18999000)
private val lunarNode = doubleArrayOf(125.044555, -1934.1361849, 0.0020762, 1.0 / 467410, -1.0 / 60616000)
private val solarPerigee = doubleArrayOf(280.46645 - 357.5291, 36000.76932 - 35999.0503, 0.0003032 + 0.0001559, 0.00000048)
private val obliquity = doubleArrayOf(
    23 + 26.0 / 60 + 21.448 / 3600, -4680.93 / 3600, -1.55 / 3600, 1999.25 / 3600,
    -51.38 / 3600, -249.67 / 3600, -39.05 / 3600, 7.12 / 3600, 27.87 / 3600,
    5.79 / 3600, 2.45 / 3600
).mapIndexed { index, coefficient -> coefficient * 0.01.pow(index) }.toDoubleArray()
private const val centuriesPerHour = 1 / (24 * 365.25 * 100)
private const val tidalTimeClipMs = 8_640_000_000_000_000L

private fun wrap(angle: Double): Double = ((angle % 360) + 360) % 360

private fun meanArgument(coefficients: DoubleArray, t: Double): TidalArgument {
    var value = coefficients[0]
    var speed = 0.0
    for (index in 1 until coefficients.size) {
        val coefficient = coefficients[index]
        value += coefficient * t.pow(index)
        speed += coefficient * index * t.pow(index - 1)
    }
    return TidalArgument(wrap(value), speed * centuriesPerHour)
}

/** Mean astronomical arguments and Schureman geometry for tidal harmonics at a UTC instant. */
public fun tidalAstronomy(time: Instant): TidalAstronomy {
    val date = normalized(time)
    if (date.toEpochMilli() !in -tidalTimeClipMs..tidalTimeClipMs) {
        throw AlmanacOutOfRangeException("time outside tidal astronomy's millisecond interval")
    }
    val jd = julianDay(date)
    val t = (jd - 2451545) / 36525

    val s = meanArgument(lunarLongitude, t)
    val h = meanArgument(solarLongitude, t)
    val p = meanArgument(lunarPerigee, t)
    val N = meanArgument(lunarNode, t)
    val pp = meanArgument(solarPerigee, t)
    val omega = meanArgument(obliquity, t)
    val i = TidalArgument(wrap(5.145), 0.0)

    val node = N.value * DEG2RAD
    val tilt = omega.value * DEG2RAD
    val lunarTilt = i.value * DEG2RAD
    val cosI = cos(lunarTilt) * cos(tilt) - sin(lunarTilt) * sin(tilt) * cos(node)
    val e1 = atan(cos(0.5 * (tilt - lunarTilt)) / cos(0.5 * (tilt + lunarTilt)) * tan(0.5 * node)) - 0.5 * node
    val e2 = atan(sin(0.5 * (tilt - lunarTilt)) / sin(0.5 * (tilt + lunarTilt)) * tan(0.5 * node)) - 0.5 * node
    val inclinationDeg = RAD2DEG * acos(cosI)
    val nuDeg = (e1 - e2) * RAD2DEG
    val xiDeg = wrap(-(e1 + e2) * RAD2DEG)
    val inclination = DEG2RAD * inclinationDeg
    val nu = DEG2RAD * nuDeg

    // Schureman 224 and 232 use the unwrapped angles.
    val sin2I = sin(2 * inclination)
    val sinSquaredI = sin(inclination).pow(2)
    val nup = atan(sin2I * sin(nu) / (sin2I * cos(nu) + 0.3347))
    val tan2nupp = sinSquaredI * sin(2 * nu) / (sinSquaredI * cos(2 * nu) + 0.0727)

    return TidalAstronomy(
        ninety = TidalArgument(90.0, 0.0),
        s = s, h = h, p = p, N = N, pp = pp, omega = omega, i = i,
        I = TidalArgument(wrap(inclinationDeg), null),
        xi = TidalArgument(xiDeg, null),
        nu = TidalArgument(wrap(nuDeg), null),
        nup = TidalArgument(wrap(RAD2DEG * nup), null),
        nupp = TidalArgument(wrap(RAD2DEG * 0.5 * atan(tan2nupp)), null),
        thMinusS = TidalArgument((jd - floor(jd)) * 360 + h.value - s.value, 15 + h.speed!! - s.speed!!),
        P = TidalArgument(p.value - xiDeg, null)
    )
}
