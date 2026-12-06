import { describe, expect, it } from 'vitest';
import {
  boundarySegment,
  classifyGrainAlignment,
  computeArcLengthMm,
  evalCubic,
  minTriangleAngleDeg,
  offsetSeamAllowance,
  signedAreaMm2,
  triangleAreasMm2,
  triangulatePatternPiece,
  validateSeamEdgePair,
  validateSeamParity,
} from '../patternMath';
import type { Vec2Mm } from '../../types/cad';
import { centreFrontPanel, makePiece, rectPiece, sideFrontPanel } from './fixtures';

describe('computeArcLengthMm', () => {
  it('measures an open polyline and a closed loop', () => {
    const pts: Vec2Mm[] = [
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 40 },
    ];
    expect(computeArcLengthMm(pts)).toBeCloseTo(70, 12);
    expect(computeArcLengthMm(pts, true)).toBeCloseTo(120, 12);
    expect(computeArcLengthMm([{ x: 1, y: 1 }])).toBe(0);
  });

  it('integrates a straight-line cubic exactly', () => {
    const run = [
      { point: { x: 0, y: 0 }, handleOut: { x: 10, y: 0 } },
      { point: { x: 30, y: 0 }, handleIn: { x: 20, y: 0 } },
    ];
    expect(computeArcLengthMm(run)).toBeCloseTo(30, 10);
  });

  it('matches a dense polyline for a curved Bezier seam', () => {
    const piece = centreFrontPanel();
    const seg = boundarySegment(piece.boundary, 1);
    const dense: Vec2Mm[] = [];
    for (let i = 0; i <= 20000; i++) dense.push(evalCubic(seg, i / 20000));
    const exact = computeArcLengthMm([piece.boundary[1]!, piece.boundary[2]!]);
    expect(exact).toBeGreaterThan(Math.hypot(10, 320));
    expect(exact).toBeCloseTo(computeArcLengthMm(dense), 4);
  });
});

describe('validateSeamParity', () => {
  it('accepts the matching princess seam with zero delta', () => {
    const r = validateSeamParity(centreFrontPanel(), [1, 2], sideFrontPanel(), [0, 3]);
    expect(r.valid).toBe(true);
    expect(r.deltaMm).toBeLessThan(1e-9);
  });

  it('applies the 1.5 mm tolerance', () => {
    const a = rectPiece('a', 100, 300);
    const ok = rectPiece('b', 100, 301.4);
    const bad = rectPiece('c', 100, 301.6);
    expect(validateSeamParity(a, [1, 2], ok, [1, 2]).valid).toBe(true);
    const r = validateSeamParity(a, [1, 2], bad, [1, 2]);
    expect(r.valid).toBe(false);
    expect(r.deltaMm).toBeCloseTo(1.6, 9);
  });

  it('accounts for easeRatio (sleeve cap eased into an armhole)', () => {
    const cap = rectPiece('cap', 100, 330);
    const armhole = rectPiece('armhole', 100, 300);
    expect(validateSeamParity(cap, [1, 2], armhole, [1, 2]).valid).toBe(false);
    expect(validateSeamParity(cap, [1, 2], armhole, [1, 2], 1.5, 1.1).valid).toBe(true);
    const seam = {
      id: 's',
      pieceAId: 'cap',
      edgeAIndices: [1, 2],
      pieceBId: 'armhole',
      edgeBIndices: [1, 2],
      easeRatio: 1.1,
      stitchType: 'plain' as const,
    };
    expect(validateSeamEdgePair(seam, [cap, armhole]).valid).toBe(true);
  });

  it('rejects non-adjacent seam indices', () => {
    const a = rectPiece('a', 100, 100);
    expect(() => validateSeamParity(a, [0, 2], a, [1, 2])).toThrow(RangeError);
  });
});

describe('classifyGrainAlignment', () => {
  it.each([
    [0, 0, 'ON_GRAIN'],
    [180, 0, 'ON_GRAIN'],
    [1.5, 0, 'ON_GRAIN'],
    [0, -1.9, 'ON_GRAIN'],
    [90, 0, 'CROSS_GRAIN'],
    [200, 70, 'CROSS_GRAIN'],
    [0, 45, 'TRUE_BIAS'],
    [90, 45, 'TRUE_BIAS'],
    [270, -45, 'TRUE_BIAS'],
    [315, 1, 'TRUE_BIAS'],
    [0, 10, 'OFF_GRAIN_WARNING'],
    [30, 0, 'OFF_GRAIN_WARNING'],
  ] as const)('rotation %d° + grain %d° -> %s', (rot, grain, expected) => {
    expect(classifyGrainAlignment(rot, grain).alignment).toBe(expected);
  });

  it('reports the exact deviation from the nearest reference', () => {
    const r = classifyGrainAlignment(0, 12.5);
    expect(r.alignment).toBe('OFF_GRAIN_WARNING');
    expect(r.nearestReferenceDeg).toBe(0);
    expect(r.deviationDeg).toBeCloseTo(12.5, 12);
    const b = classifyGrainAlignment(400, -10);
    expect(b.effectiveAngleDeg).toBeCloseTo(30, 12);
    expect(b.nearestReferenceDeg).toBe(45);
    expect(b.deviationDeg).toBeCloseTo(15, 12);
  });
});

describe('offsetSeamAllowance', () => {
  const square: Vec2Mm[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  function bounds(p: Vec2Mm[]) {
    return {
      minX: Math.min(...p.map((q) => q.x)),
      maxX: Math.max(...p.map((q) => q.x)),
      minY: Math.min(...p.map((q) => q.y)),
      maxY: Math.max(...p.map((q) => q.y)),
    };
  }

  it('offsets a square by exactly the allowance with mitred corners', () => {
    const out = offsetSeamAllowance(square, 10);
    expect(signedAreaMm2(out)).toBeCloseTo(120 * 120, 3);
    const b = bounds(out);
    expect(b.minX).toBeCloseTo(-10, 4);
    expect(b.maxX).toBeCloseTo(110, 4);
    expect(b.minY).toBeCloseTo(-10, 4);
    expect(b.maxY).toBeCloseTo(110, 4);
  });

  it('goes outward for clockwise input too', () => {
    const out = offsetSeamAllowance([...square].reverse(), 10);
    expect(signedAreaMm2(out)).toBeCloseTo(120 * 120, 3);
  });

  it('keeps every edge parallel at the allowance on a concave L (not a centroid scale)', () => {
    const L: Vec2Mm[] = [
      { x: 0, y: 0 },
      { x: 300, y: 0 },
      { x: 300, y: 100 },
      { x: 100, y: 100 },
      { x: 100, y: 300 },
      { x: 0, y: 300 },
    ];
    const out = offsetSeamAllowance(L, 15);
    // Inner corner moves diagonally out by 15 mm on both axes.
    expect(out.some((p) => Math.abs(p.x - 115) < 1e-4 && Math.abs(p.y - 115) < 1e-4)).toBe(true);
    const outerArea = 330 * 330 - 200 * 200;
    expect(signedAreaMm2(out)).toBeCloseTo(outerArea, 2);
  });

  it('flattens curved boundaries and returns the stitching line for 0 mm', () => {
    const piece = centreFrontPanel();
    const stitch = offsetSeamAllowance(piece.boundary, 0);
    const cut = offsetSeamAllowance(piece.boundary, 15);
    expect(signedAreaMm2(cut)).toBeGreaterThan(signedAreaMm2(stitch));
    expect(() => offsetSeamAllowance(square, -1)).toThrow(RangeError);
  });
});

describe('triangulatePatternPiece', () => {
  const pieces = [
    rectPiece('square-on-grain', 200, 200, 0),
    rectPiece('square-bias', 200, 200, 45),
    centreFrontPanel(),
    sideFrontPanel(),
    makePiece(
      'L-panel',
      [
        { point: { x: 0, y: 0 } },
        { point: { x: 300, y: 0 } },
        { point: { x: 300, y: 100 } },
        { point: { x: 100, y: 100 } },
        { point: { x: 100, y: 300 } },
        { point: { x: 0, y: 300 } },
      ],
      17,
    ),
  ];

  for (const piece of pieces) {
    for (const d of [8, 10, 15]) {
      it(`${piece.id} at ${d} mm has no sliver triangles and uniform area`, () => {
        const mesh = triangulatePatternPiece(piece, d);
        expect(minTriangleAngleDeg(mesh)).toBeGreaterThan(20);
        const areas = triangleAreasMm2(mesh);
        let mean = 0;
        for (const a of areas) {
          expect(a).toBeGreaterThan(0); // CCW, non-degenerate
          mean += a;
        }
        mean /= areas.length;
        let variance = 0;
        for (const a of areas) variance += (a - mean) ** 2;
        expect(Math.sqrt(variance / areas.length) / mean).toBeLessThan(0.35);
        // Covers the piece exactly.
        const total = areas.reduce((s, a) => s + a, 0);
        const outline: Vec2Mm[] = [];
        for (let i = 0; i < mesh.boundaryCount; i++) {
          outline.push({ x: mesh.positions[2 * i]!, y: mesh.positions[2 * i + 1]! });
        }
        expect(total).toBeCloseTo(signedAreaMm2(outline), 6);
      });
    }
  }

  it('aligns interior edges with the grainline', () => {
    const mesh = triangulatePatternPiece(rectPiece('bias', 200, 200, 45), 10);
    const T = mesh.triangles;
    const P = mesh.positions;
    let aligned = 0;
    let interior = 0;
    for (let t = 0; t < T.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = T[t + k]!;
        const b = T[t + ((k + 1) % 3)]!;
        if (a < mesh.boundaryCount || b < mesh.boundaryCount) continue;
        interior++;
        const ang = (Math.atan2(P[2 * b + 1]! - P[2 * a + 1]!, P[2 * b]! - P[2 * a]!) * 180) / Math.PI;
        const rel = (((ang - 45) % 45) + 45) % 45;
        if (rel < 1e-6 || 45 - rel < 1e-6) aligned++;
      }
    }
    expect(aligned / interior).toBeGreaterThan(0.9);
  });

  it('enforces the 8-15 mm particle distance range', () => {
    expect(() => triangulatePatternPiece(rectPiece('a', 100, 100), 5)).toThrow(RangeError);
    expect(() => triangulatePatternPiece(rectPiece('a', 100, 100), 20)).toThrow(RangeError);
  });
});
