import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { sunSampler } from '../src/events.js';
import { utDays } from '../src/time.js';
import {
    planetParades, planetAltAz, planetIllumination, planetEvents, sunAltitudeEvents,
    DEFAULT_SUPPORTED_START, DEFAULT_SUPPORTED_END, AlmanacOutOfRangeError,
    type ParadePlanet, type PlanetParade,
} from '../src/index.js';

const reference = JSON.parse(readFileSync(new URL('../../fixtures/planets/parades.json', import.meta.url), 'utf8'));
const { observer } = reference;
const start = new Date(reference.startUtc), end = new Date(reference.endUtc);

it('finds both Victoria windows in independent one-minute Horizons grids', () => {
    const found: PlanetParade[] = planetParades(start, end, observer, reference.minimumPlanets);
    expect(found).toHaveLength(reference.windows.length);
    for (const [i, window] of found.entries()) {
        const row = reference.windows[i];
        expect(Math.abs(+window.startUtc - Date.parse(row.startUtc))).toBeLessThan(60000);
        expect(Math.abs(+window.endUtc - Date.parse(row.endUtc))).toBeLessThan(60000);
        expect(window.planets.map(p => p.planet)).toEqual(row.planets);
        const t = window.representativeTime;
        expect(+t).toBe(+window.startUtc + Math.floor((+window.endUtc - +window.startUtc) / 2));
        for (const { planet } of window.planets) {
            const { altDeg } = planetAltAz(planet, t, observer);
            const { elongationDeg, magnitude } = planetIllumination(planet, t);
            const expected: ParadePlanet = { planet, altDeg, elongationDeg, magnitude };
            expect(window.planets).toContainEqual(expected);
        }
    }
});

it('stays continuous when Venus sets, retaining the three-planet stretch for the snapshot', () => {
    const two = planetParades(start, end, observer, 2);
    const three = planetParades(start, end, observer, 3);
    const sets = planetEvents('uranus', start, end, observer).filter(e => e.kind === 'set');
    expect(two).toHaveLength(2);
    for (const [i, window] of two.entries()) {
        expect(window).toEqual({ ...three[i], endUtc: sets[i].time });
        const [tail] = planetParades(three[i].endUtc, window.endUtc, observer, 2);
        expect(tail.planets.map(p => p.planet)).toEqual(['jupiter', 'uranus']);
    }
});

it('uses the chosen twilight and only applies eye height to the planets', () => {
    const ground = planetParades(start, end, observer, 3);
    const raised = planetParades(start, end, observer, 3, -12, 100);
    const dusk = sunAltitudeEvents(start, end, observer, -12).filter(e => e.kind === 'falling');
    const sets = planetEvents('venus', start, end, observer, 100).filter(e => e.kind === 'set');
    expect(raised.map(w => w.startUtc)).toEqual(dusk.map(e => e.time));
    expect(raised.map(w => w.endUtc)).toEqual(sets.map(e => e.time));
    for (const [i, window] of raised.entries()) {
        expect(+window.startUtc).toBeGreaterThan(+ground[i].startUtc);
        expect(+window.endUtc).toBeGreaterThan(+ground[i].endUtc);
    }
    expect(planetParades(start, end, observer, 1, -90)).toEqual([]);
});

it('applies simultaneous dusk and set together without a zero-length parade', () => {
    const dayEnd = new Date('2026-03-21');
    const set = planetEvents('venus', start, dayEnd, observer).find(e => e.kind === 'set')!.time;
    // Choose a twilight level crossed in the middle of the reported set millisecond.
    const angle = sunSampler(observer, 0)(utDays(set) + 0.5 / 86400000).altDeg;
    expect(sunAltitudeEvents(start, dayEnd, observer, angle)[0].time).toEqual(set);
    expect(planetParades(start, dayEnd, observer, 3, angle)).toEqual([]);
    const [two] = planetParades(start, dayEnd, observer, 2, angle);
    expect(two.startUtc).toEqual(set);
    expect(two.planets.map(p => p.planet)).toEqual(['jupiter', 'uranus']);
});

it('can split at either crossing and clip to a single millisecond', () => {
    const windows = planetParades(start, end, observer, 3);
    const { startUtc, endUtc } = windows[0];
    for (const split of [startUtc, endUtc]) {
        expect([...planetParades(start, split, observer, 3), ...planetParades(split, end, observer, 3)]).toEqual(windows);
    }
    const last = new Date(+endUtc - 1);
    expect(planetParades(last, endUtc, observer, 3)).toMatchObject([
        { startUtc: last, endUtc, representativeTime: last },
    ]);
    expect(planetParades(endUtc, new Date(+endUtc + 1), observer, 3)).toEqual([]);
});

it('handles polar day and a continuous polar night across several solver blocks', () => {
    const pole = { latitudeDeg: 90, longitudeDeg: 0 };
    expect(planetParades(new Date('2026-06-20'), new Date('2026-06-28'), pole, 1, 0)).toEqual([]);
    const a = new Date('2026-12-01'), b = new Date('2026-12-25');
    const winter = planetParades(a, b, pole, 4, -18);
    expect(winter).toMatchObject([{ startUtc: a, endUtc: b, representativeTime: new Date('2026-12-13') }]);
    expect(winter[0].planets.map(p => p.planet)).toEqual(['mars', 'jupiter', 'saturn', 'uranus']);
});

it('keeps polar dawn when a sample on the rising slope is inside the graze tolerance', () => {
    const pole = { latitudeDeg: 90, longitudeDeg: -124.24 };
    const a = new Date('2026-03-05'), b = new Date('2026-03-12');
    const [dawn] = sunAltitudeEvents(a, b, { ...pole, longitudeDeg: 0 }, -6);
    const events = sunAltitudeEvents(a, b, pole, -6);
    expect(events.map(e => e.kind)).toEqual(['rising']);
    expect(Math.abs(+events[0].time - +dawn.time)).toBeLessThan(1000);
    const windows = planetParades(a, b, pole, 2);
    expect(windows).toMatchObject([{ startUtc: a, endUtc: events[0].time }]);
    expect(windows[0].planets.map(p => p.planet)).toEqual(['jupiter', 'uranus']);
});

it('reconciles a polar dawn that rounds to a block boundary', () => {
    const pole = { latitudeDeg: 90, longitudeDeg: -90 };
    const a = new Date('2025-12-25'), dawn = new Date('2026-01-01'), b = new Date('2026-01-08');
    const angle = sunSampler(pole, 0)(utDays(dawn)).altDeg;
    const windows = planetParades(a, b, pole, 1, angle);
    expect(windows).toHaveLength(1);
    expect(windows[0].startUtc).toEqual(a);
    expect(Math.abs(+windows[0].endUtc - +dawn)).toBeLessThanOrEqual(1);
});

it('does not take a grazing extremum at midweek as the state of the whole week', () => {
    const sunGraze = { latitudeDeg: 48, longitudeDeg: 179.5462 };
    const mercuryGraze = { latitudeDeg: -73.512971, longitudeDeg: 1.5933 };
    expect(planetParades(new Date('2025-12-18T01:00Z'), new Date('2025-12-18T02:00Z'), sunGraze, 2, -65.43905)).toEqual([]);
    expect(planetParades(new Date('2026-07-09T00:00Z'), new Date('2026-07-09T11:00Z'), mercuryGraze, 3)).toEqual([]);
});

it('respects 23- and 25-hour local days and keeps sub-minute gaps and windows', () => {
    const springStart = new Date('2025-03-09T08:00Z'), springEnd = new Date('2025-03-10T07:00Z');
    const spring = planetParades(springStart, springEnd, observer, 3);
    expect(spring[0].startUtc).toEqual(springStart);
    expect(spring.at(-1)!.endUtc).toEqual(springEnd);
    const fallStart = new Date('2025-11-02T07:00Z'), fallEnd = new Date('2025-11-03T08:00Z');
    const fall = planetParades(fallStart, fallEnd, observer, 4);
    expect(fall).toHaveLength(4);
    expect(fall[0].startUtc).toEqual(fallStart);
    expect(fall[3].endUtc).toEqual(fallEnd);
    const set = planetEvents('mercury', fallStart, fallEnd, observer).find(e => e.kind === 'set')!.time;
    const rise = planetEvents('uranus', fallStart, fallEnd, observer).find(e => e.kind === 'rise')!.time;
    expect(fall[1].endUtc).toEqual(set);
    expect(fall[2].startUtc).toEqual(rise);
    expect(+rise - +set).toBeGreaterThan(0);
    expect(+rise - +set).toBeLessThan(30000);
    expect(+fall[2].endUtc - +rise).toBeGreaterThan(0);
    expect(+fall[2].endUtc - +rise).toBeLessThan(20000);

    // Clip the two four-planet stretches to a tie, then give the second one an extra ms.
    const a = new Date(+set - 10000), b = new Date(+rise + 10000);
    expect(planetParades(a, b, observer, 3)).toMatchObject([
        { startUtc: a, endUtc: b, representativeTime: new Date(+set - 5000) },
    ]);
    expect(planetParades(a, new Date(+b + 1), observer, 3)[0].representativeTime).toEqual(new Date(+rise + 5000));
});

it('handles both supported edges and rounds an odd pre-epoch duration down', () => {
    const equator = { latitudeDeg: 0, longitudeDeg: 0 };
    const min = new Date(DEFAULT_SUPPORTED_START), max = new Date(DEFAULT_SUPPORTED_END);
    expect(planetParades(min, new Date(+min + 86400000), equator, 2)[0].startUtc).toEqual(min);
    expect(planetParades(new Date(+max - 86400000), max, equator, 2).at(-1)!.endUtc).toEqual(max);
    expect(planetParades(new Date(-1234.9), new Date(-1.9), equator, 2)).toMatchObject([
        { startUtc: new Date(-1234), endUtc: new Date(-1), representativeTime: new Date(-618) },
    ]);
});

it('validates inputs before returning an empty result', () => {
    expect(planetParades(start, start, observer, 1, 0)).toEqual([]);
    expect(planetParades(end, start, observer, 7, -90)).toEqual([]);
    for (const n of [0, 2.5, 8, NaN, Infinity])
        expect(() => planetParades(start, start, observer, n)).toThrow(RangeError);
    for (const angle of [NaN, -Infinity, -91, 0.1])
        expect(() => planetParades(start, start, observer, 2, angle)).toThrow(RangeError);
    for (const eye of [NaN, -1, 601])
        expect(() => planetParades(start, start, observer, 2, -6, eye)).toThrow(RangeError);
    expect(() => planetParades(start, start, { ...observer, latitudeDeg: 91 }, 2)).toThrow(RangeError);
    expect(() => planetParades(new Date(NaN), end, observer, 2)).toThrow(RangeError);
    expect(() => planetParades(new Date(DEFAULT_SUPPORTED_END), end, observer, 2)).toThrow(AlmanacOutOfRangeError);
    expect(() => planetParades(start, new Date(DEFAULT_SUPPORTED_START - 1), observer, 2)).toThrow(AlmanacOutOfRangeError);
});

it('searches all seven planets over a year within ten seconds', () => {
    const t = performance.now();
    const windows = planetParades(new Date('2026-01-01'), new Date('2027-01-01'), observer, 4);
    expect(performance.now() - t).toBeLessThan(10000);
    expect(windows.length).toBeGreaterThan(0);
    for (const [i, w] of windows.entries()) {
        expect(w.planets.length).toBeGreaterThanOrEqual(4);
        expect(+w.startUtc).toBeLessThanOrEqual(+w.representativeTime);
        expect(+w.representativeTime).toBeLessThan(+w.endUtc);
        if (i) expect(+windows[i - 1].endUtc).toBeLessThan(+w.startUtc);
    }
}, 15000);
