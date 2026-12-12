import Foundation

/// Appearance at the representative time, with airless visual magnitude.
public struct ParadePlanet: Sendable {
    public let planet: Planet
    public let altDeg: Double
    public let elongationDeg: Double
    public let magnitude: Double

    public init(planet: Planet, altDeg: Double, elongationDeg: Double, magnitude: Double) {
        self.planet = planet
        self.altDeg = altDeg
        self.elongationDeg = elongationDeg
        self.magnitude = magnitude
    }
}

/// A continuous [startUtc, endUtc) window. Membership is for representativeTime.
public struct PlanetParade: Sendable {
    public let startUtc: Date
    public let endUtc: Date
    public let representativeTime: Date
    public let planets: [ParadePlanet]

    public init(startUtc: Date, endUtc: Date, representativeTime: Date, planets: [ParadePlanet]) {
        self.startUtc = startUtc
        self.endUtc = endUtc
        self.representativeTime = representativeTime
        self.planets = planets
    }
}

private let skyPlanets = Planet.allCases.filter { $0 != .earth }
private let weekMs = 7 * 86_400_000.0

private struct StateChange { let ms: Double; let planet: Planet?; let above: Bool }
private struct Stretch { let start: Double; let duration: Double; let planets: [Planet] }

private func snapshot(_ start: Double, _ end: Double, _ best: Stretch, _ observer: Observer) throws -> PlanetParade {
    let time = Date(timeIntervalSince1970: (best.start + floor(best.duration / 2)) / 1000)
    let planets = try best.planets.map { planet in
        let alt = try planetAltAz(planet, at: time, observer: observer)
        let light = try planetIllumination(planet, at: time)
        return ParadePlanet(planet: planet, altDeg: alt.altDeg, elongationDeg: light.elongationDeg, magnitude: light.magnitude)
    }
    return PlanetParade(startUtc: Date(timeIntervalSince1970: start / 1000), endUtc: Date(timeIntervalSince1970: end / 1000),
                        representativeTime: time, planets: planets)
}

/// Find continuous windows with at least `minimumPlanets` (1–7) above the
/// rise/set horizon and the Sun below `sunAltitudeDeg` (−90 to 0, default −6).
/// Includes Uranus and Neptune. No angular spread or brightness filter.
public func planetParades(
    from startUtc: Date, to endUtc: Date, observer: Observer, minimumPlanets: Int,
    sunAltitudeDeg: Double = -6, heightAboveGroundM: Double = 0
) throws -> [PlanetParade] {
    guard (1...skyPlanets.count).contains(minimumPlanets) else {
        throw AlmanacError.invalidArgument("minimumPlanets must be an integer from 1 to 7")
    }
    guard (-90...0).contains(sunAltitudeDeg) else {
        throw AlmanacError.invalidArgument("sunAltitudeDeg must be in [-90, 0]")
    }
    let startUtc = try normalized(startUtc), endUtc = try normalized(endUtc)
    try assertSupported(startUtc)
    try assertSupportedWindowEnd(endUtc)
    let dip = try horizonDip(observer: observer, heightAboveGroundM: heightAboveGroundM)
    let start = (startUtc.timeIntervalSince1970 * 1000).rounded()
    let end = (endUtc.timeIntervalSince1970 * 1000).rounded()
    if start >= end { return [] }

    var results: [PlanetParade] = []
    var up = Set<Planet>()
    var dark = false
    var cursor = start, windowStart = start
    var best: Stretch?

    // Equal timestamps leave no stretch to score, so simultaneous changes
    // cannot split a window.
    func advance(to ms: Double) throws {
        if ms <= cursor { return }
        if dark && up.count >= minimumPlanets {
            if best == nil { windowStart = cursor }
            let duration = ms - cursor
            let bestCount = best?.planets.count ?? 0
            if up.count > bestCount || (up.count == bestCount && duration > (best?.duration ?? 0)) {
                best = Stretch(start: cursor, duration: duration, planets: skyPlanets.filter { up.contains($0) })
            }
        } else if let stretch = best {
            results.append(try snapshot(windowStart, cursor, stretch, observer))
            best = nil
        }
        cursor = ms
    }

    // Fixed solver bounds keep crossings stable across split queries.
    let first = floor(start / weekMs) * weekMs
    for week in stride(from: first, to: end, by: weekMs) {
        let a = max(Date(timeIntervalSince1970: week / 1000), supportedMin)
        let b = min(Date(timeIntervalSince1970: (week + weekMs) / 1000), supportedMax)
        let blockStart = (a.timeIntervalSince1970 * 1000).rounded()
        let middleUt = (utDays(a) + utDays(b)) / 2
        var changes: [StateChange] = []
        let sun = try sunAltitudeEvents(from: a, to: b, observer: observer, altitudeDeg: sunAltitudeDeg)
        // Adjacent solves can place a crossing just outside both weeks.
        // Establish each body's state anew unless it crosses at the boundary.
        if sun.first?.time != a {
            let above = sun.first.map { $0.kind == .falling }
                ?? aboveWithoutCrossing(sunSampler(observer, 0), sunAltitudeDeg, middleUt)
            changes.append(StateChange(ms: blockStart, planet: nil, above: above))
        }
        for e in sun {
            changes.append(StateChange(ms: (e.time.timeIntervalSince1970 * 1000).rounded(), planet: nil, above: e.kind == .rising))
        }
        for planet in skyPlanets {
            let events = try planetEvents(planet, from: a, to: b, observer: observer, heightAboveGroundM: heightAboveGroundM)
            if events.first?.time != a {
                let above = events.first.map { $0.kind == .set }
                    ?? aboveWithoutCrossing(planetSampler(planet, observer, dip), nil, middleUt)
                changes.append(StateChange(ms: blockStart, planet: planet, above: above))
            }
            for e in events {
                changes.append(StateChange(ms: (e.time.timeIntervalSince1970 * 1000).rounded(), planet: planet, above: e.kind == .rise))
            }
        }
        changes.sort { $0.ms < $1.ms }
        for change in changes {
            if change.ms >= end { break }
            // An unchanged state at the week's start cannot split a stretch.
            let wasAbove = change.planet.map { up.contains($0) } ?? !dark
            if wasAbove == change.above { continue }
            try advance(to: change.ms)
            if let planet = change.planet {
                if change.above { up.insert(planet) }
                else { up.remove(planet) }
            } else {
                dark = !change.above
            }
        }
    }
    try advance(to: end)
    if let best { results.append(try snapshot(windowStart, end, best, observer)) }
    return results
}
