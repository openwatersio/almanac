import Foundation

/// Tidal angle in degrees and its rate in degrees per hour, where defined.
public struct TidalArgument: Sendable {
    public let value: Double
    public let speed: Double?
}

public struct TidalAstronomy: Sendable {
    public let ninety, s, h, p, N, pp, omega, i: TidalArgument
    public let I, xi, nu, nup, nupp, thMinusS, P: TidalArgument
}

// Slackwater's tidal polynomials at J2000. Obliquity follows Meeus 21.3.
private let lunarLongitude = [218.3164591, 481267.88134236, -0.0013268, 1.0 / 538841 - 1.0 / 65194000]
private let solarLongitude = [280.46645, 36000.76983, 0.0003032]
private let lunarPerigee = [83.353243, 4069.0137111, -0.0103238, -1.0 / 80053, 1.0 / 18999000]
private let lunarNode = [125.044555, -1934.1361849, 0.0020762, 1.0 / 467410, -1.0 / 60616000]
private let solarPerigee = [280.46645 - 357.5291, 36000.76932 - 35999.0503, 0.0003032 + 0.0001559, 0.00000048]
private let obliquity: [Double] = {
    let coefficients: [Double] = [
        23 + 26.0 / 60 + 21.448 / 3600, -4680.93 / 3600, -1.55 / 3600, 1999.25 / 3600,
        -51.38 / 3600, -249.67 / 3600, -39.05 / 3600, 7.12 / 3600, 27.87 / 3600,
        5.79 / 3600, 2.45 / 3600,
    ]
    return coefficients.enumerated().map { index, coefficient in coefficient * pow(0.01, Double(index)) }
}()
private let centuriesPerHour = 1.0 / (24 * 365.25 * 100)

private func wrap(_ angle: Double) -> Double {
    (angle.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
}

private func meanArgument(_ coefficients: [Double], _ t: Double) -> (value: Double, speed: Double) {
    var value = coefficients[0]
    var speed = 0.0
    for index in 1..<coefficients.count {
        let coefficient = coefficients[index]
        value += coefficient * pow(t, Double(index))
        speed += coefficient * Double(index) * pow(t, Double(index - 1))
    }
    return (wrap(value), speed * centuriesPerHour)
}

/// Mean astronomical arguments and Schureman geometry for tidal harmonics at a UTC instant.
public func tidalAstronomy(_ time: Date) throws -> TidalAstronomy {
    let date = try normalized(time)
    guard abs(date.timeIntervalSince1970) <= 8_640_000_000_000 else { throw AlmanacError.outOfRange }
    let jd = julianDay(date)
    let t = (jd - 2451545) / 36525

    let s = meanArgument(lunarLongitude, t)
    let h = meanArgument(solarLongitude, t)
    let p = meanArgument(lunarPerigee, t)
    let N = meanArgument(lunarNode, t)
    let pp = meanArgument(solarPerigee, t)
    let omega = meanArgument(obliquity, t)
    let i = TidalArgument(value: wrap(5.145), speed: 0)

    let node = N.value * DEG2RAD
    let tilt = omega.value * DEG2RAD
    let lunarTilt = i.value * DEG2RAD
    let cosI = cos(lunarTilt) * cos(tilt) - sin(lunarTilt) * sin(tilt) * cos(node)
    let e1 = atan(cos(0.5 * (tilt - lunarTilt)) / cos(0.5 * (tilt + lunarTilt)) * tan(0.5 * node)) - 0.5 * node
    let e2 = atan(sin(0.5 * (tilt - lunarTilt)) / sin(0.5 * (tilt + lunarTilt)) * tan(0.5 * node)) - 0.5 * node
    let inclinationDeg = RAD2DEG * acos(cosI)
    let nuDeg = (e1 - e2) * RAD2DEG
    let xiDeg = wrap(-(e1 + e2) * RAD2DEG)
    let inclination = DEG2RAD * inclinationDeg
    let nu = DEG2RAD * nuDeg

    // Schureman 224 and 232 use the unwrapped angles.
    let sin2I = sin(2 * inclination)
    let sinSquaredI = pow(sin(inclination), 2)
    let nup = atan(sin2I * sin(nu) / (sin2I * cos(nu) + 0.3347))
    let tan2nupp = sinSquaredI * sin(2 * nu) / (sinSquaredI * cos(2 * nu) + 0.0727)

    return TidalAstronomy(
        ninety: TidalArgument(value: 90, speed: 0),
        s: TidalArgument(value: s.value, speed: s.speed),
        h: TidalArgument(value: h.value, speed: h.speed),
        p: TidalArgument(value: p.value, speed: p.speed),
        N: TidalArgument(value: N.value, speed: N.speed),
        pp: TidalArgument(value: pp.value, speed: pp.speed),
        omega: TidalArgument(value: omega.value, speed: omega.speed),
        i: i,
        I: TidalArgument(value: wrap(inclinationDeg), speed: nil),
        xi: TidalArgument(value: xiDeg, speed: nil),
        nu: TidalArgument(value: wrap(nuDeg), speed: nil),
        nup: TidalArgument(value: wrap(RAD2DEG * nup), speed: nil),
        nupp: TidalArgument(value: wrap(RAD2DEG * 0.5 * atan(tan2nupp)), speed: nil),
        thMinusS: TidalArgument(value: (jd - floor(jd)) * 360 + h.value - s.value, speed: 15 + h.speed - s.speed),
        P: TidalArgument(value: p.value - xiDeg, speed: nil)
    )
}
