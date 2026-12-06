import { describe, expect, it } from 'vitest';
import {
  MM_PER_INCH,
  MM_PER_UNIT,
  MM_PER_WORLD_UNIT,
  MM_PER_YARD,
  UNIT_SYSTEMS,
  computeFabricYield,
  formatDimension,
  formatFabricYield,
  formatMixedFraction,
  fromCanonicalMm,
  isUnitSystem,
  metersToMm,
  mmToMeters,
  mmToWorld,
  mmToYards,
  toCanonicalMm,
  toMixedFraction,
  worldToMm,
  yardsToMm,
  type UnitSystem,
} from '../units';

const TOL_MM = 1e-6;

/** Deterministic pseudo-random sample so failures are reproducible. */
function samples(count: number, min: number, max: number): number[] {
  let seed = 0x9e3779b9;
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    out.push(min + (seed / 0xffffffff) * (max - min));
  }
  return out;
}

const EDGE_VALUES_MM = [
  0, -0, 1e-9, 0.001, 0.5, 1, 3.175, 6.35, 9.525, 15.875, 25.4, 100, 914.4,
  1143, 1371.6, 1524, 10_000, 91_440, 1_000_000, -15.875, -914.4,
];

describe('conversion constants', () => {
  it('uses exact definitional factors', () => {
    expect(MM_PER_UNIT).toEqual({ mm: 1, cm: 10, in: 25.4 });
    expect(MM_PER_INCH).toBe(25.4);
    expect(MM_PER_YARD).toBe(914.4);
    expect(MM_PER_YARD).toBeCloseTo(36 * 25.4, 12);
    expect(MM_PER_WORLD_UNIT).toBe(100);
  });

  it('lists exactly the three display units', () => {
    expect([...UNIT_SYSTEMS]).toEqual(['mm', 'cm', 'in']);
    expect(isUnitSystem('mm')).toBe(true);
    expect(isUnitSystem('yd')).toBe(false);
    expect(isUnitSystem(undefined)).toBe(false);
  });
});

describe('toCanonicalMm / fromCanonicalMm', () => {
  it.each([
    [1, 'mm', 1],
    [1, 'cm', 10],
    [1, 'in', 25.4],
    [45, 'in', 1143],
    [54, 'in', 1371.6],
    [60, 'in', 1524],
    [5 / 8, 'in', 15.875],
    [1.5, 'cm', 15],
  ] as const)('%d %s = %d mm', (value, unit, mm) => {
    expect(toCanonicalMm(value, unit)).toBeCloseTo(mm, 9);
    expect(fromCanonicalMm(mm, unit)).toBeCloseTo(value, 9);
  });

  for (const unit of UNIT_SYSTEMS) {
    it(`round-trips mm → ${unit} → mm within 1e-6 mm (edge values)`, () => {
      for (const mm of EDGE_VALUES_MM) {
        const back = toCanonicalMm(fromCanonicalMm(mm, unit), unit);
        expect(Math.abs(back - mm)).toBeLessThanOrEqual(TOL_MM);
      }
    });

    it(`round-trips mm → ${unit} → mm within 1e-6 mm (10k samples up to 100 m)`, () => {
      for (const mm of samples(10_000, -100_000, 100_000)) {
        const back = toCanonicalMm(fromCanonicalMm(mm, unit), unit);
        expect(Math.abs(back - mm)).toBeLessThanOrEqual(TOL_MM);
      }
    });

    it(`round-trips ${unit} → mm → ${unit} within 1e-6 mm`, () => {
      for (const v of samples(2_000, -1_000, 1_000)) {
        const mm = toCanonicalMm(v, unit);
        const back = fromCanonicalMm(mm, unit);
        expect(Math.abs(toCanonicalMm(back - v, unit))).toBeLessThanOrEqual(TOL_MM);
      }
    });
  }

  it('cross-converts between display units through mm', () => {
    const mm = toCanonicalMm(2.54, 'cm');
    expect(fromCanonicalMm(mm, 'in')).toBeCloseTo(1, 12);
  });

  it('rejects non-finite values and unknown units', () => {
    expect(() => toCanonicalMm(Number.NaN, 'mm')).toThrow(RangeError);
    expect(() => toCanonicalMm(Number.POSITIVE_INFINITY, 'in')).toThrow(RangeError);
    expect(() => fromCanonicalMm(Number.NaN, 'cm')).toThrow(RangeError);
    expect(() => toCanonicalMm(1, 'yd' as UnitSystem)).toThrow(RangeError);
    expect(() => fromCanonicalMm(1, 'ft' as UnitSystem)).toThrow(RangeError);
  });
});

describe('yards, metres and world units', () => {
  it('converts known yard values', () => {
    expect(yardsToMm(1)).toBe(914.4);
    expect(mmToYards(914.4)).toBe(1);
    expect(yardsToMm(1.75)).toBeCloseTo(1600.2, 9);
    expect(mmToYards(457.2)).toBeCloseTo(0.5, 12);
  });

  it('round-trips yards within 1e-6 mm', () => {
    for (const mm of [...EDGE_VALUES_MM, ...samples(10_000, 0, 500_000)]) {
      expect(Math.abs(yardsToMm(mmToYards(mm)) - mm)).toBeLessThanOrEqual(TOL_MM);
    }
  });

  it('round-trips metres within 1e-6 mm', () => {
    expect(mmToMeters(1600)).toBe(1.6);
    for (const mm of samples(5_000, 0, 500_000)) {
      expect(Math.abs(metersToMm(mmToMeters(mm)) - mm)).toBeLessThanOrEqual(TOL_MM);
    }
  });

  it('maps 1 Three.js world unit to 100 mm and round-trips', () => {
    expect(mmToWorld(100)).toBe(1);
    expect(worldToMm(1.75)).toBe(175);
    for (const mm of samples(5_000, -5_000, 5_000)) {
      expect(Math.abs(worldToMm(mmToWorld(mm)) - mm)).toBeLessThanOrEqual(TOL_MM);
    }
  });

  it('rejects non-finite input', () => {
    expect(() => mmToYards(Number.NaN)).toThrow(RangeError);
    expect(() => yardsToMm(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    expect(() => mmToWorld(Number.NaN)).toThrow(RangeError);
  });
});

describe('toMixedFraction', () => {
  it.each([
    [1.75, 8, '1 3/4'],
    [0.125, 8, '1/8'],
    [2, 8, '2'],
    [0.5, 16, '1/2'],
    [0.625, 16, '5/8'],
    [0, 8, '0'],
    [-1.25, 8, '-1 1/4'],
    [0.9999, 8, '1'],
  ] as const)('%d at 1/%d → "%s"', (value, denom, expected) => {
    expect(formatMixedFraction(toMixedFraction(value, denom))).toBe(expected);
  });

  it('rounds up to the next step without overshooting exact values', () => {
    expect(formatMixedFraction(toMixedFraction(1.75, 8, 'up'))).toBe('1 3/4');
    expect(formatMixedFraction(toMixedFraction(1.7500000000000002, 8, 'up'))).toBe('1 3/4');
    expect(formatMixedFraction(toMixedFraction(1.76, 8, 'up'))).toBe('1 7/8');
    expect(formatMixedFraction(toMixedFraction(1.01, 8, 'up'))).toBe('1 1/8');
  });

  it('rejects bad denominators', () => {
    expect(() => toMixedFraction(1, 0)).toThrow(RangeError);
    expect(() => toMixedFraction(1, 2.5)).toThrow(RangeError);
  });
});

describe('formatDimension', () => {
  it('formats millimetres and centimetres with trimmed decimals', () => {
    expect(formatDimension(15, 'mm')).toBe('15 mm');
    expect(formatDimension(15.875, 'mm')).toBe('15.9 mm');
    expect(formatDimension(15, 'cm')).toBe('1.5 cm');
    expect(formatDimension(15.875, 'cm')).toBe('1.59 cm');
    expect(formatDimension(1143, 'cm', { decimals: 0 })).toBe('114 cm');
    expect(formatDimension(0, 'mm')).toBe('0 mm');
    expect(formatDimension(-0.01, 'mm')).toBe('0 mm');
  });

  it('formats inches as fractions to the nearest 1/16 by default', () => {
    expect(formatDimension(15.875, 'in')).toBe('5/8 in');
    expect(formatDimension(9.525, 'in')).toBe('3/8 in');
    expect(formatDimension(6.35, 'in')).toBe('1/4 in');
    expect(formatDimension(1143, 'in')).toBe('45 in');
    expect(formatDimension(41.275, 'in')).toBe('1 5/8 in');
    expect(formatDimension(-15.875, 'in')).toBe('-5/8 in');
  });

  it('supports decimal inches and custom denominators', () => {
    expect(formatDimension(15.875, 'in', { inchStyle: 'decimal' })).toBe('0.625 in');
    expect(formatDimension(15.875, 'in', { inchDenominator: 8 })).toBe('5/8 in');
    expect(formatDimension(12.7, 'in', { inchStyle: 'decimal', decimals: 1 })).toBe('0.5 in');
  });
});

describe('fabric yield', () => {
  it('computes exact yards, eighths, inches and metres', () => {
    const y = computeFabricYield(1600.2);
    expect(y.yards).toBeCloseTo(1.75, 12);
    expect(y.yardsEighths).toEqual({ sign: 1, whole: 1, numerator: 3, denominator: 4 });
    expect(y.yardsEighthsDecimal).toBe(1.75);
    expect(y.inches).toBeCloseTo(63, 9);
    expect(y.meters).toBeCloseTo(1.6002, 12);
  });

  it('defaults to an imperial readout with decimal yards, eighths and inches', () => {
    expect(formatFabricYield(yardsToMm(1.75))).toBe('1.75 yd / 1 3/4 yd (63 in)');
    expect(formatFabricYield(yardsToMm(2))).toBe('2.00 yd / 2 yd (72 in)');
    expect(formatFabricYield(yardsToMm(0.125))).toBe('0.13 yd / 1/8 yd (4 1/2 in)');
  });

  it('rounds the eighths readout up so you never buy short', () => {
    // 1.76 yd needs 1 7/8 yd of fabric.
    expect(formatFabricYield(yardsToMm(1.76))).toBe('1.76 yd / 1 7/8 yd (63 3/8 in)');
  });

  it('shows metres alongside yards when metric is preferred', () => {
    expect(formatFabricYield(1600.2, 'metric')).toBe('1.60 m · 1.75 yd / 1 3/4 yd');
    expect(formatFabricYield(0, 'metric')).toBe('0.00 m · 0.00 yd / 0 yd');
  });

  it('rejects negative or non-finite lengths', () => {
    expect(() => formatFabricYield(-1)).toThrow(RangeError);
    expect(() => computeFabricYield(Number.NaN)).toThrow(RangeError);
  });
});
