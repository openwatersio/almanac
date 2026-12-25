import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { airlessEventGrid, refresh, seasonLongitudes } from "./refresh-horizons.mjs";

const raw = new URL("../raw/horizons/", import.meta.url);
const read = (name) => readFileSync(new URL(name + ".txt", raw), "utf8");
const { requests } = JSON.parse(readFileSync(new URL("retrieved.json", raw), "utf8"));
const mercury = "planet-mercury-events-victoria";
const body = read(mercury);
const { url } = requests[mercury];

test("accepts every planet event grid and the parade Sun grid", () => {
  for (const [name, entry] of Object.entries(requests)) {
    if (name.includes("-events-") || name === "sun-airless-twilight-vic-mar") {
      assert.equal(airlessEventGrid(name, read(name), entry.url).length, 2881);
    }
  }
});

test("rejects substituted sources, malformed angles and missing or shifted minutes", () => {
  for (const [from, to] of [
    ["Mercury (199)", "Neptune (899)"], ["Earth (399)", "Moon (301)"],
    ["236.6344, 48.4284, .100", "236.6344, 48.4284, 0.0"],
    ["236.6344, 48.4284", "236.6344, 48.4285"], ["NO (AIRLESS)", "YES (REFRACTED)"],
    ["Date__(UT)", "Date__(TT)"], ["(a-app)", "(r-app)"], ["1 minutes", "2 minutes"],
    ["2026-Mar-22 00:00:00.0000", "2026-Mar-23 00:00:00.0000"],
    ["4.670727", "4.670727e+3"], ["4.670727", "1 4.670727"], ["4.670727", ""],
    ["4.670727", "90.000001"], ["253.524573", "-1.000000"],
    ["2026-Mar-20 00:01:00", "2026-Feb-30 00:01:00"],
    ["00:01:00 *m", "00:02:00 *m"], ["00:01:00 *m", "00:01:00 xx"],
  ]) {
    assert.throws(() => airlessEventGrid(mercury, body.replace(from, to), url), undefined, from);
  }
  const impossible = body.replaceAll("Mar-20", "Feb-29").replaceAll("Mar-21", "Feb-30").replaceAll("Mar-22", "Feb-31");
  assert.throws(() => airlessEventGrid(mercury, impossible, url));
  assert.throws(() => airlessEventGrid(mercury, body, requests["planet-neptune-events-victoria"].url));
  assert.throws(() => airlessEventGrid(mercury, body.replace(/^ 2026-Mar-20 00:01:00 .*\n/m, ""), url));
});

test("refresh protects existing files from invalid data and concurrent writers", async (t) => {
  const dir = pathToFileURL(mkdtempSync(join(tmpdir(), "almanac-horizons-")) + "/");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = new URL(mercury + ".txt", dir);
  const ledger = new URL("retrieved.json", dir);
  const original = JSON.stringify({ requests: { other: requests["sun-coarse"] } });
  writeFileSync(file, "previous grid");
  writeFileSync(ledger, original);
  const run = (fetch) => refresh([mercury], dir, fetch);
  for (const bad of ["$$SOE\n$$EOE", body.replace("4.670727", "1 4.670727")]) {
    await assert.rejects(run(() => new Response(bad)));
    assert.equal(readFileSync(file, "utf8"), "previous grid");
    assert.equal(readFileSync(ledger, "utf8"), original);
  }
  await run(async () => {
    await assert.rejects(run(() => assert.fail("second fetch")), /already running/);
    return new Response(body);
  });
  assert.equal(readFileSync(file, "utf8"), body);
  const saved = JSON.parse(readFileSync(ledger, "utf8")).requests;
  assert.deepEqual(saved.other, requests["sun-coarse"]);
  assert.equal(saved[mercury].url, url);
});

test("season longitude responses must hold exactly the requested rows", () => {
  const name = "sun-ecliptic-longitude-1950";
  const seasons = read(name);
  assert.equal(seasonLongitudes(name, seasons).length, 20);
  const rows = seasons.slice(seasons.indexOf("$$SOE"), seasons.indexOf("$$EOE")).split("\n");
  for (const [from, to] of [
    ["Sun (10)", "Moon (301)"], ["Earth (399)", "Mars (499)"], ["GEOCENTRIC", "Greenwich"],
    ["Date__(TT)", "Date__(UT)"], ["ObsEcLon", "ObsEcLat"],
    ["359.9340333,  0.0000066,", "359.9340333, , 0.0000066,"],
    ["359.9340333", "359.9340333e+1"], ["359.9340333", "360.0000000"], ["0.0000066", "0.0010000"],
    [" 1950-Mar-21 03:00:00.000,", " 1950-Mar-20 27:00:00.000,"],
    [" 1950-Mar-21 03:00:00.000,", " 1950-Mar-21 03:00:00.999,"],
    [" 1950-Jun-22 00:00:00.000,", " 1950-Jun-21 24:00:00.000,"],
    // A repeated hour in place of a missing one, and a response cut short.
    [rows[2], rows[1]], [rows[3] + "\n", ""],
  ]) {
    assert.ok(seasons.includes(from), from);
    assert.throws(() => seasonLongitudes(name, seasons.replace(from, to)), undefined, from);
  }
  assert.throws(() => seasonLongitudes("sun-ecliptic-longitude-1955", seasons));
});
