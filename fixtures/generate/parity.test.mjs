import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkFile, serializeCorpus } from './parity.mjs';

const fixture = name => JSON.parse(readFileSync(new URL('../parity/' + name, import.meta.url), 'utf8'));
const planets = fixture('planets.json');
const parades = { heliocentric: [], alignments: [], sky: [], events: [], parades: planets.parades };

test('rejects nonfinite Neptune magnitudes and missing representative times before comparing or writing', () => {
    for (const [field, mutate] of [
        ['magnitude', w => { for (const p of w.planets) if (p.planet === 'neptune') p.magnitude = NaN; }],
        ['representativeMs', w => { delete w.representativeMs; }],
    ]) {
        const bad = structuredClone(parades);
        for (const query of bad.parades) query.windows.forEach(mutate);
        for (const [a, b] of [[bad, parades], [parades, bad]]) {
            const { failures } = checkFile('planets.json', a, b);
            assert.ok(failures.some(f => f.path.endsWith('.' + field)));
        }
        assert.throws(() => serializeCorpus({ 'planets.json': bad }), new RegExp(field));
    }
});

test('rejects malformed values even when both sides match', () => {
    for (const value of [undefined, null, NaN, Infinity, -Infinity, 1.5, '1', true]) {
        const bad = structuredClone(parades);
        const window = bad.parades[0].windows[0];
        window.startMs = value;
        window.planets[0].altDeg = value;
        const { failures } = checkFile('planets.json', bad, bad);
        assert.ok(failures.some(f => f.path.endsWith('.startMs')));
        assert.ok(failures.some(f => f.path.endsWith('.altDeg')));
        assert.throws(() => serializeCorpus({ 'planets.json': bad }), /startMs/);
    }
    for (const mutate of [
        row => { delete row.observer; },
        row => { delete row.windows[0].planets[0].planet; },
        row => { row.windows[0].planets[0] = null; },
        row => { row.sunAltitudeDeg = Infinity; },
        row => { row.extra = NaN; },
    ]) {
        const bad = structuredClone(parades);
        mutate(bad.parades[0]);
        assert.throws(() => serializeCorpus({ 'planets.json': bad }), /parades/);
    }
});

test('keeps the scaled and time tolerances and permits absent eclipse contacts', () => {
    const fresh = structuredClone(parades);
    const window = fresh.parades[0].windows[0];
    window.representativeMs += 100;
    window.planets[0].magnitude -= 5;
    assert.deepEqual(checkFile('planets.json', fresh, parades).failures, []);
    window.representativeMs++;
    window.planets[0].magnitude--;
    assert.equal(checkFile('planets.json', fresh, parades).failures.length, 2);
    const solar = fixture('solar.json');
    assert.ok(solar.eclipses.some(e => e.c2Ms === null));
    const [[, json]] = serializeCorpus({ 'solar.json': solar });
    assert.deepEqual(JSON.parse(json), solar);
});
