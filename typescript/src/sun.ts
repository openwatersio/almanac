// L1 solar position: geocentric Sun from the truncated VSOP87 Earth series,
// with light-travel and aberration correction.
//
// Translated from the cosinekitty/astronomy upstream, pinned sha
// 865d3da7d8112bbc7911238052c6af4aaf877181, source/js/astronomy.ts. The
// `vsop.Earth` table below is copied verbatim from that file (lines 555-628);
// operation order is preserved so a Swift port agrees bit-for-bit.
//
// INTERNAL: not part of the curated public API (see index.ts).

import { C_AUDAY, PI2, PrecessDirection, Vec3, gyration } from './nutation.js';
import { vsopEarthLongitude } from './earthLongitude.js';

export type VsopFormula = number[][][];
type VsopModel = [VsopFormula, VsopFormula, VsopFormula];

/**
 * UPSTREAM: `vsop.Earth`, astronomy.ts lines 555-628 (longitude, latitude,
 * radius). The reference the unrolled `earthLon`/`earthLat`/`earthRad`
 * below are checked against; exported for that test only.
 */
export const vsopEarth: VsopModel = [
  [
    [
      [1.75347045673, 0.00000000000, 0.00000000000],
      [0.03341656453, 4.66925680415, 6283.07584999140],
      [0.00034894275, 4.62610242189, 12566.15169998280],
      [0.00003417572, 2.82886579754, 3.52311834900],
      [0.00003497056, 2.74411783405, 5753.38488489680],
      [0.00003135899, 3.62767041756, 77713.77146812050],
      [0.00002676218, 4.41808345438, 7860.41939243920],
      [0.00002342691, 6.13516214446, 3930.20969621960],
      [0.00001273165, 2.03709657878, 529.69096509460],
      [0.00001324294, 0.74246341673, 11506.76976979360],
      [0.00000901854, 2.04505446477, 26.29831979980],
      [0.00001199167, 1.10962946234, 1577.34354244780],
      [0.00000857223, 3.50849152283, 398.14900340820],
      [0.00000779786, 1.17882681962, 5223.69391980220],
      [0.00000990250, 5.23268072088, 5884.92684658320],
      [0.00000753141, 2.53339052847, 5507.55323866740],
      [0.00000505267, 4.58292599973, 18849.22754997420],
      [0.00000492392, 4.20505711826, 775.52261132400],
      [0.00000356672, 2.91954114478, 0.06731030280],
      [0.00000284125, 1.89869240932, 796.29800681640],
      [0.00000242879, 0.34481445893, 5486.77784317500],
      [0.00000317087, 5.84901948512, 11790.62908865880],
      [0.00000271112, 0.31486255375, 10977.07880469900],
      [0.00000206217, 4.80646631478, 2544.31441988340],
      [0.00000205478, 1.86953770281, 5573.14280143310],
      [0.00000202318, 2.45767790232, 6069.77675455340],
      [0.00000126225, 1.08295459501, 20.77539549240],
      [0.00000155516, 0.83306084617, 213.29909543800]
    ],
    [
      [6283.07584999140, 0.00000000000, 0.00000000000],
      [0.00206058863, 2.67823455808, 6283.07584999140],
      [0.00004303419, 2.63512233481, 12566.15169998280]
    ],
    [
      [0.00008721859, 1.07253635559, 6283.07584999140]
    ]
  ],
  [
    [
    ],
    [
      [0.00227777722, 3.41376620530, 6283.07584999140],
      [0.00003805678, 3.37063423795, 12566.15169998280]
    ]
  ],
  [
    [
      [1.00013988784, 0.00000000000, 0.00000000000],
      [0.01670699632, 3.09846350258, 6283.07584999140],
      [0.00013956024, 3.05524609456, 12566.15169998280],
      [0.00003083720, 5.19846674381, 77713.77146812050],
      [0.00001628463, 1.17387558054, 5753.38488489680],
      [0.00001575572, 2.84685214877, 7860.41939243920],
      [0.00000924799, 5.45292236722, 11506.76976979360],
      [0.00000542439, 4.56409151453, 3930.20969621960],
      [0.00000472110, 3.66100022149, 5884.92684658320],
      [0.00000085831, 1.27079125277, 161000.68573767410],
      [0.00000057056, 2.01374292245, 83996.84731811189],
      [0.00000055736, 5.24159799170, 71430.69561812909],
      [0.00000174844, 3.01193636733, 18849.22754997420],
      [0.00000243181, 4.27349530790, 11790.62908865880]
    ],
    [
      [0.00103018607, 1.10748968172, 6283.07584999140],
      [0.00001721238, 1.06442300386, 12566.15169998280]
    ],
    [
      [0.00004359385, 5.78455133808, 6283.07584999140]
    ]
  ]
];

/** UPSTREAM: astronomy.ts lines 3229-3232. */
const DAYS_PER_MILLENNIUM = 365250;

/**
 * UPSTREAM: `VsopFormula`, astronomy.ts lines 3191-3205, written out term by
 * term for `vsop.Earth` because the event searches evaluate it tens of
 * thousands of times. Term order, per-series scaling, clamping and
 * accumulation match upstream's loop, so the result is bit-for-bit the same;
 * `test/positions.test.ts` checks that against the table above.
 */
function earthLon(t: number): number {
    let tpower = 1;
    let coord = 0;
    let sum: number;
    let incr: number;
    sum = 0;
    sum += 1.75347045673;   // cos(0) is 1 exactly
    sum += 0.03341656453 * Math.cos(4.66925680415 + (t * 6283.07584999140));
    sum += 0.00034894275 * Math.cos(4.62610242189 + (t * 12566.15169998280));
    sum += 0.00003417572 * Math.cos(2.82886579754 + (t * 3.52311834900));
    sum += 0.00003497056 * Math.cos(2.74411783405 + (t * 5753.38488489680));
    sum += 0.00003135899 * Math.cos(3.62767041756 + (t * 77713.77146812050));
    sum += 0.00002676218 * Math.cos(4.41808345438 + (t * 7860.41939243920));
    sum += 0.00002342691 * Math.cos(6.13516214446 + (t * 3930.20969621960));
    sum += 0.00001273165 * Math.cos(2.03709657878 + (t * 529.69096509460));
    sum += 0.00001324294 * Math.cos(0.74246341673 + (t * 11506.76976979360));
    sum += 0.00000901854 * Math.cos(2.04505446477 + (t * 26.29831979980));
    sum += 0.00001199167 * Math.cos(1.10962946234 + (t * 1577.34354244780));
    sum += 0.00000857223 * Math.cos(3.50849152283 + (t * 398.14900340820));
    sum += 0.00000779786 * Math.cos(1.17882681962 + (t * 5223.69391980220));
    sum += 0.00000990250 * Math.cos(5.23268072088 + (t * 5884.92684658320));
    sum += 0.00000753141 * Math.cos(2.53339052847 + (t * 5507.55323866740));
    sum += 0.00000505267 * Math.cos(4.58292599973 + (t * 18849.22754997420));
    sum += 0.00000492392 * Math.cos(4.20505711826 + (t * 775.52261132400));
    sum += 0.00000356672 * Math.cos(2.91954114478 + (t * 0.06731030280));
    sum += 0.00000284125 * Math.cos(1.89869240932 + (t * 796.29800681640));
    sum += 0.00000242879 * Math.cos(0.34481445893 + (t * 5486.77784317500));
    sum += 0.00000317087 * Math.cos(5.84901948512 + (t * 11790.62908865880));
    sum += 0.00000271112 * Math.cos(0.31486255375 + (t * 10977.07880469900));
    sum += 0.00000206217 * Math.cos(4.80646631478 + (t * 2544.31441988340));
    sum += 0.00000205478 * Math.cos(1.86953770281 + (t * 5573.14280143310));
    sum += 0.00000202318 * Math.cos(2.45767790232 + (t * 6069.77675455340));
    sum += 0.00000126225 * Math.cos(1.08295459501 + (t * 20.77539549240));
    sum += 0.00000155516 * Math.cos(0.83306084617 + (t * 213.29909543800));
    incr = tpower * sum;
    incr %= PI2;
    coord += incr;
    tpower *= t;
    sum = 0;
    sum += 6283.07584999140;   // cos(0) is 1 exactly
    sum += 0.00206058863 * Math.cos(2.67823455808 + (t * 6283.07584999140));
    sum += 0.00004303419 * Math.cos(2.63512233481 + (t * 12566.15169998280));
    incr = tpower * sum;
    incr %= PI2;
    coord += incr;
    tpower *= t;
    sum = 0;
    sum += 0.00008721859 * Math.cos(1.07253635559 + (t * 6283.07584999140));
    incr = tpower * sum;
    incr %= PI2;
    coord += incr;
    tpower *= t;
    return coord;
}

function earthLat(t: number): number {
    let tpower = 1;
    let coord = 0;
    let sum: number;
    let incr: number;
    sum = 0;
    incr = tpower * sum;
    coord += incr;
    tpower *= t;
    sum = 0;
    sum += 0.00227777722 * Math.cos(3.41376620530 + (t * 6283.07584999140));
    sum += 0.00003805678 * Math.cos(3.37063423795 + (t * 12566.15169998280));
    incr = tpower * sum;
    coord += incr;
    tpower *= t;
    return coord;
}

function earthRad(t: number): number {
    let tpower = 1;
    let coord = 0;
    let sum: number;
    let incr: number;
    sum = 0;
    sum += 1.00013988784;   // cos(0) is 1 exactly
    sum += 0.01670699632 * Math.cos(3.09846350258 + (t * 6283.07584999140));
    sum += 0.00013956024 * Math.cos(3.05524609456 + (t * 12566.15169998280));
    sum += 0.00003083720 * Math.cos(5.19846674381 + (t * 77713.77146812050));
    sum += 0.00001628463 * Math.cos(1.17387558054 + (t * 5753.38488489680));
    sum += 0.00001575572 * Math.cos(2.84685214877 + (t * 7860.41939243920));
    sum += 0.00000924799 * Math.cos(5.45292236722 + (t * 11506.76976979360));
    sum += 0.00000542439 * Math.cos(4.56409151453 + (t * 3930.20969621960));
    sum += 0.00000472110 * Math.cos(3.66100022149 + (t * 5884.92684658320));
    sum += 0.00000085831 * Math.cos(1.27079125277 + (t * 161000.68573767410));
    sum += 0.00000057056 * Math.cos(2.01374292245 + (t * 83996.84731811189));
    sum += 0.00000055736 * Math.cos(5.24159799170 + (t * 71430.69561812909));
    sum += 0.00000174844 * Math.cos(3.01193636733 + (t * 18849.22754997420));
    sum += 0.00000243181 * Math.cos(4.27349530790 + (t * 11790.62908865880));
    incr = tpower * sum;
    coord += incr;
    tpower *= t;
    sum = 0;
    sum += 0.00103018607 * Math.cos(1.10748968172 + (t * 6283.07584999140));
    sum += 0.00001721238 * Math.cos(1.06442300386 + (t * 12566.15169998280));
    incr = tpower * sum;
    coord += incr;
    tpower *= t;
    sum = 0;
    sum += 0.00004359385 * Math.cos(5.78455133808 + (t * 6283.07584999140));
    incr = tpower * sum;
    coord += incr;
    tpower *= t;
    return coord;
}

/** UPSTREAM: `VsopRotate`, astronomy.ts lines 3234-3241 — VSOP ecliptic to J2000 equatorial. */
export function vsopRotate(eclip: Vec3): Vec3 {
    return {
        x: eclip.x + 0.000000440360*eclip.y - 0.000000190919*eclip.z,
        y: -0.000000479966*eclip.x + 0.917482137087*eclip.y - 0.397776982902*eclip.z,
        z: 0.397776982902*eclip.y + 0.917482137087*eclip.z
    };
}

/** UPSTREAM: `VsopSphereToRect`, astronomy.ts lines 3243-3253. */
export function vsopSphereToRect(lon: number, lat: number, radius: number): Vec3 {
    // Convert spherical coordinates to ecliptic cartesian coordinates.
    const r_coslat = radius * Math.cos(lat);
    const coslon = Math.cos(lon);
    const sinlon = Math.sin(lon);
    return {
        x: r_coslat * coslon,
        y: r_coslat * sinlon,
        z: radius * Math.sin(lat)
    };
}

/**
 * UPSTREAM: `CalcVsop`, astronomy.ts lines 3255-3262, specialised to
 * `vsop.Earth` — i.e. `HelioVector(Body.Earth, time)`. J2000 mean equator (EQJ).
 */
export function earthHelioVector(tt: number): Vec3 {
    const t = tt / DAYS_PER_MILLENNIUM;   // millennia since 2000
    const lon = earthLon(t);
    const lat = earthLat(t);
    const rad = earthRad(t);
    const eclip = vsopSphereToRect(lon, lat, rad);
    return vsopRotate(eclip);
}

/** UPSTREAM: `VsopFormula`, astronomy.ts lines 3191-3205, over any series table. */
export function vsopFormula(formula: VsopFormula, t: number, clampAngle: boolean): number {
    let tpower = 1, coord = 0;
    for (const series of formula) {
        let sum = 0;
        for (const [ampl, phas, freq] of series)
            sum += ampl * Math.cos(phas + (t * freq));
        let incr = tpower * sum;
        if (clampAngle) incr %= PI2;
        coord += incr;
        tpower *= t;
    }
    return coord;
}

/**
 * `earthHelioVector` with the longitude from the longer VSOP87B prefix in
 * `earthLongitude.ts`. The season search roots the Sun's longitude, where the
 * shortened series' 2.4 arcseconds are a minute of the Sun's motion.
 */
export function earthHelioVectorForSeasons(tt: number): Vec3 {
    const t = tt / DAYS_PER_MILLENNIUM;
    return vsopRotate(vsopSphereToRect(vsopFormula(vsopEarthLongitude, t, true), earthLat(t), earthRad(t)));
}

/**
 * UPSTREAM: `VsopDeriv`, astronomy.ts lines 3207-3227 — the time derivative
 * of a VSOP series, per millennium. It loops over the table rather than
 * unrolling like `earthLon`: only the star path needs it, once per call.
 */
function vsopDeriv(formula: VsopFormula, t: number): number {
    let tpower = 1;   // t^s
    let dpower = 0;   // t^(s-1)
    let deriv = 0;
    let s = 0;
    for (const series of formula) {
        let sin_sum = 0;
        let cos_sum = 0;
        for (const [ampl, phas, freq] of series) {
            const angle = phas + (t * freq);
            sin_sum += ampl * freq * Math.sin(angle);
            if (s > 0)
                cos_sum += ampl * Math.cos(angle);
        }
        deriv += (s * dpower * cos_sum) - (tpower * sin_sum);
        dpower = tpower;
        tpower *= t;
        ++s;
    }
    return deriv;
}

/** Heliocentric position in AU and velocity in AU per day, J2000 mean equator (EQJ). */
export interface HelioState { pos: Vec3; vel: Vec3; }

let cacheEarthState: HelioState | undefined;
let cacheEarthStateTt = NaN;

/**
 * UPSTREAM: `CalcVsopPosVel`, astronomy.ts lines 3264-3314, specialised to
 * `vsop.Earth` — i.e. `HelioState(Body.Earth, time)`. Not upstream: a
 * one-entry cache on the exact instant, because a star catalog drawn for one
 * moment asks for the same Earth state once per star.
 */
export function earthHelioState(tt: number): HelioState {
    if (!cacheEarthState || cacheEarthStateTt !== tt) {
        cacheEarthState = computeEarthHelioState(tt);
        cacheEarthStateTt = tt;
    }
    return cacheEarthState;
}

function computeEarthHelioState(tt: number): HelioState {
    const t = tt / DAYS_PER_MILLENNIUM;

    const lon = earthLon(t);
    const lat = earthLat(t);
    const rad = earthRad(t);

    const dlon_dt = vsopDeriv(vsopEarth[0], t);
    const dlat_dt = vsopDeriv(vsopEarth[1], t);
    const drad_dt = vsopDeriv(vsopEarth[2], t);

    const coslon = Math.cos(lon);
    const sinlon = Math.sin(lon);
    const coslat = Math.cos(lat);
    const sinlat = Math.sin(lat);

    const vx = (
        + (drad_dt * coslat * coslon)
        - (rad * sinlat * coslon * dlat_dt)
        - (rad * coslat * sinlon * dlon_dt)
    );

    const vy = (
        + (drad_dt * coslat * sinlon)
        - (rad * sinlat * sinlon * dlat_dt)
        + (rad * coslat * coslon * dlon_dt)
    );

    const vz = (
        + (drad_dt * sinlat)
        + (rad * coslat * dlat_dt)
    );

    // AU per millennium to AU per day.
    const eclipVel: Vec3 = {
        x: vx / DAYS_PER_MILLENNIUM,
        y: vy / DAYS_PER_MILLENNIUM,
        z: vz / DAYS_PER_MILLENNIUM
    };

    return { pos: vsopRotate(vsopSphereToRect(lon, lat, rad)), vel: vsopRotate(eclipVel) };
}

/**
 * UPSTREAM: `CorrectLightTravel` (astronomy.ts 4170-4191) driving
 * `BodyPosition.Position` (4193-4241) with observerBody = Earth,
 * targetBody = Sun, aberration = true — i.e. what
 * `GeoVector(Body.Sun, time, true)` computes via `BackdatePosition`.
 *
 * `HelioVector(Body.Sun, t)` is the zero vector, so the target position is
 * always the origin and the whole correction is the backdated Earth: the
 * light-time retardation and the ~20.5" annual aberration fall out of the same
 * iteration, exactly as upstream intends.
 *
 * @returns geocentric position in AU, J2000 mean equator (EQJ).
 */
export function sunGeoVectorEqj(tt: number): Vec3 {
    return sunGeoVectorOn(tt, earthHelioVector);
}

/** {@link sunGeoVectorEqj} on a given Earth model: the season search passes its longer series. */
export function sunGeoVectorOn(tt: number, earthVector: (tt: number) => Vec3): Vec3 {
    let ltime = tt;
    let dt = 0;
    for (let iter = 0; iter < 10; ++iter) {
        // BodyPosition.Position: (0,0,0) - HelioVector(Earth, ltime).
        const earth = earthVector(ltime);
        const pos: Vec3 = { x: -earth.x, y: -earth.y, z: -earth.z };
        const lt = Math.sqrt(pos.x*pos.x + pos.y*pos.y + pos.z*pos.z) / C_AUDAY;

        // This solver does not support more than one light-day of distance,
        // because that would cause convergence problems and inaccurate
        // values for stellar aberration angles.
        if (lt > 1.0)
            throw new Error('Object is too distant for light-travel solver.');

        // Upstream backdates via `AstroTime.AddDays`, which subtracts from UT and
        // recomputes TT; subtracting from TT directly is what that intends (upstream
        // documents the UT detour as "slightly wrong" at AddDays, line 1329).
        const ltime2 = tt - lt;
        dt = Math.abs(ltime2 - ltime);
        if (dt < 1.0e-9)        // 86.4 microseconds
            return pos;
        ltime = ltime2;
    }
    throw new Error(`Light-travel time solver did not converge: dt = ${dt}`);
}

/**
 * UPSTREAM: `GeoVector(Body.Sun, time, aberration=true)` composed with the
 * `gyration(..., From2000)` of `Equator(ofdate=true)` (astronomy.ts 2803-2822).
 *
 * @returns geocentric position in AU, true equator & equinox of date.
 */
export function sunGeoVector(tt: number): Vec3 {
    return gyration(sunGeoVectorEqj(tt), tt, PrecessDirection.From2000);
}
