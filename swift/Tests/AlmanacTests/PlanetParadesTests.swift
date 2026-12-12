import XCTest
@testable import Almanac

final class PlanetParadesTests: XCTestCase {
    private struct Reference: Decodable {
        struct Window: Decodable { let startUtc: String; let endUtc: String; let planets: [String] }
        let observer: PlanetsTests.Site
        let startUtc: String; let endUtc: String; let minimumPlanets: Int; let sunAltitudeDeg: Double
        let windows: [Window]
    }
    private let victoria = try! Observer(latitudeDeg: 48.4284, longitudeDeg: -123.3656, elevationM: 100)
    private let start = utc("2026-03-20T00:00:00Z"), end = utc("2026-03-22T00:00:00Z")

    private func midpoint(_ a: Date, _ b: Date) -> Date {
        let durationMs = Int64((b.timeIntervalSince(a) * 1000).rounded())
        let startMs = Int64((a.timeIntervalSince1970 * 1000).rounded())
        return Date(timeIntervalSince1970: Double(startMs + durationMs / 2) / 1000)
    }

    func testVictoriaAgainstHorizonsMinuteGrids() throws {
        let reference = try PlanetsTests.load(Reference.self, "parades")
        let site = reference.observer
        let observer = try Observer(latitudeDeg: site.latitudeDeg, longitudeDeg: site.longitudeDeg, elevationM: site.elevationM ?? 0)
        let found = try planetParades(from: utcMs(reference.startUtc), to: utcMs(reference.endUtc), observer: observer,
                                      minimumPlanets: reference.minimumPlanets, sunAltitudeDeg: reference.sunAltitudeDeg)
        XCTAssertEqual(found.count, reference.windows.count)
        for (window, row) in zip(found, reference.windows) {
            XCTAssertLessThan(abs(window.startUtc.timeIntervalSince(utcMs(row.startUtc))), 60)
            XCTAssertLessThan(abs(window.endUtc.timeIntervalSince(utcMs(row.endUtc))), 60)
            XCTAssertEqual(window.planets.map(\.planet.rawValue), row.planets)
            let time = window.representativeTime
            XCTAssertEqual(time, midpoint(window.startUtc, window.endUtc))
            for p in window.planets {
                XCTAssertEqual(p.altDeg, try planetAltAz(p.planet, at: time, observer: observer).altDeg)
                let illumination = try planetIllumination(p.planet, at: time)
                XCTAssertEqual(p.magnitude, illumination.magnitude)
                XCTAssertEqual(p.elongationDeg, illumination.elongationDeg)
            }
        }
    }

    func testVenusSettingKeepsTheTwoPlanetWindowOpen() throws {
        let two = try planetParades(from: start, to: end, observer: victoria, minimumPlanets: 2)
        let three = try planetParades(from: start, to: end, observer: victoria, minimumPlanets: 3)
        let sets = try planetEvents(.uranus, from: start, to: end, observer: victoria).filter { $0.kind == .set }
        XCTAssertEqual(two.count, 2)
        XCTAssertEqual(two.map(\.startUtc), three.map(\.startUtc))
        XCTAssertEqual(two.map(\.endUtc), sets.map(\.time))
        XCTAssertEqual(two.map(\.representativeTime), three.map(\.representativeTime))
        for (window, peak) in zip(two, three) {
            XCTAssertEqual(window.planets.map(\.planet), [.venus, .jupiter, .uranus])
            let tail = try planetParades(from: peak.endUtc, to: window.endUtc, observer: victoria, minimumPlanets: 2)
            XCTAssertEqual(tail.map { $0.planets.map(\.planet) }, [[.jupiter, .uranus]])
        }
    }

    func testDarkerTwilightAndRaisedHorizon() throws {
        let raised = try planetParades(from: start, to: end, observer: victoria, minimumPlanets: 3,
                                       sunAltitudeDeg: -12, heightAboveGroundM: 100)
        let dusk = try sunAltitudeEvents(from: start, to: end, observer: victoria, altitudeDeg: -12).filter { $0.kind == .falling }
        let sets = try planetEvents(.venus, from: start, to: end, observer: victoria, heightAboveGroundM: 100).filter { $0.kind == .set }
        XCTAssertEqual(raised.map(\.startUtc), dusk.map(\.time))
        XCTAssertEqual(raised.map(\.endUtc), sets.map(\.time))
        XCTAssertTrue(try planetParades(from: start, to: end, observer: victoria, minimumPlanets: 1, sunAltitudeDeg: -90).isEmpty)
    }

    func testSimultaneousDuskAndSetDoNotCreateAnEmptyWindow() throws {
        let dayEnd = utc("2026-03-21T00:00:00Z")
        let events = try planetEvents(.venus, from: start, to: dayEnd, observer: victoria)
        let set = try XCTUnwrap(events.first { $0.kind == .set }).time
        // Put the falling Sun crossing in the middle of the reported set millisecond.
        let angle = sunSampler(victoria, 0)(utDays(set) + 0.5 / 86_400_000).altDeg
        XCTAssertEqual(try sunAltitudeEvents(from: start, to: dayEnd, observer: victoria, altitudeDeg: angle).first?.time, set)
        XCTAssertTrue(try planetParades(from: start, to: dayEnd, observer: victoria, minimumPlanets: 3, sunAltitudeDeg: angle).isEmpty)
        let two = try planetParades(from: start, to: dayEnd, observer: victoria, minimumPlanets: 2, sunAltitudeDeg: angle)
        XCTAssertEqual(two.map(\.startUtc), [set])
        XCTAssertEqual(two.first?.planets.map(\.planet), [.jupiter, .uranus])
    }

    func testClipsAtCrossingsAndAtOneMillisecond() throws {
        let windows = try planetParades(from: start, to: end, observer: victoria, minimumPlanets: 3)
        let window = try XCTUnwrap(windows.first)
        for split in [window.startUtc, window.endUtc] {
            let parts = try planetParades(from: start, to: split, observer: victoria, minimumPlanets: 3)
                + planetParades(from: split, to: end, observer: victoria, minimumPlanets: 3)
            XCTAssertEqual(parts.map(\.startUtc), windows.map(\.startUtc))
            XCTAssertEqual(parts.map(\.endUtc), windows.map(\.endUtc))
        }
        let ms = (window.endUtc.timeIntervalSince1970 * 1000).rounded()
        let last = Date(timeIntervalSince1970: (ms - 1) / 1000)
        let tail = try planetParades(from: last, to: window.endUtc, observer: victoria, minimumPlanets: 3)
        XCTAssertEqual(tail.map(\.startUtc), [last])
        XCTAssertEqual(tail.map(\.representativeTime), [last])
        XCTAssertEqual(tail.map(\.endUtc), [window.endUtc])
    }

    func testPolarDayAndNightAcrossAWeekBoundary() throws {
        let pole = try Observer(latitudeDeg: 90, longitudeDeg: 0)
        let summer = try planetParades(from: utc("2026-06-20T00:00:00Z"), to: utc("2026-06-28T00:00:00Z"),
                                       observer: pole, minimumPlanets: 1)
        XCTAssertTrue(summer.isEmpty)
        let a = utc("2026-12-20T00:00:00Z"), b = utc("2026-12-28T00:00:00Z")
        let winter = try planetParades(from: a, to: b, observer: pole, minimumPlanets: 4, sunAltitudeDeg: -18)
        XCTAssertEqual(winter.map(\.startUtc), [a])
        XCTAssertEqual(winter.map(\.endUtc), [b])
        XCTAssertEqual(winter.map(\.representativeTime), [midpoint(a, b)])
        XCTAssertEqual(winter.first?.planets.map(\.planet), [.mars, .jupiter, .saturn, .uranus])
    }

    func testPolarTwilightAtWeekBoundary() throws {
        let pole = try Observer(latitudeDeg: 90, longitudeDeg: -90)
        let boundary = utc("2026-01-01T00:00:00Z")
        let angle = sunSampler(pole, 0)(utDays(boundary)).altDeg
        let windows = try planetParades(from: utc("2025-12-25T00:00:00Z"), to: utc("2026-01-08T00:00:00Z"),
                                        observer: pole, minimumPlanets: 1, sunAltitudeDeg: angle)
        XCTAssertEqual(windows.count, 1)
        let window = try XCTUnwrap(windows.first)
        XCTAssertEqual((window.endUtc.timeIntervalSince(boundary) * 1000).rounded(), 0, accuracy: 1)
    }

    func testPolarTwilightCrossesAtAFlatExtremum() throws {
        let a = utc("2026-03-05T00:00:00Z"), b = utc("2026-03-12T00:00:00Z")
        let pole = try Observer(latitudeDeg: 90, longitudeDeg: -124.24)
        let greenwichPole = try Observer(latitudeDeg: 90, longitudeDeg: 0)
        // Longitude changes the hour-angle brackets, but at the pole it cannot change dawn.
        let reference = try sunAltitudeEvents(from: a, to: b, observer: greenwichPole, altitudeDeg: -6)
        let dawn = try XCTUnwrap(reference.first).time
        let events = try sunAltitudeEvents(from: a, to: b, observer: pole, altitudeDeg: -6)
        XCTAssertEqual(events.map(\.kind), [.rising])
        XCTAssertEqual(try XCTUnwrap(events.first).time.timeIntervalSince(dawn), 0, accuracy: 1)
        let solar = try sunEvents(from: a, to: b, observer: pole)
        XCTAssertEqual(solar.filter { $0.kind == .civilDawn }.map(\.time), events.map(\.time))
        let windows = try planetParades(from: a, to: b, observer: pole, minimumPlanets: 2)
        XCTAssertEqual(windows.map(\.startUtc), [a])
        XCTAssertEqual(windows.first?.planets.map(\.planet), [.jupiter, .uranus])
        XCTAssertEqual(windows.map(\.endUtc), events.map(\.time))
    }

    func testGrazingTheThresholdAtMidweekDoesNotChangeTheWholeWeek() throws {
        let sunGraze = try Observer(latitudeDeg: 48, longitudeDeg: 179.5462)
        let planetGraze = try Observer(latitudeDeg: -73.512971, longitudeDeg: 1.5933)
        let dusk = try planetParades(from: utc("2025-12-18T01:00:00Z"), to: utc("2025-12-18T02:00:00Z"),
                                     observer: sunGraze, minimumPlanets: 2, sunAltitudeDeg: -65.43905)
        let rise = try planetParades(from: utc("2026-07-09T00:00:00Z"), to: utc("2026-07-09T11:00:00Z"),
                                     observer: planetGraze, minimumPlanets: 3)
        XCTAssertTrue(dusk.isEmpty)
        XCTAssertTrue(rise.isEmpty)
    }

    func testDSTDaysUseCallerSuppliedBounds() throws {
        for (a, b, hours) in [
            ("2025-03-09T08:00:00Z", "2025-03-10T07:00:00Z", 23),
            ("2025-11-02T07:00:00Z", "2025-11-03T08:00:00Z", 25)
        ] {
            let start = utc(a), end = utc(b)
            XCTAssertEqual(end.timeIntervalSince(start), Double(hours * 3600))
            let windows = try planetParades(from: start, to: end, observer: victoria, minimumPlanets: 3)
            XCTAssertEqual(windows.first?.startUtc, start)
            XCTAssertEqual(windows.last?.endUtc, end)
            let dusk = try sunAltitudeEvents(from: start, to: end, observer: victoria, altitudeDeg: -6).first { $0.kind == .falling }
            XCTAssertTrue(windows.contains { $0.startUtc == dusk?.time })
        }
    }

    func testBriefGapAndMaximumCountTiebreaks() throws {
        let a = utc("2025-11-02T07:00:00Z"), b = utc("2025-11-03T08:00:00Z")
        let four = try planetParades(from: a, to: b, observer: victoria, minimumPlanets: 4)
        XCTAssertEqual(four.count, 4)
        guard four.count == 4 else { return }
        let first = four[1], second = four[2]
        XCTAssertEqual(second.startUtc.timeIntervalSince(first.endUtc), 22, accuracy: 1)
        XCTAssertEqual(second.endUtc.timeIntervalSince(second.startUtc), 18, accuracy: 1)
        XCTAssertEqual(second.planets.map(\.planet), [.mars, .saturn, .uranus, .neptune])

        // Clip the two four-planet stretches to equal lengths, then shorten the first by 1 ms.
        let rightMs = (first.endUtc.timeIntervalSince1970 * 1000).rounded()
        let lengthMs = (second.endUtc.timeIntervalSince(second.startUtc) * 1000).rounded()
        for offset in [0.0, 1.0] {
            let left = Date(timeIntervalSince1970: (rightMs - lengthMs + offset) / 1000)
            let merged = try planetParades(from: left, to: second.endUtc, observer: victoria, minimumPlanets: 3)
            let chosen = offset == 0 ? midpoint(left, first.endUtc) : second.representativeTime
            XCTAssertEqual(merged.map(\.representativeTime), [chosen])
        }
    }

    func testTimeClipAndSupportedBounds() throws {
        let equator = try Observer(latitudeDeg: 0, longitudeDeg: 0)
        func search(_ a: Date, _ b: Date) throws -> [PlanetParade] {
            try planetParades(from: a, to: b, observer: equator, minimumPlanets: 2)
        }
        let a = Date(timeIntervalSince1970: -1.2349), b = Date(timeIntervalSince1970: -0.0019)
        let beforeEpoch = try search(a, b)
        XCTAssertEqual(beforeEpoch.map(\.startUtc), [Date(timeIntervalSince1970: -1.234)])
        XCTAssertEqual(beforeEpoch.map(\.endUtc), [Date(timeIntervalSince1970: -0.001)])
        XCTAssertEqual(beforeEpoch.map(\.representativeTime), [Date(timeIntervalSince1970: -0.618)])
        XCTAssertEqual(try search(supportedMin, supportedMin.addingTimeInterval(86400)).first?.startUtc, supportedMin)
        XCTAssertEqual(try search(supportedMax.addingTimeInterval(-86400), supportedMax).last?.endUtc, supportedMax)
        XCTAssertThrowsError(try search(supportedMax, supportedMax)) { XCTAssertEqual($0 as? AlmanacError, .outOfRange) }
        XCTAssertThrowsError(try search(start, supportedMin.addingTimeInterval(-1))) { XCTAssertEqual($0 as? AlmanacError, .outOfRange) }
        XCTAssertThrowsError(try search(Date(timeIntervalSince1970: .nan), start))
    }

    func testValidationBeforeEmptyWindow() throws {
        XCTAssertTrue(try planetParades(from: start, to: start, observer: victoria, minimumPlanets: 1, sunAltitudeDeg: 0).isEmpty)
        XCTAssertTrue(try planetParades(from: end, to: start, observer: victoria, minimumPlanets: 7, sunAltitudeDeg: -90).isEmpty)
        for count in [0, 8] {
            XCTAssertThrowsError(try planetParades(from: start, to: start, observer: victoria, minimumPlanets: count))
        }
        for angle in [Double.nan, .infinity, -91, 0.1] {
            XCTAssertThrowsError(try planetParades(from: start, to: start, observer: victoria, minimumPlanets: 2, sunAltitudeDeg: angle))
        }
        for height in [Double.nan, -1, 601] {
            XCTAssertThrowsError(try planetParades(from: start, to: start, observer: victoria, minimumPlanets: 2, heightAboveGroundM: height))
        }
    }

    func testYearPerformance() throws {
        let a = utc("2026-01-01T00:00:00Z"), b = utc("2027-01-01T00:00:00Z")
        let started = Date()
        let windows = try planetParades(from: a, to: b, observer: victoria, minimumPlanets: 4)
        XCTAssertLessThan(Date().timeIntervalSince(started), 10)
        XCTAssertFalse(windows.isEmpty)
        XCTAssertTrue(windows.allSatisfy { $0.planets.count >= 4 && $0.startUtc <= $0.representativeTime && $0.representativeTime < $0.endUtc })
        for (left, right) in zip(windows, windows.dropFirst()) { XCTAssertLessThan(left.endUtc, right.startUtc) }
    }
}
