#!/usr/bin/env node
// Cross-port parity corpus: canonical inputs + quantized outputs that catch
// port drift below physical tolerances. Covers positions/altaz/illumination
// every 8 days 1950-2100, monthly sun/moon events and phases over 2026,
// every lunar eclipse 1950-2100, every solar eclipse each observer can see
// 1950-2100, Sun altitude crossings and Sun/Moon transits over four months of
// 2026, Moon orientation every 8 days 1950-2100, obscuration through two Victoria partials, every global solar
// eclipse 1950-2100 with next/previous anchors and range windows, the axis
// point through one hybrid eclipse, and one full central line.
// Consumes the BUILT TS package (public API only -- `npm run build` in
// typescript/ first) and writes scaled-integer JSON under fixtures/parity/.
// Row order is fixed (ascending sample time / observer index / eclipse peak);
// provenance (the two ports' generating commit shas, passed as argv --
// never exec'd, never compared) lands only in the uncompared meta.json.
//
// `--check` regenerates and compares against the committed files via a
// NEAR-EXACT structural (decoded, not byte) check -- this is the TS side's
// "regenerate candidate, compare to committed" half of the parity contract;
// the Swift side's half is ParityTests.swift's reproduction check. Same
// epsilons both sides: see the near-exact block below for why byte-exact
// doesn't hold even within one language.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
    sunPosition, moonPosition, starPosition, greenwichSiderealTime, sunAltAz, moonAltAz, starAltAz, moonIllumination,
    sunIsUp, sunEvents, moonEvents, searchMoonPhases,
    lunarEclipses, lunarEclipseVisibility,
    solarEclipses, solarObscuration, nextSolarEclipse, previousSolarEclipse,
    nextGlobalSolarEclipse, previousGlobalSolarEclipse, globalSolarEclipses,
    solarEclipseAxisPoint, solarEclipseCentralLine,
    horizonDip, planetHeliocentricPosition, planetHeliocentricAlignment, planetPosition, planetAltAz,
    planetIllumination, planetEvents, planetParades,
    sunAltitudeEvents, sunTransits, moonTransits, moonOrientation,
    seasons, moonApsides, earthApsides, equationOfTime,
} from "../../typescript/dist/index.js";

const FIXTURES_DIR = new URL("../parity/", import.meta.url);

// ---------------------------------------------------------------- coverage

const DAY_MS = 86400000;
export const MIN_MS = Date.UTC(1950, 0, 1);
export const MAX_MS = Date.UTC(2101, 0, 1);
const SAMPLE_STEP_MS = 8 * DAY_MS;

/** Every 8 days over the full supported interval [1950-01-01, 2101-01-01). */
export function sampleTimesMs() {
    const out = [];
    for (let t = MIN_MS; t < MAX_MS; t += SAMPLE_STEP_MS) out.push(t);
    return out;
}

export const VICTORIA = { latitudeDeg: 48.4284, longitudeDeg: -123.3656 };
const N60 = { latitudeDeg: 60, longitudeDeg: -123.052 };
const EQUATOR = { latitudeDeg: 0, longitudeDeg: -123.052 };
export const OBSERVERS = [VICTORIA, N60, EQUATOR];
/** Betelgeuse, ICRS J2000 (fixtures/raw/stars/simbad-alf-Ori.txt) — the positions and altaz rows' fixed star. */
export const BETELGEUSE = { raDeg: 88.792939, decDeg: 7.407064 };

/** The 12 calendar-month windows of 2026, half-open. */
export function monthWindows2026() {
    const out = [];
    for (let m = 0; m < 12; m++) {
        out.push({ startMs: Date.UTC(2026, m, 1), endMs: Date.UTC(2026, m + 1, 1) });
    }
    return out;
}

export const PHASE_WINDOW_2026 = { startMs: Date.UTC(2026, 0, 1), endMs: Date.UTC(2027, 0, 1) };

/** solarObscuration sampled every two minutes through two Victoria partials: 2024-04-08 (17%) and 2017-08-21 (deep). */
export const OBSCURATION_TRACKS = [
    { observerIdx: 0, startMs: Date.UTC(2024, 3, 8, 17, 30), endMs: Date.UTC(2024, 3, 8, 19, 30), stepMs: 120000 },
    { observerIdx: 0, startMs: Date.UTC(2017, 7, 21, 16, 0), endMs: Date.UTC(2017, 7, 21, 18, 30), stepMs: 120000 },
];

/** Global solar eclipse anchors for next and previous: the interval's first and last eclipses, and some between. */
export const GLOBAL_SOLAR_ANCHORS_MS = [
    Date.UTC(1950, 5, 1), Date.UTC(1975, 0, 1), Date.UTC(2000, 0, 1), Date.UTC(2026, 8, 27),
    Date.UTC(2050, 0, 1), Date.UTC(2075, 0, 1), Date.UTC(2100, 5, 1),
];

/** Global solar eclipse windows: the whole interval, a year with a total and an annular eclipse, a year of partials, and an empty window. */
export const GLOBAL_SOLAR_WINDOWS = [
    { startMs: MIN_MS, endMs: MAX_MS },
    { startMs: Date.UTC(2026, 0, 1), endMs: Date.UTC(2027, 0, 1) },
    { startMs: Date.UTC(2025, 0, 1), endMs: Date.UTC(2026, 0, 1) },
    { startMs: Date.UTC(2026, 8, 1), endMs: Date.UTC(2027, 0, 1) },
];

/** solarEclipseAxisPoint every five minutes through the 2023-04-20 hybrid: misses before and after, and the kind changing along the path. */
export const AXIS_TRACK = { startMs: Date.UTC(2023, 3, 20, 1, 0), endMs: Date.UTC(2023, 3, 20, 7, 30), stepMs: 300000 };

/** The full central line of the glancing 2044-08-23 total, from an instant inside its path, at the default step. */
export const CENTRAL_LINE_AT_MS = Date.UTC(2044, 7, 23, 1, 15, 34);

// -------------------------------------------------------------- quantizing

const ANGLE_SCALE = 1e6;      // degrees -> micro-degrees
const KM_SCALE = 1e3;         // km -> metres
const AU_SCALE = 1e9;         // AU -> nano-AU
const FRACTION_SCALE = 1e6;   // dimensionless ratios (illum fraction, phase, eclipse magnitudes)
const EVENT_TIME_QUANTUM_MS = 100;

const qAngle = (deg) => Math.round(deg * ANGLE_SCALE);
const qKm = (km) => Math.round(km * KM_SCALE);
const qAu = (au) => Math.round(au * AU_SCALE);
const qFrac = (x) => Math.round(x * FRACTION_SCALE);
/** Event/eclipse instants: quantized to 100 ms (consistent with the <1s root
 *  convergence). Position/illumination sample times are the exact input ms
 *  and are never passed through this. */
const qEventMs = (d) => Math.round(d.getTime() / EVENT_TIME_QUANTUM_MS) * EVENT_TIME_QUANTUM_MS;
const qNullableEventMs = (d) => (d === null ? null : qEventMs(d));

// ------------------------------------------------------------- corpus rows

function buildPositionsAltazIllumination() {
    const positions = [];
    const altaz = [];
    const illumination = [];
    for (const tMs of sampleTimesMs()) {
        const t = new Date(tMs);
        const sun = sunPosition(t);
        const moon = moonPosition(t);
        const star = starPosition(BETELGEUSE.raDeg, BETELGEUSE.decDeg, t);
        positions.push({
            tMs,
            sun: { raDeg: qAngle(sun.raDeg), decDeg: qAngle(sun.decDeg), distanceAu: qAu(sun.distanceAu) },
            moon: { raDeg: qAngle(moon.raDeg), decDeg: qAngle(moon.decDeg), distanceKm: qKm(moon.distanceKm) },
            star: { raDeg: qAngle(star.raDeg), decDeg: qAngle(star.decDeg) },
            siderealDeg: qAngle(greenwichSiderealTime(t)),
        });

        const sunAa = sunAltAz(t, VICTORIA);
        const moonAa = moonAltAz(t, VICTORIA);
        const starAa = starAltAz(BETELGEUSE.raDeg, BETELGEUSE.decDeg, t, VICTORIA);
        altaz.push({
            tMs,
            sunIsUp: sunIsUp(t, VICTORIA),
            sun: { azDeg: qAngle(sunAa.azDeg), altDeg: qAngle(sunAa.altDeg) },
            moon: { azDeg: qAngle(moonAa.azDeg), altDeg: qAngle(moonAa.altDeg) },
            star: { azDeg: qAngle(starAa.azDeg), altDeg: qAngle(starAa.altDeg) },
        });

        const illum = moonIllumination(t);
        illumination.push({
            tMs,
            fraction: qFrac(illum.fraction),
            phaseAngleDeg: qAngle(illum.phaseAngleDeg),
            phase: qFrac(illum.phase),
            waxing: illum.waxing,
        });
    }
    return { positions, altaz, illumination };
}

function buildEvents() {
    const sunRows = [];
    const moonRows = [];
    for (let observerIdx = 0; observerIdx < OBSERVERS.length; observerIdx++) {
        const observer = OBSERVERS[observerIdx];
        for (const { startMs, endMs } of monthWindows2026()) {
            for (const e of sunEvents(new Date(startMs), new Date(endMs), observer)) {
                sunRows.push({ observerIdx, tMs: qEventMs(e.time), kind: e.kind });
            }
            for (const e of moonEvents(new Date(startMs), new Date(endMs), observer)) {
                moonRows.push({ observerIdx, tMs: qEventMs(e.time), kind: e.kind });
            }
        }
    }
    const phaseRows = searchMoonPhases(
        new Date(PHASE_WINDOW_2026.startMs), new Date(PHASE_WINDOW_2026.endMs)
    ).map((e) => ({ tMs: qEventMs(e.time), phase: e.phase }));

    return { observers: OBSERVERS, sunEvents: sunRows, moonEvents: moonRows, moonPhases: phaseRows };
}

/** Every season 1950-2100, every apsis of 2026, and the equation of time at the 8-day sample times. */
function buildCycles() {
    const seasonRows = seasons(new Date(MIN_MS), new Date(MAX_MS))
        .map((e) => ({ tMs: qEventMs(e.time), kind: e.kind }));
    const apsisRows = moonApsides(new Date(PHASE_WINDOW_2026.startMs), new Date(PHASE_WINDOW_2026.endMs))
        .map((a) => ({ tMs: qEventMs(a.time), kind: a.kind, distanceKm: qKm(a.distanceKm) }));
    const eotRows = sampleTimesMs().map((tMs) => ({ tMs, minutes: qFrac(equationOfTime(new Date(tMs))) }));
    return { seasons: seasonRows, apsides: apsisRows, earthApsides: earthApsides(new Date(MIN_MS), new Date(MAX_MS)).map(a => ({ tMs: qEventMs(a.time), kind: a.kind, distanceKm: qKm(a.distanceKm) })), equationOfTime: eotRows };
}

function buildEclipses() {
    // Eclipse tests prove next/previous walks reproduce this range exactly;
    // one corpus therefore gates all three search paths without duplicate data.
    const found = lunarEclipses(new Date(MIN_MS), new Date(MAX_MS));

    const eclipses = found.map((e) => ({
        kind: e.kind,
        peakMs: qEventMs(e.peak),
        magUmbral: qFrac(e.magUmbral),
        magPenumbral: qFrac(e.magPenumbral),
        p1Ms: qEventMs(e.p1),
        u1Ms: qNullableEventMs(e.u1),
        u2Ms: qNullableEventMs(e.u2),
        u3Ms: qNullableEventMs(e.u3),
        u4Ms: qNullableEventMs(e.u4),
        p4Ms: qEventMs(e.p4),
        visibility: OBSERVERS.map((observer) => {
            const v = lunarEclipseVisibility(e, observer);
            return {
                visibleAtPeak: v.visibleAtPeak,
                moonGeometricAltAtPeakDeg: qAngle(v.moonGeometricAltAtPeakDeg),
                contactsVisible: { ...v.contactsVisible },
            };
        }),
    }));

    return { observers: OBSERVERS, eclipses };
}

function buildSolar() {
    // Solar eclipses are observer-bound: every observer gets the full range.
    // The solar tests prove next/previous walks reproduce it exactly.
    const eclipses = [];
    for (let observerIdx = 0; observerIdx < OBSERVERS.length; observerIdx++) {
        for (const e of solarEclipses(new Date(MIN_MS), new Date(MAX_MS), OBSERVERS[observerIdx])) {
            eclipses.push({
                observerIdx,
                kind: e.kind,
                obscuration: qFrac(e.obscuration),
                c1Ms: qEventMs(e.c1),
                c2Ms: qNullableEventMs(e.c2),
                peakMs: qEventMs(e.peak),
                c3Ms: qNullableEventMs(e.c3),
                c4Ms: qEventMs(e.c4),
                sunAltDeg: {
                    c1: qAngle(e.sunAltDeg.c1),
                    c2: e.sunAltDeg.c2 === null ? null : qAngle(e.sunAltDeg.c2),
                    peak: qAngle(e.sunAltDeg.peak),
                    c3: e.sunAltDeg.c3 === null ? null : qAngle(e.sunAltDeg.c3),
                    c4: qAngle(e.sunAltDeg.c4),
                },
            });
        }
    }
    const obscuration = [];
    for (const { observerIdx, startMs, endMs, stepMs } of OBSCURATION_TRACKS) {
        for (let tMs = startMs; tMs <= endMs; tMs += stepMs) {
            obscuration.push({ observerIdx, tMs, value: qFrac(solarObscuration(new Date(tMs), OBSERVERS[observerIdx])) });
        }
    }
    return { observers: OBSERVERS, eclipses, obscuration };
}

function globalSolarRow(e) {
    return {
        kind: e.kind,
        peakMs: qEventMs(e.peak),
        axisDistanceKm: qKm(e.axisDistanceKm),
        latitudeDeg: e.latitudeDeg === null ? null : qAngle(e.latitudeDeg),
        longitudeDeg: e.longitudeDeg === null ? null : qAngle(e.longitudeDeg),
        obscuration: e.obscuration === null ? null : qFrac(e.obscuration),
        greatestLatitudeDeg: qAngle(e.greatestLatitudeDeg),
        greatestLongitudeDeg: qAngle(e.greatestLongitudeDeg),
        greatestObscuration: qFrac(e.greatestObscuration),
    };
}

function buildGlobalSolar() {
    // The global solar tests prove next/previous walks reproduce the full
    // range exactly; the anchors put both single-eclipse entry points in the
    // corpus as well.
    const anchors = GLOBAL_SOLAR_ANCHORS_MS.map((tMs) => ({
        tMs,
        next: globalSolarRow(nextGlobalSolarEclipse(new Date(tMs))),
        previous: globalSolarRow(previousGlobalSolarEclipse(new Date(tMs))),
    }));
    const windows = GLOBAL_SOLAR_WINDOWS.map(({ startMs, endMs }) => ({
        startMs,
        endMs,
        eclipses: globalSolarEclipses(new Date(startMs), new Date(endMs)).map(globalSolarRow),
    }));
    return { anchors, windows };
}

function axisPointRow(p) {
    return {
        latitudeDeg: qAngle(p.latitudeDeg),
        longitudeDeg: qAngle(p.longitudeDeg),
        kind: p.kind,
        obscuration: qFrac(p.obscuration),
    };
}

function buildCentralLine() {
    const axisTrack = [];
    for (let tMs = AXIS_TRACK.startMs; tMs <= AXIS_TRACK.endMs; tMs += AXIS_TRACK.stepMs) {
        const p = solarEclipseAxisPoint(new Date(tMs));
        axisTrack.push({ tMs, point: p === null ? null : axisPointRow(p) });
    }
    const centralLine = solarEclipseCentralLine(new Date(CENTRAL_LINE_AT_MS))
        .map((p) => ({ tMs: qEventMs(p.time), ...axisPointRow(p) }));
    return { axisTrack, centralLine };
}

function json(obj) {
    return JSON.stringify(obj, null, 2) + "\n";
}

function buildMeta(tsCommit, swiftCommit, files) {
    return json({
        source: "fixtures/generate/parity.mjs -- cross-port parity corpus, computed values only (no external reference)",
        generatedAt: new Date().toISOString(),
        tsCommit,
        swiftCommit,
        note: "Provenance only -- never compared. Scales/tolerances below are read by both ports' parity tests; changing them is a spec change, not a fixture regen.",
        scales: { angleDeg: ANGLE_SCALE, distanceKm: KM_SCALE, distanceAu: AU_SCALE, fraction: FRACTION_SCALE },
        tolerances: { angleDeg: 1e-5, distanceKm: 1e-2, distanceAu: 1e-8, fraction: 1e-5, timeMs: 100 },
        eventTimeQuantumMs: EVENT_TIME_QUANTUM_MS,
        counts: {
            samples: files.positions.length,
            sunEvents: files.events.sunEvents.length,
            moonEvents: files.events.moonEvents.length,
            moonPhases: files.events.moonPhases.length,
            eclipses: files.eclipses.eclipses.length,
            solarEclipses: files.solar.eclipses.length,
            obscurationSamples: files.solar.obscuration.length,
            globalSolarAnchors: files.globalSolar.anchors.length,
            globalSolarEclipses: files.globalSolar.windows.reduce((n, w) => n + w.eclipses.length, 0),
            axisTrackSamples: files.centralLine.axisTrack.length,
            centralLinePoints: files.centralLine.centralLine.length,
            seasons: files.cycles.seasons.length,
            apsides: files.cycles.apsides.length,
            earthApsides: files.cycles.earthApsides.length,
            equationOfTimeSamples: files.cycles.equationOfTime.length,
            planetHeliocentric: files.planets.heliocentric.length,
            planetAlignments: files.planets.alignments.length,
            planetSky: files.planets.sky.length,
            planetEventWindows: files.planets.events.length,
            planetParadeSearches: files.planets.parades.length,
            sunAltitudeEvents: files.suncalc.altitudeEvents.length,
            transits: files.suncalc.transits.length,
            moonOrientationSamples: files.suncalc.orientation.length,
        },
        planetCoverage: "Annual 1950–2100 samples, both supported edges, conjunction/crescent dates, elevated and ground-level events, polar grazing pairs, parades across twilight, DST and polar windows",
    });
}

export function buildCorpus() {
    const { positions, altaz, illumination } = buildPositionsAltazIllumination();
    const events = buildEvents();
    const eclipses = buildEclipses();
    const solar = buildSolar();
    const globalSolar = buildGlobalSolar();
    const centralLine = buildCentralLine();
    const cycles = buildCycles();
    const horizon = JSON.parse(readFileSync(new URL('../horizon/dip.json', import.meta.url), 'utf8'))
        .map(({ observer, heightAboveGroundM }) => ({ observer, heightAboveGroundM, dipDeg: qAngle(horizonDip(observer, heightAboveGroundM)) }));
    const height = buildHeightCases();
    const planets = buildPlanets();
    const suncalc = buildSunCalc();
    return { positions, altaz, illumination, events, eclipses, solar, globalSolar, centralLine, horizon, height, planets, suncalc, cycles };
}

/** The 70.5°N observer whose winter and summer days graze the SunCalc altitudes. */
const POLAR = { latitudeDeg: 70.5, longitudeDeg: -123.052 };
export const SUNCALC_OBSERVERS = [...OBSERVERS, POLAR];
export const SUNCALC_ALTITUDES = [6, -0.3, -4, -8];
/** January, April, July, and October 2026. */
export const SUNCALC_WINDOWS = monthWindows2026().filter((_, m) => m % 3 === 0);

function buildSunCalc() {
    const altitudeEvents = [], transits = [];
    for (let observerIdx = 0; observerIdx < SUNCALC_OBSERVERS.length; observerIdx++) {
        const observer = SUNCALC_OBSERVERS[observerIdx];
        for (const { startMs, endMs } of SUNCALC_WINDOWS) {
            const start = new Date(startMs), end = new Date(endMs);
            for (const altitudeDeg of SUNCALC_ALTITUDES) {
                for (const e of sunAltitudeEvents(start, end, observer, altitudeDeg)) {
                    altitudeEvents.push({ observerIdx, altitudeDeg, tMs: qEventMs(e.time), kind: e.kind });
                }
            }
            for (const [body, search] of [['sun', sunTransits], ['moon', moonTransits]]) {
                for (const e of search(start, end, observer)) transits.push({ observerIdx, body, tMs: qEventMs(e.time), kind: e.kind });
            }
        }
    }
    const orientation = sampleTimesMs().map((tMs) => {
        const o = moonOrientation(new Date(tMs), VICTORIA);
        return { tMs, brightLimbAngleDeg: qAngle(o.brightLimbAngleDeg), parallacticAngleDeg: qAngle(o.parallacticAngleDeg) };
    });
    return { observers: SUNCALC_OBSERVERS, altitudeEvents, transits, orientation };
}

function buildPlanets() {
    const names = ['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];
    const times = new Set([MIN_MS, MAX_MS - 1]);
    for (let year = 1950; year <= 2100; year++) times.add(Date.UTC(year, 0, 1));
    for (const date of ['2025-03-23', '2026-03-03T20:00:00Z', '2026-11-18', '2060-05-23', '2071-07-25']) times.add(Date.parse(date));
    const grazing = JSON.parse(readFileSync(new URL('../planets/grazing-cases.json', import.meta.url), 'utf8'));
    for (const row of grazing) times.add(Date.parse(row.startUtc));
    const heliocentric = [], sky = [], events = [];
    for (const tMs of [...times].sort((a, b) => a - b)) {
        const time = new Date(tMs);
        for (const planet of names) {
            const helio = planetHeliocentricPosition(planet, time);
            heliocentric.push({ planet, tMs, xAu: qAu(helio.xAu), yAu: qAu(helio.yAu), zAu: qAu(helio.zAu) });
            if (planet === 'earth') continue;
            const position = planetPosition(planet, time), altaz = planetAltAz(planet, time, VICTORIA), illumination = planetIllumination(planet, time);
            sky.push({ planet, tMs,
                position: { raDeg: qAngle(position.raDeg), decDeg: qAngle(position.decDeg), distanceAu: qAu(position.distanceAu) },
                altaz: { azDeg: qAngle(altaz.azDeg), altDeg: qAngle(altaz.altDeg) },
                illumination: { fraction: qFrac(illumination.fraction), phaseAngleDeg: qAngle(illumination.phaseAngleDeg), magnitude: qFrac(illumination.magnitude), elongationDeg: qAngle(illumination.elongationDeg) },
            });
        }
    }
    const windows = JSON.parse(readFileSync(new URL('../planets/events.json', import.meta.url), 'utf8')).concat(grazing);
    for (const planet of names.filter(p => p !== 'earth')) {
        windows.push({ planet, observer: VICTORIA, startUtc: new Date(MIN_MS).toISOString(), endUtc: new Date(MIN_MS + 2 * DAY_MS).toISOString() });
        windows.push({ planet, observer: VICTORIA, startUtc: new Date(MAX_MS - 2 * DAY_MS).toISOString(), endUtc: new Date(MAX_MS).toISOString() });
        windows.push({ planet, observer: VICTORIA, startUtc: '2026-03-20T00:00:00Z', endUtc: '2026-03-22T00:00:00Z' });
    }
    for (const row of windows) {
        const observer = { elevationM: 0, ...row.observer }, heightAboveGroundM = row.heightAboveGroundM ?? 0;
        const startMs = Date.parse(row.startUtc), endMs = Date.parse(row.endUtc);
        const found = planetEvents(row.planet, new Date(startMs), new Date(endMs), observer, heightAboveGroundM);
        events.push({ planet: row.planet, observer, heightAboveGroundM, startMs, endMs,
            events: found.map(e => ({ tMs: qEventMs(e.time), kind: e.kind })) });
    }
    const alignments = [
        { planets: names, tMs: MIN_MS },
        { planets: ['earth'], tMs: -1234 },
        { planets: ['mars', 'jupiter'], tMs: Date.UTC(2000, 0, 1, 12) },
        { planets: names.slice(0, 6), tMs: Date.UTC(2020, 6, 14) },
        { planets: ['neptune', 'saturn', 'mars', 'saturn'], tMs: Date.UTC(2026, 2, 20) },
        { planets: names, tMs: MAX_MS - 1 },
    ].map(({ planets, tMs }) => {
        const arc = planetHeliocentricAlignment(planets, new Date(tMs));
        return { planets, tMs, spreadDeg: qAngle(arc.spreadDeg),
            startLongitudeDeg: qAngle(arc.startLongitudeDeg), endLongitudeDeg: qAngle(arc.endLongitudeDeg) };
    });
    return { heliocentric, alignments, sky, events, parades: buildParades() };
}

function buildParades() {
    const site = { ...VICTORIA, elevationM: 100 };
    const pole = { latitudeDeg: 90, longitudeDeg: 0, elevationM: 0 };
    function search(startMs, endMs, minimumPlanets, sunAltitudeDeg = -6, heightAboveGroundM = 0, observer = site) {
        const found = planetParades(new Date(startMs), new Date(endMs), observer, minimumPlanets, sunAltitudeDeg, heightAboveGroundM);
        const windows = found.map(w => ({
            startMs: qEventMs(w.startUtc), endMs: qEventMs(w.endUtc), representativeMs: qEventMs(w.representativeTime),
            planets: w.planets.map(p => ({
                planet: p.planet, altDeg: qAngle(p.altDeg), elongationDeg: qAngle(p.elongationDeg), magnitude: qFrac(p.magnitude),
            })),
        }));
        return { observer, startMs, endMs, minimumPlanets, sunAltitudeDeg, heightAboveGroundM, windows };
    }
    return [
        search(MIN_MS, MIN_MS + DAY_MS, 1),
        search(Date.UTC(2025, 1, 28), Date.UTC(2025, 2, 1), 7),
        search(Date.UTC(2025, 2, 9, 8), Date.UTC(2025, 2, 10, 7), 3),
        search(Date.UTC(2025, 10, 2, 7), Date.UTC(2025, 10, 3, 8), 4),
        search(Date.UTC(2026, 2, 20), Date.UTC(2026, 2, 22), 3, -6, 100),
        search(Date.UTC(2026, 5, 20), Date.UTC(2026, 5, 22), 1, 0, 0, pole),
        search(Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 25), 2, -12, 0, pole),
        search(MAX_MS - DAY_MS, MAX_MS, 2, -18),
    ];
}

function buildHeightCases() {
    const eventObserver = { ...VICTORIA, elevationM: 100 };
    const startMs = Date.UTC(2026, 2, 20), endMs = Date.UTC(2026, 2, 22);
    const start = new Date(startMs), end = new Date(endMs);
    const eventRows = events => events.map(e => ({ tMs: qEventMs(e.time), kind: e.kind }));
    const solarObserver = { latitudeDeg: 20, longitudeDeg: 5.5, elevationM: 100 };
    const solarStartMs = Date.UTC(2026, 7, 12), solarEndMs = Date.UTC(2026, 7, 13);
    const solarStart = new Date(solarStartMs), solarEnd = new Date(solarEndMs);
    const local = solarEclipses(solarStart, solarEnd, solarObserver, 100);
    const lunarObserver = { latitudeDeg: 48.4284, longitudeDeg: -74.8, elevationM: 100 };
    const afterMs = Date.UTC(2026, 2, 1);
    const lunar = lunarEclipses(new Date(afterMs), new Date(Date.UTC(2026, 3, 1)))[0];
    const visibility = lunarEclipseVisibility(lunar, lunarObserver, 100);
    return {
        events: { observer: eventObserver, heightAboveGroundM: 100, startMs, endMs, sun: eventRows(sunEvents(start, end, eventObserver, 100)), moon: eventRows(moonEvents(start, end, eventObserver, 100)) },
        solar: { observer: solarObserver, heightAboveGroundM: 100, startMs: solarStartMs, endMs: solarEndMs, peaksMs: local.map(e => qEventMs(e.peak)), altitudes: local.map(e => ({ c1: qAngle(e.sunAltDeg.c1), peak: qAngle(e.sunAltDeg.peak), c4: qAngle(e.sunAltDeg.c4) })), nextPeakMs: qEventMs(nextSolarEclipse(solarStart, solarObserver, 100).peak), previousPeakMs: qEventMs(previousSolarEclipse(solarEnd, solarObserver, 100).peak) },
        lunar: { observer: lunarObserver, heightAboveGroundM: 100, afterMs, visibleAtPeak: visibility.visibleAtPeak, moonGeometricAltAtPeakDeg: qAngle(visibility.moonGeometricAltAtPeakDeg), contactsVisible: visibility.contactsVisible },
    };
}

// ------------------------------------------------------- near-exact check
//
// `--check` decodes the committed and freshly-computed corpora and compares
// them field-by-field, not byte-for-byte -- and not even at strict integer
// equality. The eclipse rows come from an iterative root search
// (nextLunarEclipse's bisection walk), which amplifies ULP-level Math.*
// differences across V8 versions/platforms (this repo generates locally on
// macOS; CI's `typescript` job runs Node 22 on ubuntu) into an occasional
// rounding-boundary flip in the least-significant scaled-integer digit or a
// single 100 ms time quantum. This is the same phenomenon the Swift port's
// ParityTests.swift already ratified an epsilon for in its
// `testExactReproduction` (reproScaleTol = 5 scaled units, reproTimeMs =
// 100 ms = one time quantum) -- measured there at 13 of ~50,000+ compared
// scaled ints (max drift 4 of 1e6 == 4e-6 deg) and 1 of ~2,000 compared
// event times (drift exactly one 100 ms quantum). REPRO_SCALE_TOL /
// REPRO_TIME_MS below reuse that same ratified value: 5 scaled units is
// ~5e-6 deg on the angle-scaled fields, ~2500x under the spec's physical
// parity tolerance of 1e-5 deg (`fixtures/parity/meta.json`'s
// `tolerances.angleDeg`), and 100 ms has no headroom to tighten further
// since event/eclipse instants are themselves quantized to
// EVENT_TIME_QUANTUM_MS. Exact-input sample times (`tMs` on
// positions/altaz/illumination) are never computed -- they're the loop
// index in `sampleTimesMs()` -- so they get no slack and must match
// exactly; row counts, shapes, kinds, and booleans are likewise exact.
const REPRO_SCALE_TOL = 5;
const REPRO_TIME_MS = 100;
const SCALED = "scaled", TIME = "time", INTEGER = "integer";
const NUMBER = "number", STRING = "string", BOOLEAN = "boolean";
const nullable = schema => ({ nullable: schema });
const CONTACTS = { p1: BOOLEAN, u1: nullable(BOOLEAN), u2: nullable(BOOLEAN), u3: nullable(BOOLEAN), u4: nullable(BOOLEAN), p4: BOOLEAN };

const OBSERVER_SCHEMA = { latitudeDeg: NUMBER, longitudeDeg: NUMBER };
const GLOBAL_SOLAR_ECLIPSE_SCHEMA = {
    kind: STRING, peakMs: TIME, axisDistanceKm: SCALED,
    latitudeDeg: nullable(SCALED), longitudeDeg: nullable(SCALED), obscuration: nullable(SCALED),
    greatestLatitudeDeg: SCALED, greatestLongitudeDeg: SCALED, greatestObscuration: SCALED,
};
const AXIS_POINT_SCHEMA = { latitudeDeg: SCALED, longitudeDeg: SCALED, kind: STRING, obscuration: SCALED };
const ROW_SCHEMAS = {
    positions: {
        tMs: INTEGER,
        sun: { raDeg: SCALED, decDeg: SCALED, distanceAu: SCALED },
        moon: { raDeg: SCALED, decDeg: SCALED, distanceKm: SCALED },
        star: { raDeg: SCALED, decDeg: SCALED },
        siderealDeg: SCALED,
    },
    altaz: {
        tMs: INTEGER,
        sunIsUp: BOOLEAN,
        sun: { azDeg: SCALED, altDeg: SCALED },
        moon: { azDeg: SCALED, altDeg: SCALED },
        star: { azDeg: SCALED, altDeg: SCALED },
    },
    illumination: { tMs: INTEGER, fraction: SCALED, phaseAngleDeg: SCALED, phase: SCALED, waxing: BOOLEAN },
    sunEvent: { observerIdx: INTEGER, tMs: TIME, kind: STRING },
    moonEvent: { observerIdx: INTEGER, tMs: TIME, kind: STRING },
    moonPhase: { tMs: TIME, phase: STRING },
    eclipse: {
        kind: STRING, peakMs: TIME, magUmbral: SCALED, magPenumbral: SCALED,
        p1Ms: TIME, u1Ms: nullable(TIME), u2Ms: nullable(TIME), u3Ms: nullable(TIME), u4Ms: nullable(TIME), p4Ms: TIME,
        visibility: [{
            visibleAtPeak: BOOLEAN, moonGeometricAltAtPeakDeg: SCALED,
            contactsVisible: CONTACTS,
        }],
    },
    solarEclipse: {
        observerIdx: INTEGER, kind: STRING, obscuration: SCALED,
        c1Ms: TIME, c2Ms: nullable(TIME), peakMs: TIME, c3Ms: nullable(TIME), c4Ms: TIME,
        sunAltDeg: { c1: SCALED, c2: nullable(SCALED), peak: SCALED, c3: nullable(SCALED), c4: SCALED },
    },
    obscuration: { observerIdx: INTEGER, tMs: INTEGER, value: SCALED },
    globalSolarAnchor: { tMs: INTEGER, next: GLOBAL_SOLAR_ECLIPSE_SCHEMA, previous: GLOBAL_SOLAR_ECLIPSE_SCHEMA },
    globalSolarWindow: { startMs: INTEGER, endMs: INTEGER, eclipses: [GLOBAL_SOLAR_ECLIPSE_SCHEMA] },
    axisTrack: { tMs: INTEGER, point: nullable(AXIS_POINT_SCHEMA) },
    centralLinePoint: { tMs: TIME, ...AXIS_POINT_SCHEMA },
    season: { tMs: TIME, kind: STRING },
    apsis: { tMs: TIME, kind: STRING, distanceKm: SCALED },
    equationOfTime: { tMs: INTEGER, minutes: SCALED },
};

function validLeaf(schema, value) {
    if (schema === NUMBER) return Number.isFinite(value);
    if (schema === STRING || schema === BOOLEAN) return typeof value === schema;
    return Number.isSafeInteger(value);
}

/** Recursively compares `a` vs `b` against `schema` (object/array of schema,
 *  or a leaf kind), reporting into `ctx` -- never throws, records instead. */
function compareNode(path, schema, a, b, ctx) {
    if (schema.nullable) {
        if (a === null || b === null) {
            if (a !== b) ctx.fail(path, "null on only one side");
            return;
        }
        schema = schema.nullable;
    }
    if (Array.isArray(schema)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
            ctx.fail(path, `row count ${a?.length} vs ${b?.length}`);
            return;
        }
        for (let i = 0; i < a.length; i++) compareNode(`${path}[${i}]`, schema[0], a[i], b[i], ctx);
        return;
    }
    if (typeof schema === "object") {
        for (const value of [a, b]) {
            if (!value || typeof value !== "object" || Array.isArray(value)) {
                ctx.fail(path, "expected an object");
                return;
            }
            for (const key of Object.keys(value)) {
                if (!Object.hasOwn(schema, key)) ctx.fail(`${path}.${key}`, "unexpected key");
            }
        }
        for (const key of Object.keys(schema)) {
            const field = `${path}.${key}`;
            if (!Object.hasOwn(a, key) || !Object.hasOwn(b, key)) ctx.fail(field, "missing key");
            else compareNode(field, schema[key], a[key], b[key], ctx);
        }
        return;
    }
    // Subtracting an absent or nonfinite value can produce NaN, which
    // passes every upper-bound check and serializes as null.
    if (!validLeaf(schema, a) || !validLeaf(schema, b)) {
        ctx.fail(path, `invalid ${schema} value`);
        return;
    }
    if (schema !== SCALED && schema !== TIME) {
        if (a !== b) ctx.fail(path, `${a} vs ${b}`);
        return;
    }
    const tol = schema === SCALED ? REPRO_SCALE_TOL : REPRO_TIME_MS;
    const drift = Math.abs(a - b);
    ctx.trackDrift(schema, path, drift);
    if (drift > tol) ctx.fail(path, `drift ${drift} > ${tol} (${a} vs ${b})`);
}

function newCheckCtx() {
    const drift = new Map();
    const failures = [];
    return {
        drift, failures,
        fail: (path, msg) => failures.push({ path, msg }),
        trackDrift: (kind, path, amount) => {
            const field = path.replace(/\[\d+\]/g, "");
            const cur = drift.get(field);
            if (!cur || amount > cur.max) drift.set(field, { kind, max: amount });
        },
    };
}

/** Near-exact structural compare of one corpus file's fresh vs. committed
 *  (already-decoded) content. Returns a ctx with `.failures` (empty = pass)
 *  and `.drift` (per-field max drift, for diagnostics on failure). */
export function checkFile(rel, fresh, committed) {
    const ctx = newCheckCtx();
    switch (rel) {
        case "planets.json": {
            compareNode("planets", {
                heliocentric: [{ planet: STRING, tMs: INTEGER, xAu: SCALED, yAu: SCALED, zAu: SCALED }],
                alignments: [{ planets: [STRING], tMs: INTEGER, spreadDeg: SCALED, startLongitudeDeg: SCALED, endLongitudeDeg: SCALED }],
                sky: [{ planet: STRING, tMs: INTEGER,
                    position: { raDeg: SCALED, decDeg: SCALED, distanceAu: SCALED },
                    altaz: { azDeg: SCALED, altDeg: SCALED },
                    illumination: { fraction: SCALED, phaseAngleDeg: SCALED, magnitude: SCALED, elongationDeg: SCALED },
                }],
                events: [{ planet: STRING, observer: { ...OBSERVER_SCHEMA, elevationM: NUMBER }, heightAboveGroundM: NUMBER, startMs: INTEGER, endMs: INTEGER, events: [{ tMs: TIME, kind: STRING }] }],
                parades: [{ observer: { ...OBSERVER_SCHEMA, elevationM: NUMBER }, startMs: INTEGER, endMs: INTEGER,
                    minimumPlanets: INTEGER, sunAltitudeDeg: NUMBER, heightAboveGroundM: NUMBER,
                    windows: [{ startMs: TIME, endMs: TIME, representativeMs: TIME,
                        planets: [{ planet: STRING, altDeg: SCALED, elongationDeg: SCALED, magnitude: SCALED }],
                    }],
                }],
            }, fresh, committed, ctx);
            break;
        }
        case "height.json": {
            const site = { ...OBSERVER_SCHEMA, elevationM: NUMBER };
            const common = { observer: site, heightAboveGroundM: NUMBER, startMs: INTEGER, endMs: INTEGER };
            compareNode("height", {
                events: { ...common, sun: [{ tMs: TIME, kind: STRING }], moon: [{ tMs: TIME, kind: STRING }] },
                solar: { ...common, peaksMs: [TIME], altitudes: [{ c1: SCALED, peak: SCALED, c4: SCALED }], nextPeakMs: TIME, previousPeakMs: TIME },
                lunar: { observer: site, heightAboveGroundM: NUMBER, afterMs: INTEGER, visibleAtPeak: BOOLEAN, moonGeometricAltAtPeakDeg: SCALED, contactsVisible: CONTACTS },
            }, fresh, committed, ctx);
            break;
        }
        case "suncalc.json":
            compareNode("suncalc", {
                observers: [OBSERVER_SCHEMA],
                altitudeEvents: [{ observerIdx: INTEGER, altitudeDeg: NUMBER, tMs: TIME, kind: STRING }],
                transits: [{ observerIdx: INTEGER, body: STRING, tMs: TIME, kind: STRING }],
                orientation: [{ tMs: INTEGER, brightLimbAngleDeg: SCALED, parallacticAngleDeg: SCALED }],
            }, fresh, committed, ctx);
            break;
        case "horizon.json": compareNode("horizon", [{ observer: { ...OBSERVER_SCHEMA, elevationM: NUMBER }, heightAboveGroundM: NUMBER, dipDeg: SCALED }], fresh, committed, ctx); break;
        case "positions.json": compareNode("positions", [ROW_SCHEMAS.positions], fresh, committed, ctx); break;
        case "altaz.json": compareNode("altaz", [ROW_SCHEMAS.altaz], fresh, committed, ctx); break;
        case "illumination.json": compareNode("illumination", [ROW_SCHEMAS.illumination], fresh, committed, ctx); break;
        case "events.json":
            compareNode("events", {
                observers: [OBSERVER_SCHEMA],
                sunEvents: [ROW_SCHEMAS.sunEvent],
                moonEvents: [ROW_SCHEMAS.moonEvent],
                moonPhases: [ROW_SCHEMAS.moonPhase],
            }, fresh, committed, ctx);
            break;
        case "eclipses.json":
            compareNode("eclipses", {
                observers: [OBSERVER_SCHEMA],
                eclipses: [ROW_SCHEMAS.eclipse],
            }, fresh, committed, ctx);
            break;
        case "solar.json":
            compareNode("solar", {
                observers: [OBSERVER_SCHEMA],
                eclipses: [ROW_SCHEMAS.solarEclipse],
                obscuration: [ROW_SCHEMAS.obscuration],
            }, fresh, committed, ctx);
            break;
        case "globalSolar.json":
            compareNode("globalSolar", {
                anchors: [ROW_SCHEMAS.globalSolarAnchor],
                windows: [ROW_SCHEMAS.globalSolarWindow],
            }, fresh, committed, ctx);
            break;
        case "centralLine.json":
            compareNode("centralLine", {
                axisTrack: [ROW_SCHEMAS.axisTrack],
                centralLine: [ROW_SCHEMAS.centralLinePoint],
            }, fresh, committed, ctx);
            break;
        case "cycles.json":
            compareNode("cycles", {
                seasons: [ROW_SCHEMAS.season],
                apsides: [ROW_SCHEMAS.apsis],
                earthApsides: [ROW_SCHEMAS.apsis],
                equationOfTime: [ROW_SCHEMAS.equationOfTime],
            }, fresh, committed, ctx);
            break;
        default: throw new Error(`checkFile: no schema for ${rel}`);
    }
    return ctx;
}

// Validate the whole candidate before replacing any committed fixtures.
export function serializeCorpus(raw) {
    return Object.entries(raw).map(([rel, data]) => {
        const [first] = checkFile(rel, data, data).failures;
        if (first) throw new Error(`${first.path}: ${first.msg}`);
        return [rel, json(data)];
    });
}

function reportDrift(rel, ctx) {
    console.error(`DRIFT: ${rel}`);
    if (ctx.drift.size) {
        console.error("  max drift by field:");
        for (const [field, info] of [...ctx.drift.entries()].sort((a, b) => b[1].max - a[1].max)) {
            console.error(`    ${field}: ${info.max} ${info.kind === TIME ? "ms" : "units"}`);
        }
    }
    console.error(`  first offending paths (${ctx.failures.length} total):`);
    for (const f of ctx.failures.slice(0, 5)) console.error(`    ${f.path}: ${f.msg}`);
}

function main() {
    const check = process.argv.includes("--check");
    const positionalArgs = process.argv.slice(2).filter((a) => a !== "--check");
    const [tsCommit = "unknown", swiftCommit = "unknown"] = positionalArgs;

    const files = buildCorpus();
    const raw = {
        "positions.json": files.positions,
        "altaz.json": files.altaz,
        "illumination.json": files.illumination,
        "events.json": files.events,
        "eclipses.json": files.eclipses,
        "solar.json": files.solar,
        "globalSolar.json": files.globalSolar,
        "centralLine.json": files.centralLine,
        "cycles.json": files.cycles,
        "horizon.json": files.horizon,
        "height.json": files.height,
        "planets.json": files.planets,
        "suncalc.json": files.suncalc,
    };
    const metaDest = new URL("meta.json", FIXTURES_DIR);

    if (!check) {
        for (const [rel, text] of serializeCorpus(raw)) writeFileSync(new URL(rel, FIXTURES_DIR), text);
        writeFileSync(metaDest, buildMeta(tsCommit, swiftCommit, files));
        console.log(`parity.mjs: wrote ${Object.keys(raw).length + 1} files`);
        return;
    }

    let drift = false;

    // Provenance is never compared -- only ensure it exists.
    if (!existsSync(metaDest)) { console.error("DRIFT: meta.json (missing)"); drift = true; }

    for (const [rel, fresh] of Object.entries(raw)) {
        const dest = new URL(rel, FIXTURES_DIR);
        if (!existsSync(dest)) { console.error(`DRIFT: ${rel} (missing)`); drift = true; continue; }
        const committed = JSON.parse(readFileSync(dest, "utf8"));
        const ctx = checkFile(rel, fresh, committed);
        if (ctx.failures.length) { reportDrift(rel, ctx); drift = true; }
    }

    if (drift) {
        console.error("parity.mjs --check: drift between the TS-computed candidate and the committed parity corpus");
        process.exit(1);
    }
    console.log(`parity.mjs --check: clean (${Object.keys(raw).length + 1} files, near-exact within ${REPRO_SCALE_TOL} scaled units / ${REPRO_TIME_MS} ms)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
