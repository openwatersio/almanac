import {
    type Observer, type Planet, assertSupported, assertSupportedWindowEnd, SUPPORTED_MIN, SUPPORTED_MAX
} from './types.js';
import { aboveWithoutCrossing, planetEvents, planetSampler, sunAltitudeEvents, sunSampler } from './events.js';
import { horizonDip } from './horizon.js';
import { planetAltAz, planetIllumination } from './planets.js';
import { utDays } from './time.js';

/** Appearance at the representative time, with airless visual magnitude. */
export interface ParadePlanet {
    planet: Planet;
    altDeg: number;
    elongationDeg: number;
    magnitude: number;
}

/** A continuous [startUtc, endUtc) window. Membership is for representativeTime. */
export interface PlanetParade {
    startUtc: Date;
    endUtc: Date;
    representativeTime: Date;
    planets: ParadePlanet[];
}

const SKY_PLANETS: Planet[] = ['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'];
const WEEK_MS = 7 * 86400000;

interface StateChange { ms: number; planet: Planet | null; above: boolean; }
interface Stretch { start: number; duration: number; planets: Planet[]; }

function snapshot(start: number, end: number, best: Stretch, observer: Observer): PlanetParade {
    const representativeTime = new Date(best.start + Math.floor(best.duration / 2));
    const planets = best.planets.map(planet => {
        const { altDeg } = planetAltAz(planet, representativeTime, observer);
        const { elongationDeg, magnitude } = planetIllumination(planet, representativeTime);
        return { planet, altDeg, elongationDeg, magnitude };
    });
    return { startUtc: new Date(start), endUtc: new Date(end), representativeTime, planets };
}

/**
 * Find continuous windows with at least `minimumPlanets` (1–7) above the
 * rise/set horizon and the Sun below `sunAltitudeDeg` (−90 to 0, default −6).
 * Includes Uranus and Neptune. No angular spread or brightness filter.
 */
export function planetParades(
    startUtc: Date, endUtc: Date, observer: Observer, minimumPlanets: number,
    sunAltitudeDeg = -6, heightAboveGroundM = 0
): PlanetParade[] {
    if (!Number.isInteger(minimumPlanets) || minimumPlanets < 1 || minimumPlanets > SKY_PLANETS.length)
        throw new RangeError('minimumPlanets must be an integer from 1 to 7');
    if (!Number.isFinite(sunAltitudeDeg) || sunAltitudeDeg < -90 || sunAltitudeDeg > 0)
        throw new RangeError('sunAltitudeDeg must be in [-90, 0]');
    assertSupported(startUtc);
    assertSupportedWindowEnd(endUtc);
    const dip = horizonDip(observer, heightAboveGroundM);
    const start = startUtc.getTime(), end = endUtc.getTime();
    if (start >= end) return [];

    const results: PlanetParade[] = [];
    const up = new Set<Planet>();
    let dark = false;
    let cursor = start, windowStart = start;
    let best: Stretch | undefined;

    // Membership is constant between crossings. Equal timestamps leave no
    // stretch to score, so simultaneous changes cannot split a window.
    function advance(to: number) {
        if (to <= cursor) return;
        if (dark && up.size >= minimumPlanets) {
            if (!best) windowStart = cursor;
            const duration = to - cursor;
            if (!best || up.size > best.planets.length ||
                (up.size === best.planets.length && duration > best.duration)) {
                best = { start: cursor, duration, planets: SKY_PLANETS.filter(p => up.has(p)) };
            }
        } else if (best) {
            results.push(snapshot(windowStart, cursor, best, observer));
            best = undefined;
        }
        cursor = to;
    }

    // Fixed bounds keep crossings stable across split queries. Seed each
    // block independently: a crossing at the join can round out of both
    // half-open searches. Only an actual state change advances the cursor.
    const first = Math.floor(start / WEEK_MS) * WEEK_MS;
    for (let week = first; week < end; week += WEEK_MS) {
        const a = new Date(Math.max(week, SUPPORTED_MIN));
        const b = new Date(Math.min(week + WEEK_MS, SUPPORTED_MAX));
        const middleUt = (utDays(a) + utDays(b)) / 2;
        const changes: StateChange[] = [];
        const sun = sunAltitudeEvents(a, b, observer, sunAltitudeDeg);
        if (sun[0]?.time.getTime() !== a.getTime()) {
            const above = sun.length ? sun[0].kind === 'falling'
                : aboveWithoutCrossing(sunSampler(observer, 0), sunAltitudeDeg, middleUt);
            changes.push({ ms: a.getTime(), planet: null, above });
        }
        for (const e of sun) changes.push({ ms: e.time.getTime(), planet: null, above: e.kind === 'rising' });
        for (const planet of SKY_PLANETS) {
            const events = planetEvents(planet, a, b, observer, heightAboveGroundM);
            if (events[0]?.time.getTime() !== a.getTime()) {
                const above = events.length ? events[0].kind === 'set'
                    : aboveWithoutCrossing(planetSampler(planet, observer, dip), null, middleUt);
                changes.push({ ms: a.getTime(), planet, above });
            }
            for (const e of events) changes.push({ ms: e.time.getTime(), planet, above: e.kind === 'rise' });
        }
        changes.sort((x, y) => x.ms - y.ms);
        for (const { ms, planet, above } of changes) {
            if (ms >= end) break;
            if ((planet === null ? !dark : up.has(planet)) === above) continue;
            advance(ms);
            if (planet === null) dark = !above;
            else if (above) up.add(planet);
            else up.delete(planet);
        }
    }
    advance(end);
    if (best) results.push(snapshot(windowStart, end, best, observer));
    return results;
}
