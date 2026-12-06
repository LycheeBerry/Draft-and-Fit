import { describe, expect, it } from 'vitest';
import { getFabricPreset, SOLVER_CALIBRATION } from '../../data/fabrics';
import { createDressFormProxy } from '../dressForm';
import { triangulatePatternPiece, validateSeamParity } from '../patternMath';
import {
  anisotropicStretchScore,
  dihedralAngleAndGradient,
  planarPlacement,
  seamComplianceAtTick,
  stretchComplianceFromScore,
  XpbdClothSolver,
} from '../xpbdSolver';
import type { PatternPiece, SeamEdgePair } from '../../types/cad';
import { centreFrontPanel, rectPiece, sideFrontPanel } from './fixtures';

const DEG = Math.PI / 180;

/** Hangs a 200 x 200 mm square from its top edge; returns its elongation, mm. */
function hangingDropMm(piece: PatternPiece, ticks: number): number {
  const mesh = triangulatePatternPiece(piece, 10);
  const pins: number[] = [];
  for (let i = 0; i < mesh.vertexCount; i++) {
    if (Math.abs(mesh.positions[2 * i + 1]! - 200) < 1e-6) pins.push(i);
  }
  const sim = new XpbdClothSolver({
    pieces: [{ piece, mesh, placement: planarPlacement({ x: 0, y: 0, z: 0 }), pinnedVertices: pins }],
  });
  sim.run(ticks);
  expect(sim.hasNonFinite()).toBe(false);
  let minY = Infinity;
  for (let i = 0; i < sim.particleCount; i++) minY = Math.min(minY, sim.positions[3 * i + 1]!);
  return 200 - minY - 200;
}

describe('material mapping', () => {
  const cotton = getFabricPreset('quilting-cotton').physics;

  it('reads warp at 0°, weft at 90° and bias at 45°', () => {
    expect(anisotropicStretchScore(cotton, 0)).toBeCloseTo(cotton.stretchWarp, 12);
    expect(anisotropicStretchScore(cotton, 90 * DEG)).toBeCloseTo(cotton.stretchWeft, 12);
    expect(anisotropicStretchScore(cotton, 45 * DEG)).toBeCloseTo(cotton.shearBias, 12);
    expect(anisotropicStretchScore(cotton, 135 * DEG)).toBeCloseTo(cotton.shearBias, 12);
    expect(anisotropicStretchScore(cotton, 180 * DEG)).toBeCloseTo(cotton.stretchWarp, 12);
  });

  it('maps higher scores to lower compliance within the calibrated range', () => {
    const cal = SOLVER_CALIBRATION;
    expect(stretchComplianceFromScore(0, cal)).toBeCloseTo(cal.stretchComplianceSoft, 12);
    expect(stretchComplianceFromScore(1, cal)).toBeCloseTo(cal.stretchComplianceRigid, 12);
    expect(stretchComplianceFromScore(0.9, cal)).toBeLessThan(stretchComplianceFromScore(0.3, cal));
  });

  it('ramps seam stitch compliance from start to end', () => {
    const cal = SOLVER_CALIBRATION;
    expect(seamComplianceAtTick(0, cal)).toBeCloseTo(cal.seamComplianceStart, 12);
    expect(seamComplianceAtTick(cal.seamRampTicks, cal)).toBeCloseTo(cal.seamComplianceEnd, 15);
    expect(seamComplianceAtTick(cal.seamRampTicks / 2, cal)).toBeLessThan(cal.seamComplianceStart);
  });
});

describe('dihedral bending gradient', () => {
  it('matches finite differences', () => {
    const P = new Float64Array([0.3, 1, 0.2, 0.1, -1, 0.5, 0, 0, 0, 1.2, 0.1, -0.1]);
    const grad = new Float64Array(12);
    const theta = dihedralAngleAndGradient(P, 0, 1, 2, 3, grad);
    const h = 1e-7;
    for (let k = 0; k < 12; k++) {
      const Q = P.slice();
      Q[k]! += h;
      const fd = (dihedralAngleAndGradient(Q, 0, 1, 2, 3, new Float64Array(12)) - theta) / h;
      expect(grad[k]!).toBeCloseTo(fd, 5);
    }
  });

  it('is zero for a flat hinge', () => {
    const P = new Float64Array([0.5, 1, 0, 0.5, -1, 0, 0, 0, 0, 1, 0, 0]);
    expect(dihedralAngleAndGradient(P, 0, 1, 2, 3, new Float64Array(12))).toBeCloseTo(0, 12);
  });
});

describe('XPBD cloth physics', () => {
  it('a 45° true-bias square elongates measurably more than an on-grain square', () => {
    const onGrain = hangingDropMm(rectPiece('on-grain', 200, 200, 0), 240);
    const bias = hangingDropMm(rectPiece('true-bias', 200, 200, 45), 240);
    expect(bias - onGrain).toBeGreaterThan(1.5);
    expect(bias).toBeGreaterThan(1.5 * onGrain);
  }, 30_000);

  it('stitches two curved bodice edges to under 0.5 mm after 150 ticks', () => {
    const front = centreFrontPanel();
    const side = sideFrontPanel();
    // Princess curve runs bottom to top on the front (1 -> 2) and on the
    // side panel (0 -> 3, which walks the CCW boundary backwards).
    const seam: SeamEdgePair = {
      id: 'princess-seam',
      pieceAId: front.id,
      edgeAIndices: [1, 2],
      pieceBId: side.id,
      edgeBIndices: [0, 3],
      easeRatio: 1,
      stitchType: 'plain',
    };
    expect(validateSeamParity(front, [1, 2], side, [0, 3]).valid).toBe(true);

    const sim = new XpbdClothSolver({
      pieces: [
        { piece: front, placement: planarPlacement({ x: 0, y: 0, z: 0 }) },
        // Pulled 40 mm sideways and 25 mm forward so the seam starts open.
        { piece: side, placement: planarPlacement({ x: 40, y: 0, z: 25 }) },
      ],
      seams: [seam],
    });
    const initial = sim.seamGapMm().maxMm;
    expect(initial).toBeGreaterThan(40);

    sim.tick();
    // The stitch ramps in: one tick must not snap the seam shut.
    expect(sim.seamGapMm().maxMm).toBeGreaterThan(0.1 * initial);
    sim.run(149);
    expect(sim.ticks).toBe(150);
    expect(sim.hasNonFinite()).toBe(false);
    expect(sim.seamGapMm().maxMm).toBeLessThan(0.5);
  }, 30_000);

  it('drapes over the dress form for 300 ticks with no NaN and < 2.5% area drift', () => {
    const panel = rectPiece('drape-panel', 400, 400, 0, 'quilting-cotton');
    const form = createDressFormProxy();
    const sim = new XpbdClothSolver({
      pieces: [
        {
          piece: panel,
          mesh: triangulatePatternPiece(panel, 12),
          // Held level 30 mm above the top of the neck, centred on the form.
          placement: {
            originMm: { x: -200, y: 640, z: -200 },
            uAxis: { x: 1, y: 0, z: 0 },
            vAxis: { x: 0, y: 0, z: 1 },
          },
        },
      ],
      collider: form,
    });
    const rest = sim.restAreaMm2;
    let worstDrift = 0;
    for (let t = 0; t < 300; t++) {
      sim.tick();
      expect(sim.hasNonFinite()).toBe(false);
      worstDrift = Math.max(worstDrift, Math.abs(sim.totalAreaMm2() / rest - 1));
    }
    expect(worstDrift).toBeLessThan(0.025);
    // It came to rest on the form instead of falling through it.
    expect(sim.minColliderDistanceMm()).toBeGreaterThan(0);
    let minY = Infinity;
    for (let i = 0; i < sim.particleCount; i++) minY = Math.min(minY, sim.positions[3 * i + 1]!);
    expect(minY).toBeGreaterThan(0);
  }, 60_000);

  it('pins hold their positions exactly', () => {
    const piece = rectPiece('pinned', 100, 100, 0);
    const mesh = triangulatePatternPiece(piece, 10);
    const sim = new XpbdClothSolver({
      pieces: [{ piece, mesh, placement: planarPlacement({ x: 0, y: 0, z: 0 }), pinnedVertices: [0] }],
    });
    const before = [sim.positions[0], sim.positions[1], sim.positions[2]];
    sim.run(30);
    expect([sim.positions[0], sim.positions[1], sim.positions[2]]).toEqual(before);
    expect(sim.inverseMass(0)).toBe(0);
  });
});

describe('engine is headless', () => {
  it('never imports React, react-dom or three', () => {
    const sources = import.meta.glob<string>('../*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const files = Object.keys(sources);
    expect(files.length).toBeGreaterThanOrEqual(3);
    for (const f of files) {
      const src = sources[f]!;
      expect(src, f).not.toMatch(/from\s+['"](react|react-dom|three)(\/[^'"]*)?['"]/);
    }
  });
});
