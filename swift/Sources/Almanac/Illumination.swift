import Foundation

// L1 moon illumination: phase angle / illuminated fraction (upstream
// `Illumination`, Body.Moon branch, astronomy.ts line ~5048) and phase
// (upstream `MoonPhase` = `PairLongitude(Moon, Sun)` / 360, astronomy.ts line
// ~5221).
//
// Translated from the cosinekitty/astronomy upstream, pinned sha
// 865d3da7d8112bbc7911238052c6af4aaf877181, source/js/astronomy.ts, mirroring
// the TS port (typescript/src/illumination.ts).

/// Moon illumination at an instant. `phase` is 0 at new moon, 0.5 at full.
public struct MoonIllumination: Sendable {
    public let fraction: Double
    public let phaseAngleDeg: Double
    public let phase: Double
    public let waxing: Bool
}

/** UPSTREAM: `AngleBetween`, astronomy.ts lines 256-273 — angle between two vectors, [0, 180]. */
func angleBetweenDeg(_ a: Vec3, _ b: Vec3) -> Double {
    let aa = a.x * a.x + a.y * a.y + a.z * a.z
    let bb = b.x * b.x + b.y * b.y + b.z * b.z
    let dot = (a.x * b.x + a.y * b.y + a.z * b.z) / (aa * bb).squareRoot()
    if dot <= -1 { return 180 }
    if dot >= 1 { return 0 }
    return RAD2DEG * acos(dot)
}

/**
 * UPSTREAM: the `elon` half of `Ecliptic()` (astronomy.ts lines 3013-3030),
 * applied to a J2000 mean-equator (EQJ) vector: `gyration(..., .from2000)`
 * reproduces `Ecliptic`'s precession+nutation-to-EQD step exactly, and
 * `eclipticToEquatorial` called with the negated obliquity performs the same
 * rotation as upstream's `RotateEquatorialToEcliptic` (its inverse).
 */
private func eclipticLonOfDateDeg(_ eqj: Vec3, _ tt: Double) -> Double {
    let eqd = gyration(eqj, tt, .from2000)
    let tobl = earthTilt(tt).tobl
    let ecl = eclipticToEquatorial(-tobl, eqd)
    if ecl.x == 0 && ecl.y == 0 { return 0 }
    var elon = RAD2DEG * atan2(ecl.y, ecl.x)
    if elon < 0 { elon += 360 }
    return elon
}

/**
 * INTERNAL: the Sun's apparent geocentric ecliptic longitude of date, [0, 360)
 * — upstream `SunPosition(t).elon` (astronomy.ts ~2738), which `Seasons.swift`
 * roots against 0/90/180/270. Aberration is in the vector, nutation in the frame.
 * The Earth's longitude comes from the longer series, so this is up to 2.4
 * arcseconds from the longitude the phase search and `sunPosition` use.
 */
func sunEclipticLonDeg(_ tt: Double) -> Double {
    eclipticLonOfDateDeg(sunGeoVectorEqj(tt, earthVector: earthHelioVectorForSeasons), tt)
}

/** UPSTREAM: `NormalizeLongitude`, astronomy.ts lines 4735-4739. */
private func normalizeLongitude(_ lon: Double) -> Double {
    (lon.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
}

/**
 * INTERNAL: the Moon's apparent ecliptic longitude ahead of the Sun's, [0, 360)
 * — 0 at new moon, 180 at full. The single definition of lunar phase in this
 * package: `moonIllumination.phase` is this over 360, and `searchMoonPhases`
 * (Events.swift) roots this against 0/90/180/270.
 *
 * UPSTREAM: `MoonPhase` = `PairLongitude(Moon, Sun)` (astronomy.ts ~5221,
 * ~4831) takes both longitudes from `GeoVector(body, t, aberration=false)`,
 * i.e. geometric directions. The spec's moon-phase definition is **apparent**
 * on both sides, matching the USNO/almanac definition of syzygy, so the Sun
 * here is the aberrated vector `sunPosition` returns. The Moon needs no such
 * change: aberration follows the observer's velocity *relative to the body* —
 * 30 km/s for the Sun (20.5″) against 1 km/s for the Moon (0.7″). That 20.5″ is
 * 40 s of elongation rate, and upstream's geometric convention sits exactly
 * that far off the USNO catalogue.
 *
 * Takes TT days, not UT — a caller passing UT compiles silently and costs
 * ~35″ of elongation.
 */
func moonPhaseDeg(_ tt: Double) -> Double {
    moonPhaseFromVector(tt, moonGeoVectorEqj(tt))
}

private func moonPhaseFromVector(_ tt: Double, _ moon: Vec3) -> Double {
    normalizeLongitude(eclipticLonOfDateDeg(moon, tt) - eclipticLonOfDateDeg(sunGeoVectorEqj(tt), tt))
}

/** INTERNAL: moon illumination for a TT instant. See `moonIllumination`. */
func moonIlluminationAtTT(_ tt: Double) -> MoonIllumination {
    // UPSTREAM `Illumination`, Body.Moon branch: gc = GeoMoon(time) (no
    // backdating/aberration — see moonGeoVectorEqj); hc = earth + gc.
    let gc = moonGeoVectorEqj(tt)
    let earth = earthHelioVector(tt)
    let hc = Vec3(x: earth.x + gc.x, y: earth.y + gc.y, z: earth.z + gc.z)

    let phaseAngleDeg = angleBetweenDeg(gc, hc)
    let fraction = (1 + cos(DEG2RAD * phaseAngleDeg)) / 2

    let phase = moonPhaseFromVector(tt, gc) / 360
    return MoonIllumination(fraction: fraction, phaseAngleDeg: phaseAngleDeg, phase: phase, waxing: phase < 0.5)
}

/**
 * Moon illumination at a given instant: the fraction of the visible disc lit
 * by the Sun, the phase angle it derives from (0 = full, 180 = new), and the
 * phase (0 = new, 0.5 = full, `waxing` = phase < 0.5).
 */
public func moonIllumination(_ time: Date) throws -> MoonIllumination {
    let time = try normalized(time)
    try assertSupported(time)
    return moonIlluminationAtTT(ttDays(time))
}

/**
 * How the Moon's disc is turned on the observer's sky. `brightLimbAngleDeg` is
 * the position angle of the bright limb's midpoint from celestial north
 * through east, in [0, 360); `parallacticAngleDeg` is the angle at the Moon
 * from celestial north to the observer's zenith, in (-180, 180]. Their
 * difference is the bright limb's angle from the zenith.
 */
public struct MoonOrientation: Sendable {
    public let brightLimbAngleDeg: Double; public let parallacticAngleDeg: Double
    public init(brightLimbAngleDeg: Double, parallacticAngleDeg: Double) {
        self.brightLimbAngleDeg = brightLimbAngleDeg; self.parallacticAngleDeg = parallacticAngleDeg
    }
}

/**
 * The Moon's orientation at an instant: the bright limb from the apparent
 * topocentric Moon and the apparent geocentric Sun (Meeus, Astronomical
 * Algorithms, 48.5), and the parallactic angle from the Moon's topocentric
 * hour angle and declination at the observer's geodetic latitude (Meeus 14.1).
 */
public func moonOrientation(at time: Date, observer: Observer) throws -> MoonOrientation {
    let time = try normalized(time)
    try assertSupported(time)
    let ut = utDays(time)
    let tt = ttDaysFromUt(ut)
    let moon = topoAltAzUnrefracted(moonGeoVectorEqj(tt), ut, observer)
    let sun = sunApparentAtTT(tt)
    let dec = moon.decDeg * DEG2RAD
    let sunDec = sun.decDeg * DEG2RAD
    let dRa = (sun.raDeg - moon.raDeg) * DEG2RAD
    var brightLimbAngleDeg = RAD2DEG * atan2(
        cos(sunDec) * sin(dRa),
        sin(sunDec) * cos(dec) - cos(sunDec) * sin(dec) * cos(dRa)
    )
    if brightLimbAngleDeg < 0 { brightLimbAngleDeg += 360 }
    if brightLimbAngleDeg >= 360 { brightLimbAngleDeg -= 360 }
    let ha = moon.hourAngleDeg * DEG2RAD
    let lat = observer.latitudeDeg * DEG2RAD
    var parallacticAngleDeg = RAD2DEG * atan2(
        sin(ha),
        tan(lat) * cos(dec) - sin(dec) * cos(ha)
    )
    if parallacticAngleDeg <= -180 { parallacticAngleDeg += 360 }
    return MoonOrientation(brightLimbAngleDeg: brightLimbAngleDeg, parallacticAngleDeg: parallacticAngleDeg)
}
