import Almanac
import Foundation

struct Suite: Decodable {
    let warmupMs: Double, sampleMs: Double
    let samples: Int
    let observer: Site
    let cases: [Workload]
}
struct Site: Decodable { let latitudeDeg: Double, longitudeDeg: Double }
struct Workload: Decodable {
    let name: String, operation: String, from: String
    let to: String?
    let count: Int?
    let latitudeDeg: Double?, expected: Double?
    let altitudeDeg: Double?
    let raDeg: Double?, decDeg: Double?
}
struct Result: Encodable {
    let name: String, iterations: Int, checksum: Double, samplesMs: [Double]
}

func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
}

// Same consumer loop as typescript.mjs, using only the existing public API.
func eclipseWalk(_ from: Date, _ to: Date) throws -> [LunarEclipse] {
    var eclipses: [LunarEclipse] = []
    var cursor = from
    while cursor < to {
        let eclipse: LunarEclipse
        do { eclipse = try nextLunarEclipse(after: cursor) }
        catch AlmanacError.outOfRange { break }
        try require(eclipse.peak > cursor, "Eclipse walk stopped advancing")
        if eclipse.peak >= to { break }
        eclipses.append(eclipse)
        cursor = eclipse.peak
    }
    return eclipses
}

// Same golden-angle spiral as typescript.mjs.
func catalog(_ count: Int) -> [(ra: Double, dec: Double)] {
    (0..<count).map { i in
        ((Double(i) * 137.50776405003785).truncatingRemainder(dividingBy: 360),
         asin(1 - 2 * (Double(i) + 0.5) / Double(count)) * 180 / .pi)
    }
}

func workload(_ spec: Workload, _ suite: Suite) throws -> () throws -> Double {
    let formatter = ISO8601DateFormatter()
    guard let from = formatter.date(from: spec.from), let to = formatter.date(from: spec.to ?? spec.from) else {
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid workload date"])
    }
    let observer = try Observer(latitudeDeg: spec.latitudeDeg ?? suite.observer.latitudeDeg, longitudeDeg: suite.observer.longitudeDeg)
    let times = spec.operation == "starCatalog" ? [] : (0..<(spec.count ?? 1)).map { from.addingTimeInterval(Double($0) * 3600) }
    switch spec.operation {
    case "sunPosition":
        return { try times.reduce(0) { try $0 + sunPosition($1).raDeg } }
    case "moonPosition":
        return { try times.reduce(0) { try $0 + moonPosition($1).raDeg } }
    case "sky":
        return { try times.reduce(0) { sum, t in
            try sum + sunAltAz(t, observer: observer).altDeg
                + moonAltAz(t, observer: observer).altDeg + moonIllumination(t).fraction
        } }
    case "planetSky", "planetEvents":
        #if ALMANAC_PLANETS
        let planets: [Planet] = [.mercury, .venus, .mars, .jupiter, .saturn]
        if spec.operation == "planetEvents" {
            return { try planets.reduce(0) { try $0 + Double(planetEvents($1, from: from, to: to, observer: observer).count) } }
        }
        return { try times.reduce(0) { sum, t in
            try sum + planets.reduce(0) { sum, planet in
                let illumination = try planetIllumination(planet, at: t)
                return try sum + planetAltAz(planet, at: t, observer: observer).altDeg + illumination.fraction + illumination.magnitude + illumination.elongationDeg
            }
        } }
        #else
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Planetary APIs unavailable; pass --skip '^planets/' for older bases"])
        #endif
    case "sunAltitudeEvents", "sunTransits", "moonTransits", "moonOrientation":
        #if ALMANAC_SUNCALC
        switch spec.operation {
        case "sunAltitudeEvents":
            return { Double(try sunAltitudeEvents(from: from, to: to, observer: observer, altitudeDeg: spec.altitudeDeg ?? 0).count) }
        case "sunTransits":
            return { Double(try sunTransits(from: from, to: to, observer: observer).count) }
        case "moonTransits":
            return { Double(try moonTransits(from: from, to: to, observer: observer).count) }
        default:
            return { try times.reduce(0) { sum, t in
                let o = try moonOrientation(at: t, observer: observer)
                return sum + o.brightLimbAngleDeg + o.parallacticAngleDeg
            } }
        }
        #else
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "SunCalc-parity APIs unavailable; pass --skip '^suncalc/' for older bases"])
        #endif
    case "seasons", "moonApsides", "equationOfTime":
        #if ALMANAC_CYCLES
        switch spec.operation {
        case "seasons":
            return { Double(try seasons(from: from, to: to).count) }
        case "moonApsides":
            return { Double(try moonApsides(from: from, to: to).count) }
        default:
            return { try times.reduce(0) { sum, t in sum + (try equationOfTime(t)) } }
        }
        #else
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Season, apsis, and equation of time APIs unavailable; pass --skip '^cycles/' for older bases"])
        #endif
    case "earthApsides":
        #if ALMANAC_EARTH_RADIUS
        return { Double(try earthApsides(from: from, to: to).count) }
        #else
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Earth apsides read the complete radius series since EarthRadius.swift; pass --skip '^earth/' for older bases"])
        #endif
    case "starCatalog", "starTrack":
        #if ALMANAC_STAR_ABERRATION
        if spec.operation == "starTrack" {
            let ra = spec.raDeg ?? 0, dec = spec.decDeg ?? 0
            return { try times.reduce(0) { try $0 + starAltAz(raDeg: ra, decDeg: dec, at: $1, observer: observer).altDeg } }
        }
        let stars = catalog(spec.count ?? 1)
        return { try stars.reduce(0) { try $0 + starAltAz(raDeg: $1.ra, decDeg: $1.dec, at: from, observer: observer).altDeg } }
        #else
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Aberrated star places need Almanac 0.12.0; pass --skip '^stars/' for older bases"])
        #endif
    case "sunEvents":
        return { Double(try sunEvents(from: from, to: to, observer: observer).count) }
    case "moonEvents":
        return { Double(try moonEvents(from: from, to: to, observer: observer).count) }
    case "searchMoonPhases":
        return { Double(try searchMoonPhases(from: from, to: to).count) }
    case "nextLunarEclipse":
        return { try nextLunarEclipse(after: from).peak.timeIntervalSince1970 }
    case "lunarEclipses":
        #if ALMANAC_ECLIPSE_SEARCHES
        return { Double(try lunarEclipses(from: from, to: to).count) }
        #else
        return { Double(try eclipseWalk(from, to).count) }
        #endif
    case "previousLunarEclipse":
        #if ALMANAC_ECLIPSE_SEARCHES
        return { try previousLunarEclipse(before: to).peak.timeIntervalSince1970 }
        #else
        return {
            let last = try eclipseWalk(from, to).last
            try require(last != nil, "No previous eclipse in workload")
            return last!.peak.timeIntervalSince1970
        }
        #endif
    case "nextSolarEclipse", "previousSolarEclipse", "solarEclipses", "solarObscuration":
        #if ALMANAC_SOLAR_ECLIPSES
        switch spec.operation {
        case "nextSolarEclipse":
            return { try nextSolarEclipse(after: from, observer: observer).peak.timeIntervalSince1970 }
        case "previousSolarEclipse":
            return { try previousSolarEclipse(before: to, observer: observer).peak.timeIntervalSince1970 }
        case "solarEclipses":
            return { Double(try solarEclipses(from: from, to: to, observer: observer).count) }
        default:
            return { try times.reduce(0) { try $0 + solarObscuration(at: $1, observer: observer) } }
        }
        #else
        // Solar eclipses have no consumer-loop fallback on revisions before 0.4.0;
        // `--skip '^solar/'` leaves them out of a historical comparison.
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: spec.name + " needs Almanac 0.4.0 or later"])
        #endif
    case "nextGlobalSolarEclipse", "previousGlobalSolarEclipse", "globalSolarEclipses", "solarEclipseCentralLine":
        #if ALMANAC_GLOBAL_SOLAR_ECLIPSES
        switch spec.operation {
        case "nextGlobalSolarEclipse":
            return { try nextGlobalSolarEclipse(after: from).peak.timeIntervalSince1970 }
        case "previousGlobalSolarEclipse":
            return { try previousGlobalSolarEclipse(before: to).peak.timeIntervalSince1970 }
        case "globalSolarEclipses":
            return { Double(try globalSolarEclipses(from: from, to: to).count) }
        default:
            return { Double(try solarEclipseCentralLine(peak: from).count) }
        }
        #else
        // The global search has no consumer-loop fallback on revisions before 0.5.0;
        // `--skip '^global/'` leaves it out of a historical comparison.
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: spec.name + " needs Almanac 0.5.0 or later"])
        #endif
    default:
        throw NSError(domain: "AlmanacBenchmarks", code: 1, userInfo: [NSLocalizedDescriptionKey: "Unknown operation: \(spec.operation)"])
    }
}

func nowMs() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000 }

func measure(_ spec: Workload, _ suite: Suite, _ fixedIterations: Int?) throws -> Result {
    let work = try workload(spec, suite)
    let checksum = try work()
    try require(checksum.isFinite, spec.name + ": invalid output")
    if let expected = spec.expected { try require(checksum == expected, spec.name + ": unexpected output") }
    func batch(_ iterations: Int) throws -> Double {
        var sum = 0.0
        let start = nowMs()
        for _ in 0..<iterations { sum += try work() }
        let elapsed = nowMs() - start
        try require(abs(sum / Double(iterations) - checksum) <= max(1, abs(checksum)) * 1e-9,
                    spec.name + ": output changed during measurement")
        return elapsed
    }
    let warmup = nowMs()
    repeat { _ = try batch(1) } while nowMs() - warmup < suite.warmupMs
    var iterations = fixedIterations ?? 1
    if fixedIterations == nil {
        while try batch(iterations) < suite.sampleMs { iterations *= 2 }
    }
    let samplesMs = [try batch(iterations) / Double(iterations)]
    return Result(name: spec.name, iterations: iterations, checksum: checksum, samplesMs: samplesMs)
}

// Same single-sample process contract as typescript.mjs.
let suite = try JSONDecoder().decode(Suite.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
let index = Int(CommandLine.arguments[2]) ?? -1
try require(suite.cases.indices.contains(index), "Invalid workload index")
let iterations = CommandLine.arguments.count > 3 ? Int(CommandLine.arguments[3]) : nil
try require(CommandLine.arguments.count <= 3 || (iterations ?? 0) > 0, "Invalid iteration count")
let result = try measure(suite.cases[index], suite, iterations)
print(String(decoding: try JSONEncoder().encode(result), as: UTF8.self))
