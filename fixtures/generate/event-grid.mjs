import assert from "node:assert/strict";

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

function horizonsTime(iso) {
  return iso.slice(0, 5) + months[Number(iso.slice(5, 7)) - 1] + iso.slice(7, 19).replace("T", " ");
}

// Compare the printed calendar fields to each requested minute. Parsing the
// incoming dates with Date.parse would silently normalize February 30.
export function parseEventGrid(name, text, params) {
  const parts = text.replaceAll("\r\n", "\n").split(/^\$\$(SOE|EOE)$/m);
  assert.ok(parts.length === 5 && parts[1] === "SOE" && parts[3] === "EOE", name + ": invalid table markers");
  const header = parts[0];
  function field(label) {
    const lines = header.split("\n").filter(line => line.startsWith(label));
    assert.equal(lines.length, 1, name + ": expected one " + label);
    return lines[0].split("{")[0].slice(label.length).trim();
  }
  const target = name.startsWith("sun-") ? "sun" : name.split("-")[1];
  assert.equal(field("Target body name:").toLowerCase(), target + " (" + params.COMMAND.slice(1, -1) + ")", name);
  assert.equal(field("Center body name:"), "Earth (399)", name);
  assert.equal(field("Atmos refraction:"), "NO (AIRLESS)", name);
  assert.match(header, /^ Date__\(UT\)__HR:MN:SS +Azi_+\(a-app\)_+Elev *$/m, name);
  const site = field("Center geodetic :").split(",").map(s => s.trim());
  const expected = params.SITE_COORD.slice(1, -1).split(",").map(Number);
  expected[0] = (expected[0] + 360) % 360;
  // Horizons prints east longitude and can report sea level as ~1e-12 km.
  assert.equal(site.length, 3, name);
  for (const [i, coordinate] of site.entries()) {
    assert.match(coordinate, /^[+-]?(?:\d+|\d*\.\d+)(?:E[+-]?\d+)?$/, name);
    assert.ok(Math.abs(Number(coordinate) - expected[i]) < 1e-9, name + ": site mismatch");
  }
  const start = params.START_TIME.slice(1, -1) + "T00:00:00Z";
  const stop = params.STOP_TIME.slice(1, -1) + "T00:00:00Z";
  assert.equal(field("Start time      :"), "A.D. " + horizonsTime(start) + ".0000 UT", name);
  assert.equal(field("Stop  time      :"), "A.D. " + horizonsTime(stop) + ".0000 UT", name);
  assert.equal(field("Step-size       :"), "1 minutes", name);
  const lines = parts[2].slice(1, -1).split("\n");
  assert.equal(lines.length, 2881, name + ": expected two-day one-minute grid");
  const first = Date.parse(start);
  const grid = lines.map((line, i) => {
    const time = new Date(first + i * 60000).toISOString().replace(".000Z", "Z");
    const at = name + ": invalid sample at " + time;
    // The two fixed-width columns after the time are solar presence and
    // lunar presence (or a rise, set, transit or maximum elevation marker).
    const row = /^ (.{20}) [*CNA ][ mrets] +([+-]?\d+\.\d+) +([+-]?\d+\.\d+) *$/.exec(line);
    assert.ok(row && row[1] === horizonsTime(time), at);
    const nums = [Number(row[2]), Number(row[3])];
    assert.ok(nums[0] >= 0 && nums[0] <= 360 && Math.abs(nums[1]) <= 90, at);
    return { time, nums };
  });
  assert.equal(grid.at(-1).time, stop, name);
  return grid;
}
