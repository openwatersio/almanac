import { DEG2RAD, RAD2DEG } from './nutation.js';
import { julianDay } from './time.js';

/** Tidal angle in degrees and its rate in degrees per hour, where defined. */
export interface TidalArgument<Rate extends number | null = number | null> {
    value: number;
    speed: Rate;
}

export interface TidalAstronomy {
    '90': TidalArgument<number>;
    s: TidalArgument<number>;
    h: TidalArgument<number>;
    p: TidalArgument<number>;
    N: TidalArgument<number>;
    pp: TidalArgument<number>;
    omega: TidalArgument<number>;
    i: TidalArgument<number>;
    I: TidalArgument<null>;
    xi: TidalArgument<null>;
    nu: TidalArgument<null>;
    nup: TidalArgument<null>;
    nupp: TidalArgument<null>;
    'T+h-s': TidalArgument<number>;
    P: TidalArgument<null>;
}

// Slackwater's tidal polynomials at J2000. Obliquity follows Meeus 21.3.
const lunarLongitude = [218.3164591, 481267.88134236, -0.0013268, 1 / 538841 - 1 / 65194000];
const solarLongitude = [280.46645, 36000.76983, 0.0003032];
const lunarPerigee = [83.353243, 4069.0137111, -0.0103238, -1 / 80053, 1 / 18999000];
const lunarNode = [125.044555, -1934.1361849, 0.0020762, 1 / 467410, -1 / 60616000];
const solarPerigee = [280.46645 - 357.5291, 36000.76932 - 35999.0503, 0.0003032 + 0.0001559, 0.00000048];
const obliquity = [
    23 + 26 / 60 + 21.448 / 3600, -4680.93 / 3600, -1.55 / 3600, 1999.25 / 3600,
    -51.38 / 3600, -249.67 / 3600, -39.05 / 3600, 7.12 / 3600, 27.87 / 3600,
    5.79 / 3600, 2.45 / 3600,
].map((coefficient, index) => coefficient * Math.pow(0.01, index));
const centuriesPerHour = 1 / (24 * 365.25 * 100);

function wrap(angle: number): number {
    return ((angle % 360) + 360) % 360;
}

function meanArgument(coefficients: readonly number[], t: number): TidalArgument<number> {
    let value = coefficients[0];
    let speed = 0;
    for (let index = 1; index < coefficients.length; index++) {
        const coefficient = coefficients[index];
        value += coefficient * Math.pow(t, index);
        speed += coefficient * index * Math.pow(t, index - 1);
    }
    return { value: wrap(value), speed: speed * centuriesPerHour };
}

/** Mean astronomical arguments and Schureman geometry for tidal harmonics at a UTC instant. */
export function tidalAstronomy(time: Date): TidalAstronomy {
    const jd = julianDay(time);
    if (!Number.isFinite(jd)) throw new RangeError('invalid tidal astronomy instant');
    const t = (jd - 2451545) / 36525;

    const s = meanArgument(lunarLongitude, t);
    const h = meanArgument(solarLongitude, t);
    const p = meanArgument(lunarPerigee, t);
    const N = meanArgument(lunarNode, t);
    const pp = meanArgument(solarPerigee, t);
    const omega = meanArgument(obliquity, t);
    const i = { value: wrap(5.145), speed: 0 };

    const node = N.value * DEG2RAD;
    const tilt = omega.value * DEG2RAD;
    const lunarTilt = i.value * DEG2RAD;
    const cosI = Math.cos(lunarTilt) * Math.cos(tilt) - Math.sin(lunarTilt) * Math.sin(tilt) * Math.cos(node);
    const e1 = Math.atan(Math.cos(0.5 * (tilt - lunarTilt)) / Math.cos(0.5 * (tilt + lunarTilt)) * Math.tan(0.5 * node)) - 0.5 * node;
    const e2 = Math.atan(Math.sin(0.5 * (tilt - lunarTilt)) / Math.sin(0.5 * (tilt + lunarTilt)) * Math.tan(0.5 * node)) - 0.5 * node;
    const inclinationDeg = RAD2DEG * Math.acos(cosI);
    const nuDeg = (e1 - e2) * RAD2DEG;
    const xiDeg = wrap(-(e1 + e2) * RAD2DEG);
    const inclination = DEG2RAD * inclinationDeg;
    const nu = DEG2RAD * nuDeg;

    // Schureman 224 and 232 use the unwrapped angles.
    const sin2I = Math.sin(2 * inclination);
    const sinSquaredI = Math.sin(inclination) ** 2;
    const nup = Math.atan(sin2I * Math.sin(nu) / (sin2I * Math.cos(nu) + 0.3347));
    const tan2nupp = sinSquaredI * Math.sin(2 * nu) / (sinSquaredI * Math.cos(2 * nu) + 0.0727);

    return {
        '90': { value: 90, speed: 0 },
        s, h, p, N, pp, omega, i,
        I: { value: wrap(inclinationDeg), speed: null },
        xi: { value: xiDeg, speed: null },
        nu: { value: wrap(nuDeg), speed: null },
        nup: { value: wrap(RAD2DEG * nup), speed: null },
        nupp: { value: wrap(RAD2DEG * 0.5 * Math.atan(tan2nupp)), speed: null },
        'T+h-s': { value: (jd - Math.floor(jd)) * 360 + h.value - s.value, speed: 15 + h.speed - s.speed },
        P: { value: p.value - xiDeg, speed: null },
    };
}
