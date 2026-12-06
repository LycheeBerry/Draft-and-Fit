import { describe, expect, it } from 'vitest';
import { FABRIC_PRESETS, getFabricPreset, validateFabricPreset } from '../fabrics';
import { MM_PER_INCH } from '../../utils/units';

const STANDARD_BOLT_INCHES = [45, 54, 60];

describe('fabrics.json', () => {
  it('ships the five core presets', () => {
    expect(FABRIC_PRESETS.map((f) => f.id)).toEqual([
      'silk-habotai',
      'quilting-cotton',
      'denim-12oz-raw-twill',
      'ponte-knit',
      'wool-coating-heavy',
    ]);
  });

  it('passes schema validation', () => {
    for (const f of FABRIC_PRESETS) {
      expect(validateFabricPreset(f)).toEqual([]);
    }
  });

  it('uses standard 45/54/60 inch bolt widths in mm', () => {
    for (const f of FABRIC_PRESETS) {
      const inches = f.boltWidthMm / MM_PER_INCH;
      expect(STANDARD_BOLT_INCHES.some((w) => Math.abs(w - inches) < 1e-9)).toBe(true);
    }
  });

  it('keeps presets physically distinct and ordered by weight', () => {
    const gsm = FABRIC_PRESETS.map((f) => f.gsm);
    expect(new Set(gsm).size).toBe(gsm.length);
    expect(getFabricPreset('silk-habotai').gsm).toBeLessThan(
      getFabricPreset('quilting-cotton').gsm,
    );
    expect(getFabricPreset('denim-12oz-raw-twill').gsm).toBeCloseTo(12 * 33.906, -1);
    expect(getFabricPreset('wool-coating-heavy').physics.bendStiffness).toBeGreaterThan(
      getFabricPreset('silk-habotai').physics.bendStiffness,
    );
  });

  it('gives wovens a softer bias than either straight grain', () => {
    for (const f of FABRIC_PRESETS.filter((p) => p.pbrShader.weaveType !== 'knit')) {
      expect(f.physics.shearBias).toBeLessThan(f.physics.stretchWarp);
      expect(f.physics.shearBias).toBeLessThan(f.physics.stretchWeft);
    }
  });

  it('gives the knit more cross-grain stretch than lengthwise', () => {
    const ponte = getFabricPreset('ponte-knit');
    expect(ponte.physics.stretchWeft).toBeLessThan(ponte.physics.stretchWarp);
  });

  it('reports bad presets', () => {
    const bad = {
      ...getFabricPreset('silk-habotai'),
      gsm: 0,
      physics: { ...getFabricPreset('silk-habotai').physics, damping: 2 },
    };
    expect(validateFabricPreset(bad).length).toBe(2);
    expect(() => getFabricPreset('nope')).toThrow();
  });
});

describe('solverCalibration', () => {
  it('loads and validates', async () => {
    const { SOLVER_CALIBRATION, validateSolverCalibration } = await import('../fabrics');
    expect(validateSolverCalibration(SOLVER_CALIBRATION)).toEqual([]);
    expect(SOLVER_CALIBRATION.stretchComplianceRigid).toBeLessThan(
      SOLVER_CALIBRATION.stretchComplianceSoft,
    );
  });

  it('rejects an inverted stretch range', async () => {
    const { SOLVER_CALIBRATION, validateSolverCalibration } = await import('../fabrics');
    const bad = { ...SOLVER_CALIBRATION, stretchComplianceRigid: 2 };
    expect(validateSolverCalibration(bad).length).toBeGreaterThan(0);
  });
});
