// swift-tools-version: 5.9
import Foundation
import PackageDescription

// A separate consumer package keeps benchmarking out of the library's products.
let source = ProcessInfo.processInfo.environment["ALMANAC_SOURCE"]
    ?? URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().path
// Swift has no conditional compilation test for a function's existence. Old
// revisions use the consumer loops; revisions with #6 measure the native APIs.
let eclipses = try String(contentsOfFile: "\(source)/swift/Sources/Almanac/Eclipse.swift", encoding: .utf8)
// ponytail: declaration detection assumes Eclipse.swift; update if the API moves.
let eclipseSearches: [SwiftSetting] = eclipses.contains("public func lunarEclipses(") ? [.define("ALMANAC_ECLIPSE_SEARCHES")] : []
// Solar eclipses arrived in 0.4.0 in their own file, so its presence is the test.
let solarEclipses: [SwiftSetting] = FileManager.default.fileExists(atPath: "\(source)/swift/Sources/Almanac/Solar.swift") ? [.define("ALMANAC_SOLAR_ECLIPSES")] : []
// The global search and central line arrived together in 0.5.0 in GlobalSolar.swift.
let globalEclipses: [SwiftSetting] = FileManager.default.fileExists(atPath: "\(source)/swift/Sources/Almanac/GlobalSolar.swift") ? [.define("ALMANAC_GLOBAL_SOLAR_ECLIPSES")] : []
// ponytail: declaration detection assumes Events.swift; update if the API moves.
let events = try String(contentsOfFile: "\(source)/swift/Sources/Almanac/Events.swift", encoding: .utf8)
let planets: [SwiftSetting] = events.contains("public func planetEvents(") ? [.define("ALMANAC_PLANETS")] : []
let suncalc: [SwiftSetting] = events.contains("public func sunTransits(") ? [.define("ALMANAC_SUNCALC")] : []
// Seasons, lunar apsides, and the equation of time arrived together in 0.9.0 with Seasons.swift.
let cycles: [SwiftSetting] = FileManager.default.fileExists(atPath: "\(source)/swift/Sources/Almanac/Seasons.swift") ? [.define("ALMANAC_CYCLES")] : []
// Earth apsides read the complete 978-term radius series since EarthRadius.swift; the older search read 17 terms and is not comparable.
let earthRadius: [SwiftSetting] = FileManager.default.fileExists(atPath: "\(source)/swift/Sources/Almanac/EarthRadius.swift") ? [.define("ALMANAC_EARTH_RADIUS")] : []
// Aberrated star places arrived in 0.12.0 with starPosition; older star paths are cheaper and not comparable.
// ponytail: declaration detection assumes Positions.swift; update if the API moves.
let positions = try String(contentsOfFile: "\(source)/swift/Sources/Almanac/Positions.swift", encoding: .utf8)
let stars: [SwiftSetting] = positions.contains("public func starPosition(") ? [.define("ALMANAC_STAR_ABERRATION")] : []
let package = Package(
    name: "AlmanacBenchmarks",
    dependencies: [.package(name: "Almanac", path: source)],
    targets: [
        .executableTarget(name: "AlmanacBenchmarks", dependencies: [.product(name: "Almanac", package: "Almanac")], path: "swift", swiftSettings: eclipseSearches + solarEclipses + globalEclipses + planets + suncalc + cycles + earthRadius + stars),
    ]
)
