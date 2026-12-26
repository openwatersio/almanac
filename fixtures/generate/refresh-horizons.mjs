#!/usr/bin/env node
// Fetches the raw JPL Horizons responses the derive pipeline works from.
// Run one refresh at a time, inspect the output, then commit the raw .txt
// files. derive.mjs uses the same event-grid checks offline.
import assert from "node:assert/strict";
import { mkdir, rmdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEventGrid } from "./event-grid.mjs";
import { SEASON_YEARS, seasonsName } from "./refresh-usno.mjs";

const RAW_DIR = new URL("../raw/horizons/", import.meta.url);
const BASE = "https://ssd.jpl.nasa.gov/api/horizons.api";

const VIC = { lat: 48.4284, lon: -123.3656 }; // Victoria BC
const N60 = { lat: 60, lon: -123.052 };
const TROPIC = { lat: 20, lon: -123.052 };
const POLAR = { lat: 70.5, lon: -123.052 };
const S88 = { lat: -88.5, lon: -123.052 };
const GREENWICH = { lat: 0, lon: 0 };

const common = {
  format: "text",
  MAKE_EPHEM: "'YES'",
  EPHEM_TYPE: "'OBSERVER'",
  ANG_FORMAT: "'DEG'",
  TIME_DIGITS: "'SECONDS'",
};

// `timeType` selects the Horizons time scale for both the requested interval
// and the output date column. The coarse 1950-2100 position runs ask for TT:
// Horizons applies real historical delta-T but holds it fixed at its present
// value for future dates, so UT-labeled rows disagree with any real delta-T
// model by up to ~136 s at 2100 (~75" of lunar motion). TT takes the timescale
// out of the comparison. Everything else stays on UT, which is what an
// observer-facing fixture wants.
function geocentric(command, quantities, start, stop, step, timeType) {
  return {
    ...common,
    COMMAND: `'${command}'`,
    CENTER: "'500@399'",
    QUANTITIES: `'${quantities}'`,
    START_TIME: `'${start}'`,
    STOP_TIME: `'${stop}'`,
    STEP_SIZE: `'${step}'`,
    ...(timeType ? { TIME_TYPE: `'${timeType}'` } : {}),
  };
}

function site(command, quantities, start, stop, step, site, apparent) {
  return {
    ...common,
    COMMAND: `'${command}'`,
    CENTER: "'coord@399'",
    COORD_TYPE: "'GEODETIC'",
    SITE_COORD: `'${site.lon},${site.lat},${(site.elevationM ?? 0)/1000}'`,
    QUANTITIES: `'${quantities}'`,
    START_TIME: `'${start}'`,
    STOP_TIME: `'${stop}'`,
    STEP_SIZE: `'${step}'`,
    APPARENT: `'${apparent}'`,
  };
}

const planets = { mercury: 199, venus: 299, earth: 399, mars: 499, jupiter: 599, saturn: 699, uranus: 799, neptune: 899 };

function vectors(command) {
  return {
    format: "text", MAKE_EPHEM: "'YES'", COMMAND: `'${command}'`,
    EPHEM_TYPE: "'VECTORS'", CENTER: "'500@10'", REF_PLANE: "'FRAME'", REF_SYSTEM: "'ICRF'",
    VEC_CORR: "'NONE'", VEC_TABLE: "'1'", OUT_UNITS: "'AU-D'", TIME_TYPE: "'TT'",
    CSV_FORMAT: "'YES'", TIME_DIGITS: "'SECONDS'",
    START_TIME: "'1950-01-01'", STOP_TIME: "'2100-12-31'", STEP_SIZE: "'30d'",
  };
}

function boundaries(params) {
  const { START_TIME, STOP_TIME, STEP_SIZE, ...rest } = params;
  return { ...rest, TLIST: "'2433282.5 2488434.499988426'" };
}

/** The UT days each lunar range-rate request starts and stops on. */
export const MOON_RANGE_RATE_WINDOWS = {
  "moon-range-rate-1950": ["1950-01-01", "1950-07-01"],
  "moon-range-rate-2026": ["2026-01-01", "2027-01-01"],
  "moon-range-rate-2049": ["2049-07-01", "2050-01-01"],
};

const specs = [
  { name: "sun-coarse", params: geocentric("10", "2,20", "1950-01-01", "2100-12-31", "30d", "TT") },
  { name: "moon-coarse", params: geocentric("301", "2,10,20", "1950-01-01", "2100-12-31", "30d", "TT") },
  { name: "sun-dense", params: geocentric("10", "2,20", "2026-01-01", "2026-02-01", "1h") },
  { name: "moon-dense", params: geocentric("301", "2,10,20", "2026-01-01", "2026-02-01", "1h") },
  { name: "sun-altaz-victoria", params: site("10", "4,20", "2026-03-01", "2026-03-08", "1h", VIC, "REFRACTED") },
  { name: "moon-altaz-victoria", params: site("301", "4,20", "2026-03-01", "2026-03-08", "1h", VIC, "REFRACTED") },
  { name: "sun-airless-twilight-vic-mar", params: site("10", "4", "2026-03-20", "2026-03-22", "1m", VIC, "AIRLESS") },
  { name: "sun-airless-twilight-vic-dec", params: site("10", "4", "2026-12-20", "2026-12-22", "1m", VIC, "AIRLESS") },
  { name: "sun-airless-twilight-n60-mar", params: site("10", "4", "2026-03-20", "2026-03-22", "1m", N60, "AIRLESS") },
  { name: "sun-airless-twilight-n60-dec", params: site("10", "4", "2026-12-20", "2026-12-22", "1m", N60, "AIRLESS") },
  // Near-polar days pick the Sun's daily extremum grazing a sunAltitudeEvents
  // level: +6° on 2026-02-12, -0.3° on 2026-05-16, -4° on 2026-12-20 and 21,
  // each next to a day with no crossing of that level.
  { name: "sun-airless-twilight-trop-mar", params: site("10", "4", "2026-03-20", "2026-03-22", "1m", TROPIC, "AIRLESS") },
  { name: "sun-airless-twilight-trop-jun", params: site("10", "4", "2026-06-20", "2026-06-22", "1m", TROPIC, "AIRLESS") },
  { name: "sun-airless-twilight-polar-feb", params: site("10", "4", "2026-02-11", "2026-02-13", "1m", POLAR, "AIRLESS") },
  { name: "sun-airless-twilight-polar-may", params: site("10", "4", "2026-05-16", "2026-05-18", "1m", POLAR, "AIRLESS") },
  { name: "sun-airless-twilight-polar-dec", params: site("10", "4", "2026-12-20", "2026-12-22", "1m", POLAR, "AIRLESS") },
  // Local apparent hour angle (quantity 42) for upper and lower transits.
  { name: "moon-hour-angle-greenwich-1949-dec29", params: site("301", "42", "1949-12-29", "1949-12-31", "1m", { lat: 51.4769, lon: 0 }, "AIRLESS") },
  { name: "moon-hour-angle-greenwich-1949-dec31", params: site("301", "42", "1949-12-31", "1950-01-02", "1m", { lat: 51.4769, lon: 0 }, "AIRLESS") },
  { name: "sun-hour-angle-vic", params: site("10", "42", "2026-03-20", "2026-03-22", "1m", VIC, "AIRLESS") },
  { name: "moon-hour-angle-vic", params: site("301", "42", "2026-03-20", "2026-03-22", "1m", VIC, "AIRLESS") },
  { name: "sun-hour-angle-s88", params: site("10", "42", "2026-09-10", "2026-09-12", "1m", S88, "AIRLESS") },
  { name: "moon-hour-angle-s88", params: site("301", "42", "2026-09-10", "2026-09-12", "1m", S88, "AIRLESS") },
  // Moon orientation: J2000 and apparent topocentric positions of both bodies,
  // the Moon's az/el, elongation, PsAng, and hour angle over a lunar month.
  { name: "moon-orientation-vic", params: site("301", "1,2,4,23,27,42", "2026-03-01", "2026-04-01", "1h", VIC, "AIRLESS") },
  { name: "sun-orientation-vic", params: site("10", "1,2", "2026-03-01", "2026-04-01", "1h", VIC, "AIRLESS") },
  { name: "moon-orientation-polar", params: site("301", "1,2,4,23,27,42", "2026-03-01", "2026-04-01", "1h", POLAR, "AIRLESS") },
  { name: "sun-orientation-polar", params: site("10", "1,2", "2026-03-01", "2026-04-01", "1h", POLAR, "AIRLESS") },
  // Quantity 34 is local apparent solar time; at longitude 0 it is UT plus the
  // equation of time. 2026 densely, plus a year at each end of the interval.
  { name: "sun-solar-time-1950", params: site("10", "34", "1950-01-01", "1951-01-01", "1d", GREENWICH, "AIRLESS") },
  { name: "sun-solar-time-2026", params: site("10", "34", "2026-01-01", "2027-01-01", "6h", GREENWICH, "AIRLESS") },
  { name: "sun-solar-time-2100", params: site("10", "34", "2100-01-01", "2100-12-31", "1d", GREENWICH, "AIRLESS") },
  // Quantity 20 is geocentric range and range rate; a range-rate sign change is
  // a perigee or apogee. Hourly rows bracket every apsis to the second. The
  // windows stay before 2050, where Horizons' frozen Delta-T still agrees with
  // the Espenak-Meeus model within a few seconds.
  ...Object.entries(MOON_RANGE_RATE_WINDOWS).map(([name, [start, stop]]) => ({
    name,
    // Hourly rows from start to stop inclusive; a response cut short would lose its last apsis.
    rows: (Date.parse(stop) - Date.parse(start)) / 3600000 + 1,
    params: geocentric("301", "20", start, stop, "1h"),
  })),
];

// The Sun's geometric range and range rate from the Earth's center, at the four
// TT hours around each perihelion and aphelion USNO lists. A range-rate sign
// change is the apsis. The hours come from the committed USNO rows: the hour
// before the one USNO's UT minute falls in through two hours after it, which
// brackets the TT instant because Delta-T stays under four minutes through
// 2100. One request per decade keeps each TLIST short enough for a URL.
export const EARTH_APSIS_HOURS = [-1, 0, 1, 2];
export function earthApsisDecades() {
  const decades = new Map();
  for (const year of SEASON_YEARS) {
    const usno = JSON.parse(readFileSync(new URL(`../raw/usno/${seasonsName(year)}.json`, import.meta.url), "utf8"));
    assert.ok(usno.year === year && usno.tz === 0 && usno.dst === false, `${seasonsName(year)}: not UT for ${year}`);
    const rows = usno.data.filter((p) => p.phenom === "Perihelion" || p.phenom === "Aphelion");
    assert.deepEqual(rows.map((p) => p.phenom), ["Perihelion", "Aphelion"], `${seasonsName(year)}: expected one perihelion then one aphelion`);
    const name = `sun-range-rate-${Math.floor(year / 10) * 10}s`;
    if (!decades.has(name)) decades.set(name, []);
    for (const p of rows) {
      assert.ok(/^\d{2}:\d{2}$/.test(p.time), `${seasonsName(year)}: unparseable time "${p.time}"`);
      const [hour, minute] = p.time.split(":").map(Number);
      // Date.UTC would silently carry an out-of-range field into the next unit.
      const at = new Date(Date.UTC(p.year, p.month - 1, p.day, hour, minute));
      assert.deepEqual([at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes()], [year, p.month, p.day, hour, minute], `${seasonsName(year)}: not a ${year} UT instant: ${JSON.stringify(p)}`);
      decades.get(name).push({
        kind: p.phenom.toLowerCase(),
        usnoMs: Date.UTC(p.year, p.month - 1, p.day, hour, minute),
        hourMs: Date.UTC(p.year, p.month - 1, p.day, hour),
      });
    }
  }
  return decades;
}
for (const [name, events] of earthApsisDecades()) {
  const julianDates = events.flatMap((e) => EARTH_APSIS_HOURS.map((h) => ((e.hourMs + h * 3600000) / 86400000 + 2440587.5).toFixed(9)));
  specs.push({
    name,
    rows: julianDates.length,
    params: {
      format: "text", MAKE_EPHEM: "'YES'", COMMAND: "'10'",
      EPHEM_TYPE: "'VECTORS'", CENTER: "'500@399'", REF_PLANE: "'FRAME'", REF_SYSTEM: "'ICRF'",
      VEC_CORR: "'NONE'", VEC_TABLE: "'3'", OUT_UNITS: "'KM-S'", TIME_TYPE: "'TT'",
      CSV_FORMAT: "'YES'", TIME_DIGITS: "'SECONDS'",
      TLIST: `'${julianDates.join(" ")}'`,
    },
  });
}

// The Sun's apparent geocentric ecliptic longitude of date (quantity 31) at the
// four TT hours around each equinox and solstice USNO lists, chosen as the Earth
// apsis hours are. The longitude reaching a multiple of 90° is the season.
// Five years to a request keeps each TLIST short enough for a URL.
export const SEASON_HOURS = [-1, 0, 1, 2];
const USNO_SEASON_MONTHS = { 3: "marchEquinox", 6: "juneSolstice", 9: "septemberEquinox", 12: "decemberSolstice" };
export function seasonBatches() {
  const batches = new Map();
  for (const year of SEASON_YEARS) {
    const usno = JSON.parse(readFileSync(new URL(`../raw/usno/${seasonsName(year)}.json`, import.meta.url), "utf8"));
    assert.ok(usno.year === year && usno.tz === 0 && usno.dst === false, `${seasonsName(year)}: not UT for ${year}`);
    const rows = usno.data.filter((p) => p.phenom === "Equinox" || p.phenom === "Solstice");
    assert.deepEqual(rows.map((p) => USNO_SEASON_MONTHS[p.month]), Object.values(USNO_SEASON_MONTHS), `${seasonsName(year)}: expected four seasons in order`);
    assert.deepEqual(rows.map((p) => p.phenom), ["Equinox", "Solstice", "Equinox", "Solstice"], `${seasonsName(year)}: a phenomenon contradicts its month`);
    const name = `sun-ecliptic-longitude-${year - year % 5}`;
    if (!batches.has(name)) batches.set(name, []);
    for (const p of rows) {
      assert.ok(/^\d{2}:\d{2}$/.test(p.time), `${seasonsName(year)}: unparseable time "${p.time}"`);
      const [hour, minute] = p.time.split(":").map(Number);
      // Date.UTC would silently carry an out-of-range field into the next unit.
      const at = new Date(Date.UTC(p.year, p.month - 1, p.day, hour, minute));
      assert.deepEqual([at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes()], [year, p.month, p.day, hour, minute], `${seasonsName(year)}: not a ${year} UT instant: ${JSON.stringify(p)}`);
      batches.get(name).push({
        kind: USNO_SEASON_MONTHS[p.month],
        usnoMs: at.getTime(),
        hourMs: Date.UTC(p.year, p.month - 1, p.day, hour),
      });
    }
  }
  return batches;
}
const SEASON_BATCHES = seasonBatches();
const HORIZONS_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The longitude samples of one season response, four per event in request
 * order. Every row must be exactly the requested TT hour followed by a
 * longitude and latitude, so a response that is cut short, shifted, repeated
 * or reshaped is refused before it is written or derived from.
 */
export function seasonLongitudes(name, text, events = SEASON_BATCHES.get(name)) {
  assert.ok(events, `${name}: not a season request`);
  assert.match(text, /Target body name: Sun \(10\)/, `${name}: target is not the Sun`);
  assert.match(text, /Center body name: Earth \(399\)/, `${name}: not Earth-centered`);
  assert.match(text, /Center-site name: GEOCENTRIC/, `${name}: not geocentric`);
  assert.match(text, /\n Date__\(TT\)__HR:MN:SC\.fff, , , +ObsEcLon, +ObsEcLat,\n/, `${name}: wrong observer columns or time scale`);
  const start = text.indexOf("$$SOE\n"), end = text.indexOf("\n$$EOE");
  assert.ok(start >= 0 && end > start, `${name}: missing $$SOE/$$EOE markers`);
  const lines = text.slice(start + 6, end).split("\n");
  assert.equal(lines.length, events.length * SEASON_HOURS.length, `${name}: unexpected row count`);
  return events.map((event, i) => SEASON_HOURS.map((hour, j) => {
    const line = lines[i * SEASON_HOURS.length + j];
    const at = new Date(event.hourMs + hour * 3600000);
    const stamp = `${at.getUTCFullYear()}-${HORIZONS_MONTHS[at.getUTCMonth()]}-${String(at.getUTCDate()).padStart(2, "0")} ${String(at.getUTCHours()).padStart(2, "0")}:00:00.000`;
    const m = line.match(/^ (.{24}), , , +(\d{1,3}\.\d{7}), +(-?\d\.\d{7}),$/);
    assert.ok(m && m[1] === stamp, `${name}: expected a row for ${stamp}, got "${line}"`);
    const lon = Number(m[2]), lat = Number(m[3]);
    assert.ok(lon < 360 && Math.abs(lat) < 0.001, `${name}: implausible longitude or latitude at ${stamp}`);
    return { ms: at.getTime(), lon };
  }));
}
for (const [name, events] of SEASON_BATCHES) {
  const julianDates = events.flatMap((e) => SEASON_HOURS.map((h) => ((e.hourMs + h * 3600000) / 86400000 + 2440587.5).toFixed(9)));
  specs.push({
    name,
    rows: julianDates.length,
    params: {
      ...common, COMMAND: "'10'", CENTER: "'500@399'", QUANTITIES: "'31'",
      TIME_TYPE: "'TT'", EXTRA_PREC: "'YES'", CSV_FORMAT: "'YES'",
      TLIST: `'${julianDates.join(" ")}'`,
    },
  });
}

for (const [planet, target] of Object.entries(planets)) {
  specs.push({ name: `planet-${planet}-helio`, params: vectors(target) });
  specs.push({ name: `planet-${planet}-helio-boundaries`, params: boundaries(vectors(target)) });
  if (planet === "earth") continue;
  const coarse = geocentric(target, "2,9,10,20,23,24", "1950-01-01", "2100-12-31", "30d", "TT");
  specs.push({ name: `planet-${planet}-coarse`, params: coarse });
  specs.push({ name: `planet-${planet}-boundaries`, params: boundaries(coarse) });
  for (const apparent of ["AIRLESS", "REFRACTED"]) {
    specs.push({ name: `planet-${planet}-${apparent.toLowerCase()}`, params: site(target, "4", "2026-03-01", "2026-03-08", "1h", VIC, apparent) });
  }
}
for (const apparent of ["AIRLESS", "REFRACTED"]) {
  specs.push({ name: `planet-venus-zenith-${apparent.toLowerCase()}`, params: site(299, "4", "2026-03-03 19:00", "2026-03-03 21:00", "10m", { lat: -2.4975, lon: -104.0738 }, apparent) });
}
const polarDates = { mercury: "2025-04-27", venus: "2025-04-27", mars: "2021-09-15", jupiter: "2022-06-12", saturn: "2026-11-18", uranus: "2026-03-20", neptune: "2026-03-20" };
for (const [planet, start] of Object.entries(polarDates)) {
  for (const [label, date, observer] of [
    ["victoria", "2026-03-20", { ...VIC, elevationM: 100 }],
    ["polar", start, { lat: 85.5, lon: VIC.lon }],
  ]) {
    const stop = new Date(Date.parse(date)+2*86400000).toISOString().slice(0, 10);
    specs.push({ name: `planet-${planet}-events-${label}`, params: site(planets[planet], "4", date, stop, "1m", observer, "AIRLESS") });
  }
}

function buildUrl(params) {
  const url = new URL(BASE);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const eventSpecs = new Map(specs
  .filter(s => s.name.includes("-events-") || s.name === "sun-airless-twilight-vic-mar")
  .map(({ name, params }) => [name, params]));

export function airlessEventGrid(name, text, url) {
  const params = eventSpecs.get(name);
  assert.ok(params && url === buildUrl(params), name + ": unexpected event grid request");
  return parseEventGrid(name, text, params);
}

export async function refresh(args, dir = RAW_DIR, request = fetch) {
  // Optional name arguments fetch a subset, e.g. `node refresh-horizons.mjs
  // sun-coarse moon-coarse`. retrieved.json records each request's URL and
  // retrieval date, and a run rewrites only the requests it fetched, so a
  // partial run leaves the other entries (and their derived fixtures) intact.
  const only = args.includes("--planet-events")
    ? specs.filter(s => s.name.includes("-events-")).map(s => s.name)
    : args.includes("--planets")
    ? specs.filter(s => s.name.startsWith("planet-")).map(s => s.name)
    : args.filter((a) => !a.startsWith("--"));
  const todo = only.length ? specs.filter((s) => only.includes(s.name)) : specs;
  const unknown = only.filter((n) => !specs.some((s) => s.name === n));
  if (unknown.length) throw new Error(`unknown spec name(s): ${unknown.join(", ")}`);

  // Subset refreshes share a ledger. Allow only one writer from read to write.
  const lock = new URL(".refresh.lock/", dir);
  try {
    await mkdir(lock);
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    throw new Error("Horizons refresh already running. If interrupted, confirm it stopped before removing " + fileURLToPath(lock));
  }
  try {
    await fetchGrids(todo, dir, request);
  } finally {
    await rmdir(lock);
  }
}

async function fetchGrids(todo, dir, request) {
  const retrievedPath = new URL("retrieved.json", dir);
  const requests = existsSync(retrievedPath)
    ? JSON.parse(readFileSync(retrievedPath, "utf8")).requests
    : {};
  for (let i = 0; i < todo.length; i++) {
    const { name, params, rows } = todo[i];
    const url = buildUrl(params);
    console.log(`fetching ${name} ...`);
    const res = await request(url);
    const body = await res.text();
    const start = body.indexOf("$$SOE"), end = body.indexOf("$$EOE");
    if (!res.ok || start < 0 || end < start || !body.slice(start + 5, end).trim()) {
      throw new Error(
        `Horizons request failed for ${name} (HTTP ${res.status}):\n${body.slice(0, 2000)}`,
      );
    }
    if (eventSpecs.has(name)) airlessEventGrid(name, body, url);
    if (SEASON_BATCHES.has(name)) seasonLongitudes(name, body);
    if (rows !== undefined) {
      // A response cut short must not replace the committed evidence.
      const got = body.slice(start + 5, end).split("\n").filter((line) => line.trim()).length;
      if (got !== rows) throw new Error(`Horizons returned ${got} of ${rows} rows for ${name}`);
    }
    await writeFile(new URL(`${name}.txt`, dir), body);
    requests[name] = { url, retrieved: new Date().toISOString().slice(0, 10) };
    await writeFile(retrievedPath, JSON.stringify({ requests }, null, 2) + "\n");
    if (i < todo.length - 1) await sleep(1000); // be polite: ~1 req/s
  }
  console.log(`done — fetched ${todo.length} request(s)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  refresh(process.argv.slice(2)).catch((err) => {
    console.error(err.message ?? err);
    process.exit(1);
  });
}
