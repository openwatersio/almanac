import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { earthApsides, planetHeliocentricPosition, AlmanacOutOfRangeError } from '../src/index.js';
import { SUPPORTED_MIN, SUPPORTED_MAX } from '../src/types.js';
import { KM_PER_AU } from '../src/nutation.js';
import { ttDaysFromUt, utDays } from '../src/time.js';
import { vsopEarthRadius } from '../src/earthRadius.js';
const fixture = (path: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${path}`, import.meta.url), 'utf8'));
const rows: {utc: string; kind: string; distanceKm: number}[] = fixture('raw/earth-apsides/reference.json').rows;
const horizons: {tt: string; kind: string; distanceKm: number}[] = fixture('apsides/horizons-earth-apsides.json');
const usno: {utc: string; kind: string}[] = fixture('apsides/usno-earth-apsides.json');
const start = new Date(SUPPORTED_MIN), end = new Date(SUPPORTED_MAX);
const ttMs = (time: Date) => Date.UTC(2000, 0, 1, 12) + ttDaysFromUt(utDays(time)) * 86400000;

it('carries every radius term of the pinned VSOP87B Earth series, in order', () => {
  const series: number[][][] = [];
  let radius = false;
  for (const line of readFileSync(new URL('../../fixtures/raw/vsop87/VSOP87B.ear', import.meta.url), 'utf8').split('\n')) {
    const header = line.match(/VARIABLE (\d) \(LBR\)\s+\*T\*\*(\d)\s+(\d+) TERMS/);
    if (header) { radius = header[1] === '3'; if (radius) series.push([]); continue; }
    if (!radius || !line.trim()) continue;
    series.at(-1)!.push(line.trim().split(/\s+/).slice(-3).map(Number));
  }
  expect(series.map(s => s.length)).toEqual([523, 290, 134, 20, 9, 2]);
  expect(vsopEarthRadius).toEqual(series);
});

it('matches all 302 Horizons range-rate zeros within 60 seconds of TT and 5 km', () => {
  const all = earthApsides(start, end);
  expect(all.length).toBe(302);
  expect(all.length).toBe(horizons.length);
  all.forEach((a, i) => {
    expect(a.kind).toBe(horizons[i].kind);
    expect(Math.abs(ttMs(a.time) - Date.parse(horizons[i].tt))).toBeLessThan(60000);
    expect(Math.abs(a.distanceKm - horizons[i].distanceKm)).toBeLessThan(5);
  });
});

it('matches all 302 USNO perihelia and aphelia within 90 seconds through 2049 and 150 after', () => {
  const all = earthApsides(start, end);
  expect(all.length).toBe(usno.length);
  all.forEach((a, i) => {
    expect(a.kind).toBe(usno[i].kind);
    const limit = usno[i].utc < '2050' ? 90000 : 150000;
    expect(Math.abs(a.time.getTime() - Date.parse(usno[i].utc))).toBeLessThan(limit);
  });
});

it('matches all 302 pinned Astronomy Engine Earth apsides within 2 seconds and 1 meter', () => {
  const all = earthApsides(start, end);
  expect(all.length).toBe(302);
  expect(all.length).toBe(rows.length);
  all.forEach((a, i) => {
    expect(a.kind).toBe(rows[i].kind);
    expect(Math.abs(a.time.getTime() - Date.parse(rows[i].utc))).toBeLessThan(2000);
    expect(Math.abs(a.distanceKm - rows[i].distanceKm)).toBeLessThan(0.001);
    if (i) { expect(a.time.getTime()).toBeGreaterThan(all[i-1].time.getTime()); expect(a.kind).not.toBe(all[i-1].kind); }
  });
});

it('reports an extremum of the Sun–Earth distance within 2,500 km of the position functions', () => {
  // planetHeliocentricPosition keeps upstream's shortened radius series, which the Horizons rows put about 2,070 km from the complete series at an apsis.
  const distance = (time: Date) => { const p = planetHeliocentricPosition('earth', time); return Math.hypot(p.xAu, p.yAu, p.zAu)*KM_PER_AU; };
  for (const a of earthApsides(start, end)) {
    const here = distance(a.time);
    expect(Math.abs(a.distanceKm-here)).toBeLessThan(2500);
    for (const offset of [-86400000, 86400000]) expect((distance(new Date(+a.time+offset))-here)*(a.kind === 'perihelion' ? 1 : -1)).toBeGreaterThan(0);
  }
});

it('every reported millisecond partitions adjacent windows exactly, including before 1970', () => {
  const all = earthApsides(start, end);
  for (const a of all) {
    const lo = new Date(+a.time-1), hi = new Date(+a.time+1);
    expect(earthApsides(lo,a.time)).toEqual([]);
    expect(earthApsides(a.time,hi)).toEqual([a]);
    expect(earthApsides(lo,hi)).toEqual([a]);
  }
  const split = new Date('2026-04-01Z');
  expect([...earthApsides(start,split),...earthApsides(split,end)]).toEqual(all);
});

it('validates bounds before handling empty/reversed windows', () => {
  expect(earthApsides(start,start)).toEqual([]);
  expect(earthApsides(new Date('2026-01-01Z'),start)).toEqual([]);
  expect(() => earthApsides(new Date(SUPPORTED_MIN-1),end)).toThrow(AlmanacOutOfRangeError);
  expect(() => earthApsides(start,new Date(SUPPORTED_MAX+1))).toThrow(AlmanacOutOfRangeError);
  expect(() => earthApsides(end,start)).toThrow(AlmanacOutOfRangeError);
  expect(() => earthApsides(new Date(NaN),end)).toThrow();
});
