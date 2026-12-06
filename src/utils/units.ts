/**
 * Unit math for PatternMaker.
 *
 * The canonical internal unit is the millimetre. Every stored coordinate,
 * seam allowance, bolt width and physics length is in mm. Other units exist
 * only at the edges: parsing user input (toCanonicalMm) and formatting
 * labels (fromCanonicalMm, formatDimension, formatFabricYield).
 *
 * All conversion factors below are exact by definition (1 in = 25.4 mm,
 * 1 yd = 36 in = 914.4 mm).
 */

import type { UnitSystem } from '../types/cad';

export type { UnitSystem } from '../types/cad';

/** Millimetres per one unit of each supported display unit. */
export const MM_PER_UNIT: Readonly<Record<UnitSystem, number>> = Object.freeze({
  mm: 1,
  cm: 10,
  in: 25.4,
});

export const MM_PER_INCH = 25.4;
export const MM_PER_YARD = 914.4;
export const MM_PER_METER = 1000;
export const INCHES_PER_YARD = 36;

/** 1 Three.js world unit = 100 mm. */
export const MM_PER_WORLD_UNIT = 100;

/** Measurement system used for fabric yield readouts. */
export type MeasurementSystem = 'imperial' | 'metric';

export const UNIT_SYSTEMS: readonly UnitSystem[] = Object.freeze(['mm', 'cm', 'in']);

export function isUnitSystem(value: unknown): value is UnitSystem {
  return value === 'mm' || value === 'cm' || value === 'in';
}

function assertFinite(value: number, name: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number, got ${String(value)}`);
  }
}

function factorFor(unit: UnitSystem): number {
  if (!isUnitSystem(unit)) {
    throw new RangeError(`Unsupported unit: ${String(unit)}`);
  }
  return MM_PER_UNIT[unit];
}

// ---------------------------------------------------------------------------
// Core conversions
// ---------------------------------------------------------------------------

/** Convert a value expressed in `unit` to canonical millimetres. */
export function toCanonicalMm(value: number, unit: UnitSystem): number {
  assertFinite(value, 'value');
  return value * factorFor(unit);
}

/** Convert canonical millimetres to a value expressed in `unit`. */
export function fromCanonicalMm(mm: number, unit: UnitSystem): number {
  assertFinite(mm, 'mm');
  return mm / factorFor(unit);
}

export function mmToYards(mm: number): number {
  assertFinite(mm, 'mm');
  return mm / MM_PER_YARD;
}

export function yardsToMm(yd: number): number {
  assertFinite(yd, 'yd');
  return yd * MM_PER_YARD;
}

export function mmToMeters(mm: number): number {
  assertFinite(mm, 'mm');
  return mm / MM_PER_METER;
}

export function metersToMm(m: number): number {
  assertFinite(m, 'm');
  return m * MM_PER_METER;
}

/** Canonical mm to Three.js world units (1 unit = 100 mm). */
export function mmToWorld(mm: number): number {
  assertFinite(mm, 'mm');
  return mm / MM_PER_WORLD_UNIT;
}

/** Three.js world units to canonical mm (1 unit = 100 mm). */
export function worldToMm(world: number): number {
  assertFinite(world, 'world');
  return world * MM_PER_WORLD_UNIT;
}

// ---------------------------------------------------------------------------
// Fractions
// ---------------------------------------------------------------------------

export interface MixedFraction {
  /** -1 or 1. */
  sign: -1 | 1;
  whole: number;
  numerator: number;
  /** Reduced denominator (1 when there is no fractional part). */
  denominator: number;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    [x, y] = [y, x % y];
  }
  return x;
}

export type FractionRounding = 'nearest' | 'up';

/** Tolerance that keeps exact values (e.g. 1.75 * 8 = 14) from rounding up a step. */
const ROUNDING_EPSILON = 1e-9;

/**
 * Express a value as a reduced mixed fraction with the given maximum
 * denominator (e.g. 8 for eighths, 16 for sixteenths).
 */
export function toMixedFraction(
  value: number,
  denominator: number,
  rounding: FractionRounding = 'nearest',
): MixedFraction {
  assertFinite(value, 'value');
  if (!Number.isInteger(denominator) || denominator < 1) {
    throw new RangeError(`denominator must be a positive integer, got ${denominator}`);
  }
  const sign: -1 | 1 = value < 0 ? -1 : 1;
  const scaled = Math.abs(value) * denominator;
  const steps =
    rounding === 'up' ? Math.ceil(scaled - ROUNDING_EPSILON) : Math.round(scaled);
  const whole = Math.floor(steps / denominator);
  const rem = steps - whole * denominator;
  if (rem === 0) {
    return { sign: steps === 0 ? 1 : sign, whole, numerator: 0, denominator: 1 };
  }
  const g = gcd(rem, denominator);
  return { sign, whole, numerator: rem / g, denominator: denominator / g };
}

export function formatMixedFraction(f: MixedFraction): string {
  const prefix = f.sign < 0 ? '-' : '';
  if (f.numerator === 0) return `${prefix}${f.whole}`;
  if (f.whole === 0) return `${prefix}${f.numerator}/${f.denominator}`;
  return `${prefix}${f.whole} ${f.numerator}/${f.denominator}`;
}

// ---------------------------------------------------------------------------
// Display formatting
// ---------------------------------------------------------------------------

export interface FormatDimensionOptions {
  /**
   * Decimal places for metric units. Defaults: mm → 1, cm → 2.
   * Trailing zeros are trimmed.
   */
  decimals?: number;
  /** Inch readout style. Default 'fraction' (nearest 1/16"). */
  inchStyle?: 'fraction' | 'decimal';
  /** Max denominator for fractional inches. Default 16. */
  inchDenominator?: number;
}

function trimDecimal(value: number, decimals: number): string {
  const fixed = value.toFixed(decimals);
  const trimmed = fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed;
  return trimmed === '-0' ? '0' : trimmed;
}

/**
 * Format a canonical-mm length for display in `unit`.
 *
 *   formatDimension(15.875, 'in') → "5/8 in"
 *   formatDimension(15, 'mm')     → "15 mm"
 *   formatDimension(15, 'cm')     → "1.5 cm"
 */
export function formatDimension(
  mm: number,
  unit: UnitSystem,
  options: FormatDimensionOptions = {},
): string {
  const value = fromCanonicalMm(mm, unit);
  if (unit === 'in') {
    if (options.inchStyle === 'decimal') {
      return `${trimDecimal(value, options.decimals ?? 3)} in`;
    }
    const frac = toMixedFraction(value, options.inchDenominator ?? 16, 'nearest');
    return `${formatMixedFraction(frac)} in`;
  }
  const decimals = options.decimals ?? (unit === 'mm' ? 1 : 2);
  return `${trimDecimal(value, decimals)} ${unit}`;
}

// ---------------------------------------------------------------------------
// Fabric yield
// ---------------------------------------------------------------------------

export interface FabricYield {
  mm: number;
  /** Exact decimal yards. */
  yards: number;
  /** Purchase quantity: yards rounded UP to the next 1/8 yd. */
  yardsEighths: MixedFraction;
  /** yardsEighths as a decimal number (e.g. 1.75). */
  yardsEighthsDecimal: number;
  /** Exact inches. */
  inches: number;
  /** Exact metres. */
  meters: number;
}

export function computeFabricYield(mmLength: number): FabricYield {
  assertFinite(mmLength, 'mmLength');
  if (mmLength < 0) {
    throw new RangeError(`Fabric length cannot be negative, got ${mmLength}`);
  }
  const yards = mmToYards(mmLength);
  const yardsEighths = toMixedFraction(yards, 8, 'up');
  return {
    mm: mmLength,
    yards,
    yardsEighths,
    yardsEighthsDecimal:
      yardsEighths.whole + yardsEighths.numerator / yardsEighths.denominator,
    inches: mmLength / MM_PER_INCH,
    meters: mmToMeters(mmLength),
  };
}

/**
 * Format a length of fabric off the bolt.
 *
 * Imperial (default): "1.75 yd / 1 3/4 yd (63 in)"
 *   - decimal yards (2 dp), then the purchase quantity in eighths of a yard
 *     (rounded up so you never buy short), then total inches to the nearest 1/8".
 * Metric: "1.60 m · 1.75 yd / 1 3/4 yd"
 *   - metres (2 dp) first, with the yard readout alongside.
 */
export function formatFabricYield(
  mmLength: number,
  preferredSystem: MeasurementSystem = 'imperial',
): string {
  const y = computeFabricYield(mmLength);
  const yardPart = `${y.yards.toFixed(2)} yd / ${formatMixedFraction(y.yardsEighths)} yd`;
  if (preferredSystem === 'metric') {
    return `${y.meters.toFixed(2)} m · ${yardPart}`;
  }
  const inchPart = formatMixedFraction(toMixedFraction(y.inches, 8, 'nearest'));
  return `${yardPart} (${inchPart} in)`;
}
