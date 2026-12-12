export interface Observer { latitudeDeg: number; longitudeDeg: number; elevationM?: number; }
export type Planet = 'mercury' | 'venus' | 'earth' | 'mars' | 'jupiter' | 'saturn' | 'uranus' | 'neptune';
/** INTERNAL: Earth has no planetary direction from an Earth-based observer. */
export function assertPlanet(planet: Planet, earthAllowed = false): void {
  if (typeof planet !== 'string') throw new RangeError('expected a planet name');
  if (!['mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'].includes(planet) || (!earthAllowed && planet === 'earth'))
    throw new RangeError(`invalid planet: ${planet}`);
}
export class AlmanacOutOfRangeError extends RangeError {
  constructor(msg = 'time outside supported interval 1950-01-01T00:00Z ≤ t < 2101-01-01T00:00Z') { super(msg); this.name = 'AlmanacOutOfRangeError'; }
}
export const SUPPORTED_MIN = Date.UTC(1950, 0, 1);
export const SUPPORTED_MAX = Date.UTC(2101, 0, 1);
export const MOON_TRANSIT_MIN = Date.UTC(1949, 11, 29);

/** Point in time: [min, max). */
export function assertSupported(d: Date, minimum = SUPPORTED_MIN): void {
  const t = d.getTime();
  if (!Number.isFinite(t)) throw new RangeError('invalid Date');   // validation, not out-of-range
  if (t < minimum || t >= SUPPORTED_MAX) throw new AlmanacOutOfRangeError(
    `time outside supported interval ${new Date(minimum).toISOString()} ≤ t < 2101-01-01T00:00Z`);
}
/** Window END: [min, max] — the exact full-range window [min, max) is legal. */
export function assertSupportedWindowEnd(d: Date, minimum = SUPPORTED_MIN): void {
  const t = d.getTime();
  if (!Number.isFinite(t)) throw new RangeError('invalid Date');
  if (t < minimum || t > SUPPORTED_MAX) throw new AlmanacOutOfRangeError(
    `window end outside supported interval ${new Date(minimum).toISOString()} ≤ t ≤ 2101-01-01T00:00Z`);
}
/** Cross-port rule: all instants are integer epoch ms (JS Dates already are). */
export function assertObserver(o: Observer): void {
  const { latitudeDeg: lat, longitudeDeg: lon, elevationM: elev = 0 } = o;
  if (!(lat >= -90 && lat <= 90)) throw new RangeError(`latitudeDeg out of range: ${lat}`);
  if (!(lon >= -180 && lon <= 180)) throw new RangeError(`longitudeDeg out of range: ${lon}`);
  if (!(elev >= -500 && elev <= 10000)) throw new RangeError(`elevationM out of range: ${elev}`);
}
