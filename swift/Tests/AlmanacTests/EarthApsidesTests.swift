import XCTest
@testable import Almanac

final class EarthApsidesTests: XCTestCase {
    struct Row: Decodable { let utc: String; let kind: String; let distanceKm: Double }
    struct Reference: Decodable { let rows: [Row] }
    struct HorizonsRow: Decodable { let tt: String; let kind: String; let distanceKm: Double }
    struct UsnoRow: Decodable { let utc: String; let kind: String }
    func testRadiusTableCarriesEveryTermOfThePinnedSeries() throws {
        let text = try String(contentsOf: fixturesURL().appendingPathComponent("raw/vsop87/VSOP87B.ear"), encoding: .utf8)
        var series: [[[Double]]] = []
        var radius = false
        for line in text.split(separator: "\n") {
            if line.contains("VSOP87 VERSION") {
                radius = line.contains("VARIABLE 3 (LBR)")
                if radius { series.append([]) }
                continue
            }
            guard radius else { continue }
            let fields = line.split(separator: " ").suffix(3).compactMap { Double($0) }
            XCTAssertEqual(fields.count, 3, String(line))
            series[series.count - 1].append(fields)
        }
        XCTAssertEqual(series.map { $0.count }, [523, 290, 134, 20, 9, 2])
        XCTAssertEqual(vsopEarthRadius, series)
    }

    func testPinnedOracleAndEveryMillisecondBoundary() throws {
        let data = try Data(contentsOf: fixturesURL().appendingPathComponent("raw/earth-apsides/reference.json"))
        let rows = try JSONDecoder().decode(Reference.self, from: data).rows
        let start = utc("1950-01-01T00:00:00Z"), end = utc("2101-01-01T00:00:00Z")
        let all = try earthApsides(from: start, to: end)
        XCTAssertEqual(all.count, 302)
        XCTAssertEqual(all.count, rows.count)
        let apsides = fixturesURL().appendingPathComponent("apsides")
        let horizons = try JSONDecoder().decode([HorizonsRow].self, from: Data(contentsOf: apsides.appendingPathComponent("horizons-earth-apsides.json")))
        let usno = try JSONDecoder().decode([UsnoRow].self, from: Data(contentsOf: apsides.appendingPathComponent("usno-earth-apsides.json")))
        XCTAssertEqual(all.count, horizons.count)
        XCTAssertEqual(all.count, usno.count)
        for (i, a) in all.enumerated() {
            // Horizons range-rate zeros are labeled in TT.
            XCTAssertEqual(a.kind.rawValue, horizons[i].kind)
            let tt = utc("2000-01-01T12:00:00Z").addingTimeInterval(ttDaysFromUt(utDays(a.time)) * 86400)
            XCTAssertLessThan(abs(tt.timeIntervalSince(utc(horizons[i].tt))), 60, horizons[i].tt)
            XCTAssertEqual(a.distanceKm, horizons[i].distanceKm, accuracy: 5, horizons[i].tt)
            // USNO rounds to the minute, and its Delta-T projection diverges after 2050.
            XCTAssertEqual(a.kind.rawValue, usno[i].kind)
            let limit: TimeInterval = usno[i].utc < "2050" ? 90 : 150
            XCTAssertLessThan(abs(a.time.timeIntervalSince(utc(usno[i].utc))), limit, usno[i].utc)
        }
        for (a, row) in zip(all, rows) {
            XCTAssertEqual(a.kind.rawValue, row.kind)
            let reference = try XCTUnwrap(ISO8601DateFormatter.fractional.date(from: row.utc))
            XCTAssertLessThan(abs(a.time.timeIntervalSince(reference)), 2)
            XCTAssertEqual(a.distanceKm, row.distanceKm, accuracy: 0.001)
            XCTAssertTrue(try earthApsides(from: Date(timeIntervalSince1970: ((a.time.timeIntervalSince1970 * 1000).rounded() - 1) / 1000), to: a.time).isEmpty)
            let exact = try earthApsides(from: a.time, to: Date(timeIntervalSince1970: ((a.time.timeIntervalSince1970 * 1000).rounded() + 1) / 1000))
            XCTAssertEqual(exact.first?.time, a.time)
            XCTAssertEqual(exact.first?.distanceKm, a.distanceKm)
            let p = try planetHeliocentricPosition(.earth, at: a.time)
            // planetHeliocentricPosition keeps upstream's shortened radius series, about 2,070 km from the complete series at an apsis.
            XCTAssertEqual(sqrt(p.xAu*p.xAu+p.yAu*p.yAu+p.zAu*p.zAu)*KM_PER_AU, a.distanceKm, accuracy: 2500)
        }
        let split = utc("2026-04-01T00:00:00Z")
        let adjacent = try earthApsides(from: start, to: split) + earthApsides(from: split, to: end)
        XCTAssertEqual(adjacent.map { $0.time }, all.map { $0.time })
        XCTAssertTrue(try earthApsides(from: start, to: start).isEmpty)
        XCTAssertTrue(try earthApsides(from: split, to: start).isEmpty)
        XCTAssertThrowsError(try earthApsides(from: start.addingTimeInterval(-0.001), to: end))
        XCTAssertThrowsError(try earthApsides(from: start, to: end.addingTimeInterval(0.001)))
        XCTAssertThrowsError(try earthApsides(from: end, to: start))
        XCTAssertThrowsError(try earthApsides(from: Date(timeIntervalSince1970: .nan), to: end))
        // Foundation permits sub-millisecond dates; normalization truncates toward zero.
        let negative = Date(timeIntervalSince1970: -1000.0009)
        XCTAssertEqual(try earthApsides(from: negative, to: split).map { $0.time }, try earthApsides(from: Date(timeIntervalSince1970: -1000), to: split).map { $0.time })
    }
}

private extension ISO8601DateFormatter {
    static var fractional: ISO8601DateFormatter {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }
}
