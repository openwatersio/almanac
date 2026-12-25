#!/usr/bin/env node
// Runs pinned astronomy.ts with the complete Earth radius table; never uses Almanac as the oracle.
// Pass the path to astronomy.ts at the pinned commit:
// https://github.com/cosinekitty/astronomy/blob/865d3da7d8112bbc7911238052c6af4aaf877181/source/js/astronomy.ts
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TERM_COUNTS = [523, 290, 134, 20, 9, 2];

/** Variable 3 of VSOP87B.ear, the radius: one [amplitude, phase, frequency] text triple per term, by power of time. */
export function earthRadiusSeries(text) {
    const series = [];
    let current = null;
    for (const line of text.split('\n')) {
        const header = line.match(/VSOP87 VERSION B2\s+EARTH\s+VARIABLE (\d) \(LBR\)\s+\*T\*\*(\d)\s+(\d+) TERMS/);
        if (header) {
            current = header[1] === '3' ? [] : null;
            if (current) {
                assert.equal(Number(header[2]), series.length, 'VSOP87B.ear: radius powers out of order');
                series.push({ expected: Number(header[3]), terms: current });
            }
        } else if (current && line.trim()) {
            // The multiplier columns are fixed-width and can touch; the last three fields are A, B, C.
            const term = line.match(/\s(\d+\.\d{11})\s+(\d+\.\d{11})\s+(\d+\.\d{11})\s*$/);
            assert.ok(term, `VSOP87B.ear: unexpected term line: ${line}`);
            current.push(term.slice(1));
        }
    }
    for (const { expected, terms } of series) assert.equal(terms.length, expected, 'VSOP87B.ear: term count differs from its header');
    assert.deepEqual(series.map(s => s.terms.length), TERM_COUNTS, 'VSOP87B.ear: unexpected radius series');
    return series.map(s => s.terms);
}

/** Pinned astronomy.ts with only the Earth radius formula replaced by the complete series. */
function withCompleteEarthRadius(source, series) {
    const earth = source.indexOf('    Earth:');
    const start = source.indexOf('  [\n    [\n      [1.00013988784, 0.00000000000, 0.00000000000],', earth);
    const end = source.indexOf('],\n    Mars:', start);
    assert.ok(earth >= 0 && start > earth && end > start, 'astronomy.ts: Earth radius table not found; pass the pinned source');
    const short = source.slice(start, end);
    assert.equal(short.match(/\[[\d., -]+\]/g).length, 17, 'astronomy.ts: expected upstream\'s 17-term Earth radius table');
    const table = '  [\n' + series.map(terms => '    [\n' + terms.map(t => `      [${t.join(', ')}]`).join(',\n') + '\n    ]').join(',\n') + '\n  ]\n';
    return source.slice(0, start) + table + source.slice(end);
}

async function main(sourcePath) {
    if (!sourcePath) throw new Error('Pass the path to pinned astronomy.ts');
    const series = earthRadiusSeries(await readFile(new URL('../raw/vsop87/VSOP87B.ear', import.meta.url), 'utf8'));
    const patched = withCompleteEarthRadius(await readFile(resolve(sourcePath), 'utf8'), series);
    const work = await mkdtemp(join(tmpdir(), 'almanac-earth-apsides-'));
    let engine;
    try {
        await writeFile(join(work, 'astronomy.ts'), patched);
        await writeFile(join(work, 'package.json'), '{"type":"commonjs"}\n');
        const tsc = fileURLToPath(new URL('../../typescript/node_modules/.bin/tsc', import.meta.url));
        execFileSync(tsc, ['astronomy.ts', '--target', 'es2020', '--module', 'commonjs', '--skipLibCheck'], { cwd: work, stdio: 'inherit' });
        const mod = await import(pathToFileURL(join(work, 'astronomy.js')).href);
        engine = mod.default ?? mod;
    } finally {
        await rm(work, { recursive: true, force: true });
    }

    const rows = [];
    let event = engine.SearchPlanetApsis(engine.Body.Earth, new Date('1950-01-01T00:00:00Z'));
    while (event.time.date < new Date('2101-01-01T00:00:00Z')) {
        rows.push({ utc: event.time.date.toISOString(), kind: event.kind === 0 ? 'perihelion' : 'aphelion', distanceKm: event.dist_km });
        event = engine.NextPlanetApsis(engine.Body.Earth, event);
    }
    // Upstream's shortened radius table puts these up to two hours from Horizons.
    const horizons = JSON.parse(await readFile(new URL('../apsides/horizons-earth-apsides.json', import.meta.url), 'utf8'));
    assert.equal(rows.length, horizons.length);
    for (const [i, row] of rows.entries()) {
        const ut = (Date.parse(row.utc) - Date.UTC(2000, 0, 1, 12)) / 86400000;
        const ttMs = Date.parse(row.utc) + (engine.MakeTime(ut).tt - ut) * 86400000;
        assert.ok(Math.abs(ttMs - Date.parse(horizons[i].tt)) < 60000, `${row.kind} at ${row.utc} is not within 60 seconds of Horizons`);
    }
    const dir = new URL('../raw/earth-apsides/', import.meta.url);
    await mkdir(dir, { recursive: true });
    await writeFile(new URL('reference.json', dir), JSON.stringify({
        source: 'https://github.com/cosinekitty/astronomy/blob/865d3da7d8112bbc7911238052c6af4aaf877181/source/js/astronomy.ts',
        commit: '865d3da7d8112bbc7911238052c6af4aaf877181',
        functions: ['SearchPlanetApsis', 'NextPlanetApsis'],
        modelSources: {
            earthRadius: 'https://github.com/cosinekitty/astronomy/blob/865d3da7d8112bbc7911238052c6af4aaf877181/generate/vsop/VSOP87B.ear',
        },
        method: 'refresh-earth-apsides.mjs replaces only the radius formula of the Earth VSOP table in pinned astronomy.ts with every term of variable 3 of fixtures/raw/vsop87/VSOP87B.ear, compiles it with the repository TypeScript compiler, and searches forward from 1950-01-01 through 2101-01-01. No Almanac functions are used.', rows,
    }, null, 2) + '\n');
    console.log(`pinned Earth apsides: wrote ${rows.length} rows`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2]);
