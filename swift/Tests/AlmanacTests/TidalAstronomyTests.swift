import Foundation
import XCTest
import Almanac

final class TidalAstronomyTests: XCTestCase {
    private struct Fixture: Decodable {
        struct Argument: Decodable { let value: Double; let speed: Double? }
        struct Sample: Decodable { let time: String; let arguments: [Argument] }
        let keys: [String]
        let cases: [Sample]
    }

    func testSlackwaterReference() throws {
        let url = fixturesURL().appendingPathComponent("tidal-astronomy.json")
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for sample in fixture.cases {
            let time = try XCTUnwrap(formatter.date(from: sample.time))
            let state = try tidalAstronomy(time)
            let arguments = [
                state.ninety, state.s, state.h, state.p, state.N, state.pp, state.omega,
                state.i, state.I, state.xi, state.nu, state.nup, state.nupp, state.thMinusS, state.P,
            ]
            XCTAssertEqual(arguments.count, sample.arguments.count)
            for (index, actual) in arguments.enumerated() {
                let expected = sample.arguments[index]
                let label = "\(fixture.keys[index]) at \(sample.time)"
                XCTAssertEqual(actual.value, expected.value, accuracy: 1e-6, label)
                if let speed = expected.speed {
                    XCTAssertEqual(try XCTUnwrap(actual.speed), speed, accuracy: 1e-12, label)
                } else {
                    XCTAssertNil(actual.speed, label)
                }
            }
        }
    }

    func testJ2000Rates() throws {
        let state = try tidalAstronomy(Date(timeIntervalSince1970: 946_728_000))
        XCTAssertEqual(try XCTUnwrap(state.s.speed), 0.5490165198977413, accuracy: 1e-12)
        XCTAssertEqual(try XCTUnwrap(state.thMinusS.speed), 14.492052120109104, accuracy: 1e-12)
        XCTAssertEqual(state.ninety.speed, 0)
        XCTAssertEqual(state.i.speed, 0)
    }

    func testRejectsInstantOutsideTimeClip() {
        XCTAssertThrowsError(try tidalAstronomy(Date(timeIntervalSince1970: 8_640_000_000_001))) {
            XCTAssertEqual($0 as? AlmanacError, .outOfRange)
        }
    }
}
