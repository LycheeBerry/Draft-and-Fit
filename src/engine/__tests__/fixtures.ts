import { SIZE_LABELS, type BoundaryVertex, type GradeRules, type PatternPiece } from '../../types/cad';

export function zeroGrades(n: number): GradeRules {
  const rules = {} as GradeRules;
  for (const s of SIZE_LABELS) rules[s] = Array.from({ length: n }, () => ({ dxMm: 0, dyMm: 0 }));
  return rules;
}

export function makePiece(
  id: string,
  boundary: BoundaryVertex[],
  grainlineAngleDeg = 0,
  fabricId = 'quilting-cotton',
): PatternPiece {
  return {
    id,
    name: id,
    boundary,
    internalDarts: [],
    notches: [],
    seamAllowanceMm: 15,
    grainlineAngleDeg,
    fabricId,
    gradeRules: zeroGrades(boundary.length),
  };
}

export function rectPiece(
  id: string,
  w: number,
  h: number,
  grainlineAngleDeg = 0,
  fabricId = 'quilting-cotton',
): PatternPiece {
  return makePiece(
    id,
    [
      { point: { x: 0, y: 0 } },
      { point: { x: w, y: 0 } },
      { point: { x: w, y: h } },
      { point: { x: 0, y: h } },
    ],
    grainlineAngleDeg,
    fabricId,
  );
}

/**
 * Centre-front bodice panel whose right edge (vertex 1 -> 2) is a curved
 * princess seam, CCW.
 */
export function centreFrontPanel(fabricId = 'quilting-cotton'): PatternPiece {
  return makePiece(
    'centre-front',
    [
      { point: { x: 0, y: 0 } },
      { point: { x: 110, y: 0 }, handleOut: { x: 150, y: 110 } },
      { point: { x: 120, y: 320 }, handleIn: { x: 70, y: 220 } },
      { point: { x: 0, y: 340 } },
    ],
    0,
    fabricId,
  );
}

/**
 * Side-front panel whose left edge carries the same princess curve, so the
 * seam lengths match exactly. CCW, so the curve runs top to bottom (3 -> 0).
 */
export function sideFrontPanel(fabricId = 'quilting-cotton'): PatternPiece {
  return makePiece(
    'side-front',
    [
      { point: { x: 110, y: 0 } },
      { point: { x: 230, y: 0 } },
      { point: { x: 220, y: 300 } },
      { point: { x: 120, y: 320 }, handleOut: { x: 70, y: 220 } },
    ].map((v, i) => (i === 0 ? { ...v, handleIn: { x: 150, y: 110 } } : v)) as BoundaryVertex[],
    0,
    fabricId,
  );
}
