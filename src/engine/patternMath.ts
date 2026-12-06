/**
 * Headless 2D pattern geometry, all in canonical millimetres.
 *
 * No React, react-dom or three imports are allowed in src/engine/.
 */

import earcut from 'earcut';
import { EndType, JoinType, areaD, inflatePathsD, type PathD } from 'clipper2-ts';
import {
  DEFAULT_EASE_RATIO,
  SEAM_PARITY_TOLERANCE_MM,
  type BoundaryVertex,
  type ClosedBoundary,
  type PatternPiece,
  type SeamEdgePair,
  type Vec2Mm,
} from '../types/cad';

// ---------------------------------------------------------------------------
// Curve primitives
// ---------------------------------------------------------------------------

/** One boundary segment as a cubic Bezier (straight lines have p1 = p0, p2 = p3). */
export interface CubicSegment {
  p0: Vec2Mm;
  p1: Vec2Mm;
  p2: Vec2Mm;
  p3: Vec2Mm;
  straight: boolean;
}

function vertexAt(boundary: ClosedBoundary, i: number): BoundaryVertex {
  const n = boundary.length;
  const v = boundary[((i % n) + n) % n];
  if (!v) throw new RangeError(`Boundary vertex ${i} does not exist`);
  return v;
}

/** The segment that starts at `boundary[i]` and ends at the next vertex. */
export function boundarySegment(boundary: ClosedBoundary, i: number): CubicSegment {
  const a = vertexAt(boundary, i);
  const b = vertexAt(boundary, i + 1);
  const straight = !a.handleOut && !b.handleIn;
  return {
    p0: a.point,
    p1: a.handleOut ?? a.point,
    p2: b.handleIn ?? b.point,
    p3: b.point,
    straight,
  };
}

export function evalCubic(s: CubicSegment, t: number): Vec2Mm {
  if (s.straight) {
    return { x: s.p0.x + (s.p3.x - s.p0.x) * t, y: s.p0.y + (s.p3.y - s.p0.y) * t };
  }
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * s.p0.x + b * s.p1.x + c * s.p2.x + d * s.p3.x,
    y: a * s.p0.y + b * s.p1.y + c * s.p2.y + d * s.p3.y,
  };
}

function cubicSpeed(s: CubicSegment, t: number): number {
  if (s.straight) return Math.hypot(s.p3.x - s.p0.x, s.p3.y - s.p0.y);
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  const dx = a * (s.p1.x - s.p0.x) + b * (s.p2.x - s.p1.x) + c * (s.p3.x - s.p2.x);
  const dy = a * (s.p1.y - s.p0.y) + b * (s.p2.y - s.p1.y) + c * (s.p3.y - s.p2.y);
  return Math.hypot(dx, dy);
}

// 8-point Gauss-Legendre nodes and weights on [-1, 1].
const GL_X = [
  -0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498,
  0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363,
];
const GL_W = [
  0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362,
  0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
];

function gaussLength(s: CubicSegment, t0: number, t1: number): number {
  const half = (t1 - t0) / 2;
  const mid = (t0 + t1) / 2;
  let sum = 0;
  for (let k = 0; k < 8; k++) sum += GL_W[k]! * cubicSpeed(s, mid + half * GL_X[k]!);
  return sum * half;
}

function adaptiveLength(
  s: CubicSegment,
  t0: number,
  t1: number,
  whole: number,
  depth: number,
): number {
  const mid = (t0 + t1) / 2;
  const left = gaussLength(s, t0, mid);
  const right = gaussLength(s, mid, t1);
  if (depth >= 18 || Math.abs(left + right - whole) < 1e-10) return left + right;
  return (
    adaptiveLength(s, t0, mid, left, depth + 1) + adaptiveLength(s, mid, t1, right, depth + 1)
  );
}

/** Arc length of a cubic segment between parameters t0 and t1, mm. */
export function cubicArcLengthMm(s: CubicSegment, t0 = 0, t1 = 1): number {
  if (s.straight) {
    return Math.hypot(s.p3.x - s.p0.x, s.p3.y - s.p0.y) * Math.abs(t1 - t0);
  }
  return adaptiveLength(s, t0, t1, gaussLength(s, t0, t1), 0);
}

/** Parameter t at which the arc length from t = 0 equals `arcMm`. */
export function cubicParamAtArc(s: CubicSegment, arcMm: number, totalMm?: number): number {
  const total = totalMm ?? cubicArcLengthMm(s);
  if (arcMm <= 0) return 0;
  if (arcMm >= total) return 1;
  if (s.straight) return arcMm / total;
  let lo = 0;
  let hi = 1;
  let t = arcMm / total;
  for (let i = 0; i < 40; i++) {
    const f = cubicArcLengthMm(s, 0, t) - arcMm;
    if (Math.abs(f) < 1e-9) break;
    if (f > 0) hi = t;
    else lo = t;
    const speed = cubicSpeed(s, t);
    let next = speed > 1e-12 ? t - f / speed : (lo + hi) / 2;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    t = next;
  }
  return t;
}

// ---------------------------------------------------------------------------
// Arc length and seam parity
// ---------------------------------------------------------------------------

function isBoundaryVertexList(
  points: readonly Vec2Mm[] | readonly BoundaryVertex[],
): points is readonly BoundaryVertex[] {
  const first = points[0] as Partial<BoundaryVertex> | undefined;
  return first !== undefined && typeof first === 'object' && 'point' in first;
}

/**
 * Exact length (mm) of a polyline, or of a run of boundary vertices whose
 * segments may be cubic Beziers (integrated with adaptive Gauss-Legendre
 * quadrature). Set `closed` to include the segment back to the first point.
 */
export function computeArcLengthMm(
  points: readonly Vec2Mm[] | readonly BoundaryVertex[],
  closed = false,
): number {
  const n = points.length;
  if (n < 2) return 0;
  const segments = closed ? n : n - 1;
  let total = 0;
  if (isBoundaryVertexList(points)) {
    for (let i = 0; i < segments; i++) total += cubicArcLengthMm(boundarySegment(points, i));
    return total;
  }
  for (let i = 0; i < segments; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

/**
 * Length (mm) of a run of consecutive boundary vertex indices on a piece. The
 * run may walk forwards or backwards around the closed boundary.
 */
export function edgeRunLengthMm(piece: PatternPiece, indices: readonly number[]): number {
  const n = piece.boundary.length;
  let total = 0;
  for (let j = 0; j + 1 < indices.length; j++) {
    const a = indices[j]!;
    const b = indices[j + 1]!;
    if (b === (a + 1) % n) total += cubicArcLengthMm(boundarySegment(piece.boundary, a));
    else if (a === (b + 1) % n) total += cubicArcLengthMm(boundarySegment(piece.boundary, b));
    else {
      throw new RangeError(
        `Piece "${piece.id}": seam indices ${a} and ${b} are not adjacent boundary vertices`,
      );
    }
  }
  return total;
}

export interface SeamParityResult {
  valid: boolean;
  /** |lengthA - lengthB * easeRatio|, mm. */
  deltaMm: number;
  lengthAMm: number;
  lengthBMm: number;
}

/**
 * Checks that two seam edges match in arc length:
 *   |lengthA - lengthB * easeRatio| <= toleranceMm.
 */
export function validateSeamParity(
  pieceA: PatternPiece,
  edgeA: readonly number[],
  pieceB: PatternPiece,
  edgeB: readonly number[],
  toleranceMm: number = SEAM_PARITY_TOLERANCE_MM,
  easeRatio: number = DEFAULT_EASE_RATIO,
): SeamParityResult {
  if (!(easeRatio > 0)) throw new RangeError('easeRatio must be > 0');
  const lengthAMm = edgeRunLengthMm(pieceA, edgeA);
  const lengthBMm = edgeRunLengthMm(pieceB, edgeB);
  const deltaMm = Math.abs(lengthAMm - lengthBMm * easeRatio);
  return { valid: deltaMm <= toleranceMm, deltaMm, lengthAMm, lengthBMm };
}

/** Convenience wrapper that resolves a SeamEdgePair against its pieces. */
export function validateSeamEdgePair(
  seam: SeamEdgePair,
  pieces: readonly PatternPiece[],
  toleranceMm: number = SEAM_PARITY_TOLERANCE_MM,
): SeamParityResult {
  const a = pieces.find((p) => p.id === seam.pieceAId);
  const b = pieces.find((p) => p.id === seam.pieceBId);
  if (!a || !b) throw new Error(`Seam "${seam.id}" references a missing piece`);
  return validateSeamParity(a, seam.edgeAIndices, b, seam.edgeBIndices, toleranceMm, seam.easeRatio);
}

// ---------------------------------------------------------------------------
// Grain classification
// ---------------------------------------------------------------------------

export type GrainAlignment = 'ON_GRAIN' | 'CROSS_GRAIN' | 'TRUE_BIAS' | 'OFF_GRAIN_WARNING';

export interface GrainClassification {
  alignment: GrainAlignment;
  /** Grain direction relative to the bolt's lengthwise (warp) axis, [0, 360). */
  effectiveAngleDeg: number;
  /** The nearest reference angle (a multiple of 45°). */
  nearestReferenceDeg: number;
  /** Absolute deviation from that reference, degrees, in [0, 22.5]. */
  deviationDeg: number;
}

export const GRAIN_TOLERANCE_DEG = 2;

function normalizeDeg(a: number): number {
  const r = a % 360;
  return r < 0 ? r + 360 : r;
}

/**
 * Classifies a placed piece's grain against the bolt. The effective grain
 * angle is the piece's rotation on the marker plus its grainline angle,
 * measured from the bolt's lengthwise (warp) axis.
 *
 *   within tol of 0°/180°            -> ON_GRAIN
 *   within tol of 90°/270°           -> CROSS_GRAIN
 *   within tol of 45°/135°/225°/315° -> TRUE_BIAS
 *   otherwise                        -> OFF_GRAIN_WARNING
 */
export function classifyGrainAlignment(
  pieceRotationDeg: number,
  grainlineAngleDeg: number,
  toleranceDeg: number = GRAIN_TOLERANCE_DEG,
): GrainClassification {
  const effectiveAngleDeg = normalizeDeg(pieceRotationDeg + grainlineAngleDeg);
  const nearest = Math.round(effectiveAngleDeg / 45) * 45;
  const deviationDeg = Math.abs(effectiveAngleDeg - nearest);
  const nearestReferenceDeg = nearest % 360;
  let alignment: GrainAlignment = 'OFF_GRAIN_WARNING';
  if (deviationDeg <= toleranceDeg + 1e-9) {
    const k = nearestReferenceDeg / 45;
    if (k % 2 === 1) alignment = 'TRUE_BIAS';
    else if (k % 4 === 0) alignment = 'ON_GRAIN';
    else alignment = 'CROSS_GRAIN';
  }
  return { alignment, effectiveAngleDeg, nearestReferenceDeg, deviationDeg };
}

// ---------------------------------------------------------------------------
// Flattening and seam allowance
// ---------------------------------------------------------------------------

export function signedAreaMm2(points: readonly Vec2Mm[]): number {
  let a = 0;
  for (let i = 0, n = points.length; i < n; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % n]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Flattens a closed boundary to a polygon (no repeated closing point). Curved
 * segments are split into chords no longer than `maxChordMm`.
 */
export function flattenBoundary(boundary: ClosedBoundary, maxChordMm = 2): Vec2Mm[] {
  const out: Vec2Mm[] = [];
  for (let i = 0; i < boundary.length; i++) {
    const seg = boundarySegment(boundary, i);
    out.push({ ...seg.p0 });
    if (seg.straight) continue;
    const len = cubicArcLengthMm(seg);
    const pieces = Math.max(4, Math.ceil(len / maxChordMm));
    for (let k = 1; k < pieces; k++) {
      out.push(evalCubic(seg, cubicParamAtArc(seg, (len * k) / pieces, len)));
    }
  }
  return out;
}

/**
 * True parallel outward offset of a closed polygon by `allowanceMm`, with
 * mitred corners (Clipper2). Never a centroid scale. Corners sharper than
 * `miterLimit` (as a multiple of the allowance) are squared off, which is the
 * notched-corner treatment for very acute points. Returns a CCW polygon.
 */
export function offsetSeamAllowance(
  boundaryMm: readonly Vec2Mm[] | ClosedBoundary,
  allowanceMm: number,
  miterLimit = 4,
): Vec2Mm[] {
  if (!(allowanceMm >= 0) || !Number.isFinite(allowanceMm)) {
    throw new RangeError('allowanceMm must be a finite value >= 0');
  }
  const poly: Vec2Mm[] = isBoundaryVertexList(boundaryMm)
    ? flattenBoundary(boundaryMm)
    : boundaryMm.map((p) => ({ x: p.x, y: p.y }));
  if (poly.length < 3) throw new RangeError('A seam allowance needs at least 3 points');
  if (signedAreaMm2(poly) < 0) poly.reverse();
  if (allowanceMm === 0) return poly;

  const result = inflatePathsD([poly as PathD], allowanceMm, JoinType.Miter, EndType.Polygon, miterLimit, 6);
  let best: PathD | undefined;
  let bestArea = 0;
  for (const path of result) {
    const a = Math.abs(areaD(path));
    if (a > bestArea) {
      bestArea = a;
      best = path;
    }
  }
  if (!best) throw new Error('Seam allowance offset produced no outline');
  const out = best.map((p) => ({ x: p.x, y: p.y }));
  if (signedAreaMm2(out) < 0) out.reverse();
  return out;
}

// ---------------------------------------------------------------------------
// Triangulation
// ---------------------------------------------------------------------------

/** Triangle mesh of one pattern piece in its own 2D drafting space (mm). */
export interface PieceMesh {
  pieceId: string;
  /** Interleaved x, y rest positions, mm. */
  positions: Float64Array;
  vertexCount: number;
  /**
   * Vertices 0 .. boundaryCount-1 are the resampled boundary, in boundary
   * order; the rest are interior grid points.
   */
  boundaryCount: number;
  /** Counter-clockwise triangles, 3 indices each. */
  triangles: Uint32Array;
  /** For each boundary vertex: index of the source boundary segment. */
  boundarySegment: Uint32Array;
  /** For each boundary vertex: arc-length fraction along that segment, [0, 1). */
  boundaryFraction: Float64Array;
  /** Arc length of each source boundary segment, mm. */
  segmentLengthsMm: Float64Array;
  particleDistanceMm: number;
  grainlineAngleDeg: number;
}

export const MIN_PARTICLE_DISTANCE_MM = 8;
export const MAX_PARTICLE_DISTANCE_MM = 15;
export const MIN_TRIANGLE_ANGLE_DEG = 20;

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function inCircle(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number {
  const adx = ax - dx;
  const ady = ay - dy;
  const bdx = bx - dx;
  const bdy = by - dy;
  const cdx = cx - dx;
  const cdy = cy - dy;
  const ad = adx * adx + ady * ady;
  const bd = bdx * bdx + bdy * bdy;
  const cd = cdx * cdx + cdy * cdy;
  return (
    adx * (bdy * cd - bd * cdy) - ady * (bdx * cd - bd * cdx) + ad * (bdx * cdy - bdy * cdx)
  );
}

/** Minimal constrained triangulation with Lawson flips. */
class Cdt {
  readonly tris: number[] = [];
  private readonly edges = new Map<number, number>();
  private readonly key: number;

  constructor(
    readonly xy: number[],
    capacity: number,
    private readonly constrained: Set<number>,
  ) {
    this.key = capacity + 1;
  }

  private dk(a: number, b: number): number {
    return a * this.key + b;
  }

  isConstrained(a: number, b: number): boolean {
    return this.constrained.has(a < b ? this.dk(a, b) : this.dk(b, a));
  }

  private x(i: number): number {
    return this.xy[2 * i]!;
  }

  private y(i: number): number {
    return this.xy[2 * i + 1]!;
  }

  orientTri(a: number, b: number, c: number): number {
    return orient(this.x(a), this.y(a), this.x(b), this.y(b), this.x(c), this.y(c));
  }

  private link(t: number): void {
    const a = this.tris[3 * t]!;
    const b = this.tris[3 * t + 1]!;
    const c = this.tris[3 * t + 2]!;
    this.edges.set(this.dk(a, b), t);
    this.edges.set(this.dk(b, c), t);
    this.edges.set(this.dk(c, a), t);
  }

  private unlink(t: number): void {
    const a = this.tris[3 * t]!;
    const b = this.tris[3 * t + 1]!;
    const c = this.tris[3 * t + 2]!;
    for (const k of [this.dk(a, b), this.dk(b, c), this.dk(c, a)]) {
      if (this.edges.get(k) === t) this.edges.delete(k);
    }
  }

  add(a: number, b: number, c: number): number {
    if (this.orientTri(a, b, c) < 0) [b, c] = [c, b];
    const t = this.tris.length / 3;
    this.tris.push(a, b, c);
    this.link(t);
    return t;
  }

  set(t: number, a: number, b: number, c: number): void {
    this.unlink(t);
    this.tris[3 * t] = a;
    this.tris[3 * t + 1] = b;
    this.tris[3 * t + 2] = c;
    this.link(t);
  }

  /** Triangle containing directed edge a->b, or -1. */
  across(a: number, b: number): number {
    return this.edges.get(this.dk(a, b)) ?? -1;
  }

  private opposite(t: number, a: number, b: number): number {
    for (let k = 0; k < 3; k++) {
      const v = this.tris[3 * t + k]!;
      if (v !== a && v !== b) return v;
    }
    return -1;
  }

  /** Flips illegal edges until the queue drains. Queue holds directed edges. */
  legalize(queue: [number, number][]): number {
    let flips = 0;
    let guard = 0;
    while (queue.length > 0 && guard++ < 1_000_000) {
      const [a, b] = queue.pop()!;
      if (this.isConstrained(a, b)) continue;
      const t1 = this.across(a, b);
      const t2 = this.across(b, a);
      if (t1 < 0 || t2 < 0) continue;
      const c = this.opposite(t1, a, b);
      const d = this.opposite(t2, a, b);
      const ic = inCircle(
        this.x(a), this.y(a), this.x(b), this.y(b), this.x(c), this.y(c), this.x(d), this.y(d),
      );
      // Relative tolerance so co-circular grid points do not flip-flop.
      const ab2 = (this.x(a) - this.x(b)) ** 2 + (this.y(a) - this.y(b)) ** 2;
      if (ic <= 1e-9 * ab2 * ab2) continue;
      if (this.orientTri(a, d, c) <= 0 || this.orientTri(d, b, c) <= 0) continue;
      this.set(t1, a, d, c);
      this.set(t2, d, b, c);
      flips++;
      queue.push([a, d], [d, b], [b, c], [c, a]);
    }
    return flips;
  }

  allEdges(): [number, number][] {
    const out: [number, number][] = [];
    for (let t = 0; t < this.tris.length / 3; t++) {
      const a = this.tris[3 * t]!;
      const b = this.tris[3 * t + 1]!;
      const c = this.tris[3 * t + 2]!;
      out.push([a, b], [b, c], [c, a]);
    }
    return out;
  }

  insert(p: number): void {
    const px = this.x(p);
    const py = this.y(p);
    const n = this.tris.length / 3;
    for (let t = 0; t < n; t++) {
      const a = this.tris[3 * t]!;
      const b = this.tris[3 * t + 1]!;
      const c = this.tris[3 * t + 2]!;
      const lab = Math.hypot(this.x(b) - this.x(a), this.y(b) - this.y(a));
      const lbc = Math.hypot(this.x(c) - this.x(b), this.y(c) - this.y(b));
      const lca = Math.hypot(this.x(a) - this.x(c), this.y(a) - this.y(c));
      const o1 = orient(this.x(a), this.y(a), this.x(b), this.y(b), px, py) / lab;
      const o2 = orient(this.x(b), this.y(b), this.x(c), this.y(c), px, py) / lbc;
      const o3 = orient(this.x(c), this.y(c), this.x(a), this.y(a), px, py) / lca;
      const eps = 1e-7;
      if (o1 < -eps || o2 < -eps || o3 < -eps) continue;
      // On an edge: split the edge and its neighbour.
      const onEdge: [number, number, number] | null =
        Math.abs(o1) <= eps ? [a, b, c] : Math.abs(o2) <= eps ? [b, c, a] : Math.abs(o3) <= eps ? [c, a, b] : null;
      if (onEdge) {
        const [ea, eb, ec] = onEdge;
        const t2 = this.across(eb, ea);
        this.set(t, ea, p, ec);
        this.add(p, eb, ec);
        const queue: [number, number][] = [[eb, ec], [ec, ea]];
        if (t2 >= 0) {
          const d = this.opposite(t2, ea, eb);
          this.set(t2, eb, p, d);
          this.add(p, ea, d);
          queue.push([ea, d], [d, eb]);
        }
        this.legalize(queue);
        return;
      }
      this.set(t, a, b, p);
      this.add(b, c, p);
      this.add(c, a, p);
      this.legalize([[a, b], [b, c], [c, a]]);
      return;
    }
    // Point not inside any triangle (should not happen for pruned grid points).
  }
}

interface ResampledBoundary {
  xy: number[];
  segment: number[];
  fraction: number[];
  segmentLengths: number[];
}

function resampleBoundary(boundary: ClosedBoundary, spacingMm: number): ResampledBoundary {
  const xy: number[] = [];
  const segment: number[] = [];
  const fraction: number[] = [];
  const segmentLengths: number[] = [];
  for (let i = 0; i < boundary.length; i++) {
    const seg = boundarySegment(boundary, i);
    const len = cubicArcLengthMm(seg);
    segmentLengths.push(len);
    const parts = Math.max(1, Math.round(len / spacingMm));
    for (let k = 0; k < parts; k++) {
      const f = k / parts;
      const p = k === 0 ? seg.p0 : evalCubic(seg, cubicParamAtArc(seg, len * f, len));
      xy.push(p.x, p.y);
      segment.push(i);
      fraction.push(f);
    }
  }
  return { xy, segment, fraction, segmentLengths };
}

function pointInPolygon(xy: readonly number[], count: number, px: number, py: number): boolean {
  let inside = false;
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const xi = xy[2 * i]!;
    const yi = xy[2 * i + 1]!;
    const xj = xy[2 * j]!;
    const yj = xy[2 * j + 1]!;
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distanceToLoop(xy: readonly number[], count: number, px: number, py: number): number {
  let best = Infinity;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    const ax = xy[2 * i]!;
    const ay = xy[2 * i + 1]!;
    const bx = xy[2 * j]!;
    const by = xy[2 * j + 1]!;
    const ex = bx - ax;
    const ey = by - ay;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * ex + (py - ay) * ey) / len2)) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * ex), py - (ay + t * ey)));
  }
  return best;
}

/** Interior angles of triangle (a, b, c), degrees. */
export function triangleAnglesDeg(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): [number, number, number] {
  const ang = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number => {
    const ux = qx - px;
    const uy = qy - py;
    const vx = rx - px;
    const vy = ry - py;
    return (Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy) * 180) / Math.PI;
  };
  return [ang(ax, ay, bx, by, cx, cy), ang(bx, by, cx, cy, ax, ay), ang(cx, cy, ax, ay, bx, by)];
}

/** Smallest interior angle of every triangle in the mesh, degrees. */
export function minTriangleAngleDeg(mesh: Pick<PieceMesh, 'positions' | 'triangles'>): number {
  let min = 180;
  const P = mesh.positions;
  const T = mesh.triangles;
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t]!;
    const b = T[t + 1]!;
    const c = T[t + 2]!;
    const angles = triangleAnglesDeg(P[2 * a]!, P[2 * a + 1]!, P[2 * b]!, P[2 * b + 1]!, P[2 * c]!, P[2 * c + 1]!);
    min = Math.min(min, ...angles);
  }
  return min;
}

/**
 * Meshes a piece for simulation: the boundary is resampled at roughly
 * `particleDistanceMm`, a uniform square grid aligned to the grainline fills
 * the interior (so mesh edges run along warp, weft and true bias), and the
 * result is a constrained Delaunay triangulation (earcut seed + Lawson flips),
 * with local smoothing wherever a triangle falls under 20 degrees.
 */
export function triangulatePatternPiece(piece: PatternPiece, particleDistanceMm = 10): PieceMesh {
  if (
    !(particleDistanceMm >= MIN_PARTICLE_DISTANCE_MM && particleDistanceMm <= MAX_PARTICLE_DISTANCE_MM)
  ) {
    throw new RangeError(
      `particleDistanceMm must be between ${MIN_PARTICLE_DISTANCE_MM} and ${MAX_PARTICLE_DISTANCE_MM} mm`,
    );
  }
  if (piece.boundary.length < 3) throw new RangeError(`Piece "${piece.id}" needs 3+ vertices`);
  const d = particleDistanceMm;
  const rb = resampleBoundary(piece.boundary, d);
  const boundaryCount = rb.segment.length;

  // Interior grid aligned with the grainline.
  const g = (piece.grainlineAngleDeg * Math.PI) / 180;
  const ux = Math.cos(g);
  const uy = Math.sin(g);
  const vx = -uy;
  const vy = ux;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < boundaryCount; i++) {
    const x = rb.xy[2 * i]!;
    const y = rb.xy[2 * i + 1]!;
    const u = x * ux + y * uy;
    const v = x * vx + y * vy;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  const startU = minU + ((maxU - minU) % d) / 2;
  const startV = minV + ((maxV - minV) % d) / 2;
  const xy = rb.xy.slice();
  const keepAway = 0.65 * d;
  for (let u = startU; u <= maxU + 1e-9; u += d) {
    for (let v = startV; v <= maxV + 1e-9; v += d) {
      const x = u * ux + v * vx;
      const y = u * uy + v * vy;
      if (!pointInPolygon(rb.xy, boundaryCount, x, y)) continue;
      if (distanceToLoop(rb.xy, boundaryCount, x, y) < keepAway) continue;
      xy.push(x, y);
    }
  }
  const vertexCount = xy.length / 2;

  const constrained = new Set<number>();
  const key = vertexCount + 1;
  for (let i = 0; i < boundaryCount; i++) {
    const j = (i + 1) % boundaryCount;
    constrained.add(Math.min(i, j) * key + Math.max(i, j));
  }
  const cdt = new Cdt(xy, vertexCount, constrained);
  const seed = earcut(rb.xy);
  for (let t = 0; t < seed.length; t += 3) cdt.add(seed[t]!, seed[t + 1]!, seed[t + 2]!);
  cdt.legalize(cdt.allEdges());
  for (let p = boundaryCount; p < vertexCount; p++) cdt.insert(p);
  cdt.legalize(cdt.allEdges());

  improveQuality(cdt, xy, boundaryCount, vertexCount);

  const triangles = Uint32Array.from(cdt.tris);
  return {
    pieceId: piece.id,
    positions: Float64Array.from(xy),
    vertexCount,
    boundaryCount,
    triangles,
    boundarySegment: Uint32Array.from(rb.segment),
    boundaryFraction: Float64Array.from(rb.fraction),
    segmentLengthsMm: Float64Array.from(rb.segmentLengths),
    particleDistanceMm: d,
    grainlineAngleDeg: piece.grainlineAngleDeg,
  };
}

/** Relaxes interior vertices of sub-20° triangles toward their neighbours. */
function improveQuality(cdt: Cdt, xy: number[], boundaryCount: number, vertexCount: number): void {
  const target = MIN_TRIANGLE_ANGLE_DEG + 2;
  for (let pass = 0; pass < 30; pass++) {
    const T = cdt.tris;
    const bad = new Set<number>();
    for (let t = 0; t < T.length; t += 3) {
      const a = T[t]!;
      const b = T[t + 1]!;
      const c = T[t + 2]!;
      const angles = triangleAnglesDeg(xy[2 * a]!, xy[2 * a + 1]!, xy[2 * b]!, xy[2 * b + 1]!, xy[2 * c]!, xy[2 * c + 1]!);
      if (Math.min(...angles) < target) {
        for (const v of [a, b, c]) if (v >= boundaryCount) bad.add(v);
      }
    }
    if (bad.size === 0) return;
    const neighbours: Set<number>[] = Array.from({ length: vertexCount }, () => new Set<number>());
    const incident: number[][] = Array.from({ length: vertexCount }, () => []);
    for (let t = 0; t < T.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const v = T[t + k]!;
        incident[v]!.push(t / 3);
        neighbours[v]!.add(T[t + ((k + 1) % 3)]!);
        neighbours[v]!.add(T[t + ((k + 2) % 3)]!);
      }
    }
    for (const v of bad) {
      let sx = 0;
      let sy = 0;
      for (const n of neighbours[v]!) {
        sx += xy[2 * n]!;
        sy += xy[2 * n + 1]!;
      }
      const count = neighbours[v]!.size;
      if (count === 0) continue;
      const ox = xy[2 * v]!;
      const oy = xy[2 * v + 1]!;
      xy[2 * v] = ox + 0.6 * (sx / count - ox);
      xy[2 * v + 1] = oy + 0.6 * (sy / count - oy);
      const inverted = incident[v]!.some(
        (t) => cdt.orientTri(T[3 * t]!, T[3 * t + 1]!, T[3 * t + 2]!) <= 0,
      );
      if (inverted) {
        xy[2 * v] = ox;
        xy[2 * v + 1] = oy;
      }
    }
    cdt.legalize(cdt.allEdges());
  }
}

/** Area of each triangle in a piece mesh, mm². */
export function triangleAreasMm2(mesh: Pick<PieceMesh, 'positions' | 'triangles'>): Float64Array {
  const P = mesh.positions;
  const T = mesh.triangles;
  const out = new Float64Array(T.length / 3);
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t]!;
    const b = T[t + 1]!;
    const c = T[t + 2]!;
    out[t / 3] = orient(P[2 * a]!, P[2 * a + 1]!, P[2 * b]!, P[2 * b + 1]!, P[2 * c]!, P[2 * c + 1]!) / 2;
  }
  return out;
}
