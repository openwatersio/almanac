import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { tidalAstronomy, type TidalAstronomy } from '../src/index.js';

const fixture: {
  keys: (keyof TidalAstronomy)[];
  cases: { time: string; arguments: { value: number; speed: number | null }[] }[];
} = JSON.parse(readFileSync(new URL('../../fixtures/tidal-astronomy.json', import.meta.url), 'utf8'));

it.each(fixture.cases)('matches Slackwater tidal arguments and rates at $time', ({ time, arguments: expected }) => {
  const state = tidalAstronomy(new Date(time));
  expect(Object.keys(state).sort()).toEqual([...fixture.keys].sort());
  for (const [index, key] of fixture.keys.entries()) {
    const { value, speed } = expected[index];
    expect(Math.abs(state[key].value - value), key).toBeLessThan(1e-6);
    if (speed === null) expect(state[key].speed, key).toBeNull();
    else expect(Math.abs((state[key].speed ?? NaN) - speed), key).toBeLessThan(1e-12);
  }
});

it('has finite argument rates at J2000 noon', () => {
  const state = tidalAstronomy(new Date('2000-01-01T12:00:00Z'));
  expect(state.s.speed).toBeCloseTo(0.5490165198977413, 10);
  expect(state['T+h-s'].speed).toBeCloseTo(14.492052120109104, 10);
  expect(state['90'].speed).toBe(0);
  expect(state.i.speed).toBe(0);
});

it('rejects an invalid instant', () => {
  expect(() => tidalAstronomy(new Date(NaN))).toThrow(RangeError);
});
