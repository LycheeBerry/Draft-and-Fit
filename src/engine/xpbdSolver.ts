/**
 * Anisotropic XPBD cloth solver (small-steps XPBD: many substeps, one
 * constraint iteration each by default).
 *
 * Units: length mm, mass kg, time s, so force is mN and stretch compliance is
 * mm/mN (= m/N). Every material number comes from src/data/fabrics.json via
 * the preset and the solver calibration; nothing physical is hardcoded here
 * except standard gravity.
 *
 * Headless: no React or three imports.
 */

import { SOLVER_CALIBRATION, getFabricPreset } from '../data/fabrics';
import type {
  FabricPhysics,
  FabricPreset,
  PatternPiece,
  SeamEdgePair,
  SolverCalibration,
} from '../types/cad';
import type { SdfCollider, Vec3Mm } from './dressForm';
import { triangulatePatternPiece, type PieceMesh } from './patternMath';

/** Standard gravity, mm/s². */
export const STANDARD_GRAVITY_MM_PER_S2 = 9806.65;

/** g/m² to kg/mm². */
const GSM_TO_KG_PER_MM2 = 1e-9;

// ---------------------------------------------------------------------------
// Material mapping
// ---------------------------------------------------------------------------

/**
 * Stretch score (0..1) of an edge at `angleFromGrainRad` to the warp. Pure
 * warp at 0, pure weft at 90°, and pure bias (shear) at 45°:
 *   b = sin²(2θ)
 *   s = (1 - b)(warp·cos²θ + weft·sin²θ) + b·bias
 */
export function anisotropicStretchScore(physics: FabricPhysics, angleFromGrainRad: number): number {
  const c = Math.cos(angleFromGrainRad);
  const s = Math.sin(angleFromGrainRad);
  const s2 = Math.sin(2 * angleFromGrainRad);
  const b = s2 * s2;
  const axial = physics.stretchWarp * c * c + physics.stretchWeft * s * s;
  return (1 - b) * axial + b * physics.shearBias;
}

/** Log-linear map from a stretch score to edge compliance (m/N). */
export function stretchComplianceFromScore(score: number, cal: SolverCalibration): number {
  const s = Math.min(1, Math.max(0, score));
  const lnSoft = Math.log(cal.stretchComplianceSoft);
  const lnRigid = Math.log(cal.stretchComplianceRigid);
  return Math.exp(lnSoft + s * (lnRigid - lnSoft));
}

/** Seam stitch compliance on a given tick (log-linear ramp, then constant). */
export function seamComplianceAtTick(tick: number, cal: SolverCalibration): number {
  const f = Math.min(1, Math.max(0, tick / cal.seamRampTicks));
  const lnStart = Math.log(cal.seamComplianceStart);
  const lnEnd = Math.log(cal.seamComplianceEnd);
  return Math.exp(lnStart + f * (lnEnd - lnStart));
}

// ---------------------------------------------------------------------------
// Dihedral angle
// ---------------------------------------------------------------------------

/**
 * Signed dihedral angle of the hinge with edge (i3, i4) and wing tips i1, i2
 * (Bridson et al. 2003 bending modes), plus its gradient written to
 * grad[0..11] (x1, x2, x3, x4). Returns NaN for degenerate hinges.
 */
export function dihedralAngleAndGradient(
  P: Float64Array,
  i1: number,
  i2: number,
  i3: number,
  i4: number,
  grad: Float64Array,
): number {
  const x1x = P[3 * i1]!, x1y = P[3 * i1 + 1]!, x1z = P[3 * i1 + 2]!;
  const x2x = P[3 * i2]!, x2y = P[3 * i2 + 1]!, x2z = P[3 * i2 + 2]!;
  const x3x = P[3 * i3]!, x3y = P[3 * i3 + 1]!, x3z = P[3 * i3 + 2]!;
  const x4x = P[3 * i4]!, x4y = P[3 * i4 + 1]!, x4z = P[3 * i4 + 2]!;
  const ex = x4x - x3x, ey = x4y - x3y, ez = x4z - x3z;
  const elen = Math.hypot(ex, ey, ez);
  if (elen < 1e-9) return NaN;
  // n1 = (x1 - x3) x (x1 - x4)
  const a1x = x1x - x3x, a1y = x1y - x3y, a1z = x1z - x3z;
  const b1x = x1x - x4x, b1y = x1y - x4y, b1z = x1z - x4z;
  const n1x = a1y * b1z - a1z * b1y;
  const n1y = a1z * b1x - a1x * b1z;
  const n1z = a1x * b1y - a1y * b1x;
  // n2 = (x2 - x4) x (x2 - x3)
  const a2x = x2x - x4x, a2y = x2y - x4y, a2z = x2z - x4z;
  const b2x = x2x - x3x, b2y = x2y - x3y, b2z = x2z - x3z;
  const n2x = a2y * b2z - a2z * b2y;
  const n2y = a2z * b2x - a2x * b2z;
  const n2z = a2x * b2y - a2y * b2x;
  const n1sq = n1x * n1x + n1y * n1y + n1z * n1z;
  const n2sq = n2x * n2x + n2y * n2y + n2z * n2z;
  if (n1sq < 1e-12 || n2sq < 1e-12) return NaN;
  const cx = n1y * n2z - n1z * n2y;
  const cy = n1z * n2x - n1x * n2z;
  const cz = n1x * n2y - n1y * n2x;
  const sin = (cx * ex + cy * ey + cz * ez) / elen;
  const cos = n1x * n2x + n1y * n2y + n1z * n2z;
  const theta = Math.atan2(sin, cos);

  const f1 = elen / n1sq;
  const f2 = elen / n2sq;
  // u1, u2: wing tips.
  grad[0] = f1 * n1x; grad[1] = f1 * n1y; grad[2] = f1 * n1z;
  grad[3] = f2 * n2x; grad[4] = f2 * n2y; grad[5] = f2 * n2z;
  // u3: edge start.
  const d14 = (b1x * ex + b1y * ey + b1z * ez) / elen;
  const d24 = (a2x * ex + a2y * ey + a2z * ez) / elen;
  grad[6] = (d14 * n1x) / n1sq + (d24 * n2x) / n2sq;
  grad[7] = (d14 * n1y) / n1sq + (d24 * n2y) / n2sq;
  grad[8] = (d14 * n1z) / n1sq + (d24 * n2z) / n2sq;
  // u4: edge end.
  const d13 = (a1x * ex + a1y * ey + a1z * ez) / elen;
  const d23 = (b2x * ex + b2y * ey + b2z * ez) / elen;
  grad[9] = -(d13 * n1x) / n1sq - (d23 * n2x) / n2sq;
  grad[10] = -(d13 * n1y) / n1sq - (d23 * n2y) / n2sq;
  grad[11] = -(d13 * n1z) / n1sq - (d23 * n2z) / n2sq;
  // Bridson's modes are the gradient of -theta under this sign convention.
  for (let k = 0; k < 12; k++) grad[k] = -grad[k]!;
  return theta;
}

// ---------------------------------------------------------------------------
// Setup types
// ---------------------------------------------------------------------------

/** Maps a piece's 2D drafting coordinates onto a plane in world mm. */
export interface PiecePlacement {
  /** World position of the piece's (0, 0). */
  originMm: Vec3Mm;
  /** World direction of the piece's +x (unit length). */
  uAxis: Vec3Mm;
  /** World direction of the piece's +y (unit length). */
  vAxis: Vec3Mm;
}

export interface ClothPieceInput {
  piece: PatternPiece;
  placement: PiecePlacement;
  /** Prebuilt mesh; otherwise the piece is triangulated. */
  mesh?: PieceMesh;
  /** Local mesh vertex indices held fixed in space. */
  pinnedVertices?: readonly number[];
}

export interface ClothSimOptions {
  pieces: readonly ClothPieceInput[];
  seams?: readonly SeamEdgePair[];
  collider?: SdfCollider | null;
  /** Defaults to standard gravity along -y. */
  gravityMmPerS2?: Vec3Mm;
  particleDistanceMm?: number;
  calibration?: SolverCalibration;
  resolveFabric?: (fabricId: string) => FabricPreset;
  /** Constraint iterations per substep (small-steps XPBD uses 1). */
  iterations?: number;
}

export interface SimPieceInfo {
  pieceId: string;
  mesh: PieceMesh;
  /** First global particle index of this piece. */
  offset: number;
  fabric: FabricPreset;
}

interface SeamSample {
  vertex: number;
  s: number;
}

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

export class XpbdClothSolver {
  readonly particleCount: number;
  /** Current positions, xyz interleaved, mm. */
  readonly positions: Float64Array;
  readonly velocities: Float64Array;
  readonly pieces: readonly SimPieceInfo[];
  /** All triangles, global indices. */
  readonly triangles: Uint32Array;
  readonly restAreaMm2: number;

  private readonly predicted: Float64Array;
  private readonly invMass: Float64Array;
  private readonly dampingRate: Float64Array;

  // Stretch constraints.
  private readonly eA: Uint32Array;
  private readonly eB: Uint32Array;
  private readonly eRest: Float64Array;
  private readonly eCompliance: Float64Array;
  private readonly eLambda: Float64Array;

  // Bending hinges: wing1, wing2, edge start, edge end.
  private readonly hIdx: Uint32Array;
  private readonly hRest: Float64Array;
  private readonly hCompliance: Float64Array;
  private readonly hLambda: Float64Array;

  // Seam stitches: vertex A pulled onto lerp(B0, B1, w).
  private readonly sA: Uint32Array;
  private readonly sB0: Uint32Array;
  private readonly sB1: Uint32Array;
  private readonly sW: Float64Array;
  private readonly sLambda: Float64Array;
  private readonly seamCount: number;

  private readonly gravity: Vec3Mm;
  private readonly collider: SdfCollider | null;
  private readonly cal: SolverCalibration;
  private readonly iterations: number;
  private readonly contactMargin: Float64Array;
  private readonly grad = new Float64Array(12);
  private readonly normal = new Float64Array(3);
  private tickCount = 0;

  constructor(options: ClothSimOptions) {
    const cal = options.calibration ?? SOLVER_CALIBRATION;
    const resolve = options.resolveFabric ?? getFabricPreset;
    this.cal = cal;
    this.iterations = Math.max(1, Math.floor(options.iterations ?? 1));
    this.gravity = options.gravityMmPerS2 ?? { x: 0, y: -STANDARD_GRAVITY_MM_PER_S2, z: 0 };
    this.collider = options.collider ?? null;

    const pieces: SimPieceInfo[] = [];
    let total = 0;
    for (const input of options.pieces) {
      const mesh = input.mesh ?? triangulatePatternPiece(input.piece, options.particleDistanceMm);
      pieces.push({ pieceId: input.piece.id, mesh, offset: total, fabric: resolve(input.piece.fabricId) });
      total += mesh.vertexCount;
    }
    this.pieces = pieces;
    this.particleCount = total;
    this.positions = new Float64Array(3 * total);
    this.predicted = new Float64Array(3 * total);
    this.velocities = new Float64Array(3 * total);
    const mass = new Float64Array(total);
    this.invMass = new Float64Array(total);
    this.dampingRate = new Float64Array(total);
    this.contactMargin = new Float64Array(total);

    const tris: number[] = [];
    const eA: number[] = [];
    const eB: number[] = [];
    const eRest: number[] = [];
    const eComp: number[] = [];
    const hIdx: number[] = [];
    const hRest: number[] = [];
    const hComp: number[] = [];
    let restArea = 0;

    options.pieces.forEach((input, pi) => {
      const info = pieces[pi]!;
      const { mesh, offset, fabric } = info;
      const P2 = mesh.positions;
      const { originMm: o, uAxis: u, vAxis: v } = input.placement;
      for (let i = 0; i < mesh.vertexCount; i++) {
        const px = P2[2 * i]!;
        const py = P2[2 * i + 1]!;
        const g = offset + i;
        this.positions[3 * g] = o.x + px * u.x + py * v.x;
        this.positions[3 * g + 1] = o.y + px * u.y + py * v.y;
        this.positions[3 * g + 2] = o.z + px * u.z + py * v.z;
        this.dampingRate[g] = fabric.physics.damping * cal.dampingRateMaxPerS;
        this.contactMargin[g] = fabric.thicknessMm / 2 + cal.collisionContactOffsetMm;
      }

      // Lumped mass from triangle area and GSM; collect edges and hinges.
      const surfaceDensity = fabric.gsm * GSM_TO_KG_PER_MM2;
      const T = mesh.triangles;
      const triArea: number[] = [];
      const edgeTris = new Map<number, number[]>();
      const K = mesh.vertexCount + 1;
      for (let t = 0; t < T.length; t += 3) {
        const a = T[t]!;
        const b = T[t + 1]!;
        const c = T[t + 2]!;
        const area =
          ((P2[2 * b]! - P2[2 * a]!) * (P2[2 * c + 1]! - P2[2 * a + 1]!) -
            (P2[2 * b + 1]! - P2[2 * a + 1]!) * (P2[2 * c]! - P2[2 * a]!)) /
          2;
        triArea.push(Math.abs(area));
        restArea += Math.abs(area);
        const m3 = (Math.abs(area) * surfaceDensity) / 3;
        mass[offset + a]! += m3;
        mass[offset + b]! += m3;
        mass[offset + c]! += m3;
        tris.push(offset + a, offset + b, offset + c);
        for (const [p, q] of [[a, b], [b, c], [c, a]] as const) {
          const k = Math.min(p, q) * K + Math.max(p, q);
          const list = edgeTris.get(k);
          if (list) list.push(t / 3);
          else edgeTris.set(k, [t / 3]);
        }
      }

      const grain = (mesh.grainlineAngleDeg * Math.PI) / 180;
      const bendRigidity = fabric.physics.bendStiffness * cal.bendRigidityMaxMilliNewtonMm;
      for (const [k, list] of edgeTris) {
        const a = Math.floor(k / K);
        const b = k % K;
        const dx = P2[2 * b]! - P2[2 * a]!;
        const dy = P2[2 * b + 1]! - P2[2 * a + 1]!;
        const len = Math.hypot(dx, dy);
        const angle = Math.atan2(dy, dx) - grain;
        eA.push(offset + a);
        eB.push(offset + b);
        eRest.push(len);
        eComp.push(stretchComplianceFromScore(anisotropicStretchScore(fabric.physics, angle), cal));

        if (list.length === 2 && bendRigidity > 0) {
          const t1 = list[0]!;
          const t2 = list[1]!;
          const wing = (t: number): number => {
            for (let j = 0; j < 3; j++) {
              const vtx = T[3 * t + j]!;
              if (vtx !== a && vtx !== b) return vtx;
            }
            return -1;
          };
          const w1 = wing(t1);
          const w2 = wing(t2);
          // Orient the hinge edge so it runs a->b inside triangle t1.
          let s = a;
          let e = b;
          for (let j = 0; j < 3; j++) {
            if (T[3 * t1 + j] === b && T[3 * t1 + ((j + 1) % 3)] === a) {
              s = b;
              e = a;
            }
          }
          const stiffness = (bendRigidity * 3 * len * len) / (triArea[t1]! + triArea[t2]!);
          hIdx.push(offset + w1, offset + w2, offset + s, offset + e);
          hRest.push(0); // Fabric rests flat.
          hComp.push(1 / stiffness);
        }
      }

      for (const local of input.pinnedVertices ?? []) {
        if (local < 0 || local >= mesh.vertexCount) {
          throw new RangeError(`Pinned vertex ${local} is outside piece "${info.pieceId}"`);
        }
      }
    });

    for (let i = 0; i < total; i++) this.invMass[i] = mass[i]! > 0 ? 1 / mass[i]! : 0;
    options.pieces.forEach((input, pi) => {
      for (const local of input.pinnedVertices ?? []) this.invMass[pieces[pi]!.offset + local] = 0;
    });

    this.triangles = Uint32Array.from(tris);
    this.restAreaMm2 = restArea;
    this.eA = Uint32Array.from(eA);
    this.eB = Uint32Array.from(eB);
    this.eRest = Float64Array.from(eRest);
    this.eCompliance = Float64Array.from(eComp);
    this.eLambda = new Float64Array(eA.length);
    this.hIdx = Uint32Array.from(hIdx);
    this.hRest = Float64Array.from(hRest);
    this.hCompliance = Float64Array.from(hComp);
    this.hLambda = new Float64Array(hRest.length);

    // Seam stitches, sampled in both directions so every boundary particle
    // on either side is pulled onto the opposite edge.
    const sA: number[] = [];
    const sB0: number[] = [];
    const sB1: number[] = [];
    const sW: number[] = [];
    for (const seam of options.seams ?? []) {
      const ia = options.pieces.findIndex((p) => p.piece.id === seam.pieceAId);
      const ib = options.pieces.findIndex((p) => p.piece.id === seam.pieceBId);
      if (ia < 0 || ib < 0) throw new Error(`Seam "${seam.id}" references a piece not in the sim`);
      const A = this.runSamples(pieces[ia]!, options.pieces[ia]!.piece, seam.edgeAIndices);
      const B = this.runSamples(pieces[ib]!, options.pieces[ib]!.piece, seam.edgeBIndices);
      for (const [from, to] of [[A, B], [B, A]] as const) {
        for (const smp of from) {
          const [b0, b1, w] = interpolateRun(to, smp.s);
          sA.push(smp.vertex);
          sB0.push(b0);
          sB1.push(b1);
          sW.push(w);
        }
      }
    }
    this.sA = Uint32Array.from(sA);
    this.sB0 = Uint32Array.from(sB0);
    this.sB1 = Uint32Array.from(sB1);
    this.sW = Float64Array.from(sW);
    this.sLambda = new Float64Array(sA.length);
    this.seamCount = sA.length;

    // Resolve any starting overlap with the collider in place, so the first
    // tick does not turn a deep push-out into launch velocity.
    if (this.collider) {
      this.predicted.set(this.positions);
      this.solveCollisions();
      this.positions.set(this.predicted);
    }
  }

  /** Boundary particles along a seam run with normalised arc position s. */
  private runSamples(info: SimPieceInfo, piece: PatternPiece, run: readonly number[]): SeamSample[] {
    const mesh = info.mesh;
    const n = piece.boundary.length;
    const corner = new Int32Array(n).fill(-1);
    const segVerts: number[][] = Array.from({ length: n }, () => []);
    for (let i = 0; i < mesh.boundaryCount; i++) {
      const seg = mesh.boundarySegment[i]!;
      if (mesh.boundaryFraction[i] === 0) corner[seg] = i;
      else segVerts[seg]!.push(i);
    }
    const out: { vertex: number; arc: number }[] = [];
    let total = 0;
    for (let j = 0; j + 1 < run.length; j++) {
      const a = run[j]!;
      const b = run[j + 1]!;
      out.push({ vertex: corner[a]!, arc: total });
      if (b === (a + 1) % n) {
        const len = mesh.segmentLengthsMm[a]!;
        for (const v of segVerts[a]!) out.push({ vertex: v, arc: total + mesh.boundaryFraction[v]! * len });
        total += len;
      } else if (a === (b + 1) % n) {
        const len = mesh.segmentLengthsMm[b]!;
        const list = segVerts[b]!;
        for (let k = list.length - 1; k >= 0; k--) {
          const v = list[k]!;
          out.push({ vertex: v, arc: total + (1 - mesh.boundaryFraction[v]!) * len });
        }
        total += len;
      } else {
        throw new RangeError(`Seam run on "${piece.id}" has non-adjacent vertices ${a}, ${b}`);
      }
    }
    out.push({ vertex: corner[run[run.length - 1]!]!, arc: total });
    if (out.some((o) => o.vertex < 0)) throw new Error(`Seam run on "${piece.id}" lost a corner`);
    return out.map((o) => ({ vertex: info.offset + o.vertex, s: total > 0 ? o.arc / total : 0 }));
  }

  get ticks(): number {
    return this.tickCount;
  }

  /** Inverse mass of a global particle (0 = pinned). */
  inverseMass(i: number): number {
    return this.invMass[i]!;
  }

  /** Advances one tick (1 / tickRateHz seconds) in `substepsPerTick` substeps. */
  tick(): void {
    const cal = this.cal;
    const substeps = cal.substepsPerTick;
    const h = 1 / (cal.tickRateHz * substeps);
    const seamCompliance = seamComplianceAtTick(this.tickCount, cal);
    for (let s = 0; s < substeps; s++) this.substep(h, seamCompliance);
    this.tickCount++;
  }

  run(ticks: number): void {
    for (let i = 0; i < ticks; i++) this.tick();
  }

  private substep(h: number, seamCompliance: number): void {
    const X = this.positions;
    const P = this.predicted;
    const V = this.velocities;
    const W = this.invMass;
    const g = this.gravity;
    for (let i = 0; i < this.particleCount; i++) {
      const k = 3 * i;
      if (W[i] === 0) {
        V[k] = V[k + 1] = V[k + 2] = 0;
        P[k] = X[k]!;
        P[k + 1] = X[k + 1]!;
        P[k + 2] = X[k + 2]!;
        continue;
      }
      const decay = Math.exp(-this.dampingRate[i]! * h);
      V[k] = (V[k]! + g.x * h) * decay;
      V[k + 1] = (V[k + 1]! + g.y * h) * decay;
      V[k + 2] = (V[k + 2]! + g.z * h) * decay;
      P[k] = X[k]! + V[k]! * h;
      P[k + 1] = X[k + 1]! + V[k + 1]! * h;
      P[k + 2] = X[k + 2]! + V[k + 2]! * h;
    }
    this.eLambda.fill(0);
    this.hLambda.fill(0);
    this.sLambda.fill(0);
    const h2 = h * h;
    for (let it = 0; it < this.iterations; it++) {
      this.solveStretch(h2);
      this.solveBending(h2);
      this.solveSeams(h2, seamCompliance);
    }
    this.solveCollisions();
    for (let k = 0; k < 3 * this.particleCount; k++) {
      V[k] = (P[k]! - X[k]!) / h;
      X[k] = P[k]!;
    }
  }

  private solveStretch(h2: number): void {
    const P = this.predicted;
    const W = this.invMass;
    for (let c = 0; c < this.eRest.length; c++) {
      const a = this.eA[c]!;
      const b = this.eB[c]!;
      const wa = W[a]!;
      const wb = W[b]!;
      const wsum = wa + wb;
      if (wsum === 0) continue;
      const dx = P[3 * a]! - P[3 * b]!;
      const dy = P[3 * a + 1]! - P[3 * b + 1]!;
      const dz = P[3 * a + 2]! - P[3 * b + 2]!;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-12) continue;
      const C = len - this.eRest[c]!;
      const alpha = this.eCompliance[c]! / h2;
      const dl = (-C - alpha * this.eLambda[c]!) / (wsum + alpha);
      this.eLambda[c]! += dl;
      const nx = dx / len;
      const ny = dy / len;
      const nz = dz / len;
      P[3 * a]! += wa * dl * nx;
      P[3 * a + 1]! += wa * dl * ny;
      P[3 * a + 2]! += wa * dl * nz;
      P[3 * b]! -= wb * dl * nx;
      P[3 * b + 1]! -= wb * dl * ny;
      P[3 * b + 2]! -= wb * dl * nz;
    }
  }

  private solveBending(h2: number): void {
    const P = this.predicted;
    const W = this.invMass;
    const G = this.grad;
    const H = this.hIdx;
    for (let c = 0; c < this.hRest.length; c++) {
      const i1 = H[4 * c]!;
      const i2 = H[4 * c + 1]!;
      const i3 = H[4 * c + 2]!;
      const i4 = H[4 * c + 3]!;
      const theta = dihedralAngleAndGradient(P, i1, i2, i3, i4, G);
      if (!Number.isFinite(theta)) continue;
      const idx = [i1, i2, i3, i4];
      let denom = 0;
      for (let j = 0; j < 4; j++) {
        const gx = G[3 * j]!;
        const gy = G[3 * j + 1]!;
        const gz = G[3 * j + 2]!;
        denom += W[idx[j]!]! * (gx * gx + gy * gy + gz * gz);
      }
      const alpha = this.hCompliance[c]! / h2;
      if (denom + alpha < 1e-20) continue;
      const C = theta - this.hRest[c]!;
      const dl = (-C - alpha * this.hLambda[c]!) / (denom + alpha);
      this.hLambda[c]! += dl;
      for (let j = 0; j < 4; j++) {
        const v = idx[j]!;
        const w = W[v]!;
        if (w === 0) continue;
        P[3 * v]! += w * dl * G[3 * j]!;
        P[3 * v + 1]! += w * dl * G[3 * j + 1]!;
        P[3 * v + 2]! += w * dl * G[3 * j + 2]!;
      }
    }
  }

  private solveSeams(h2: number, compliance: number): void {
    const P = this.predicted;
    const W = this.invMass;
    const alpha = compliance / h2;
    for (let c = 0; c < this.seamCount; c++) {
      const a = this.sA[c]!;
      const b0 = this.sB0[c]!;
      const b1 = this.sB1[c]!;
      const t = this.sW[c]!;
      const tx = (1 - t) * P[3 * b0]! + t * P[3 * b1]!;
      const ty = (1 - t) * P[3 * b0 + 1]! + t * P[3 * b1 + 1]!;
      const tz = (1 - t) * P[3 * b0 + 2]! + t * P[3 * b1 + 2]!;
      const dx = P[3 * a]! - tx;
      const dy = P[3 * a + 1]! - ty;
      const dz = P[3 * a + 2]! - tz;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-9) continue;
      const wa = W[a]!;
      const w0 = W[b0]! * (1 - t) * (1 - t);
      const w1 = b1 === b0 ? 0 : W[b1]! * t * t;
      const denom = wa + w0 + w1 + alpha;
      if (denom === 0) continue;
      const dl = (-len - alpha * this.sLambda[c]!) / denom;
      this.sLambda[c]! += dl;
      const nx = dx / len;
      const ny = dy / len;
      const nz = dz / len;
      P[3 * a]! += wa * dl * nx;
      P[3 * a + 1]! += wa * dl * ny;
      P[3 * a + 2]! += wa * dl * nz;
      const k0 = -W[b0]! * (1 - t) * dl;
      P[3 * b0]! += k0 * nx;
      P[3 * b0 + 1]! += k0 * ny;
      P[3 * b0 + 2]! += k0 * nz;
      if (b1 !== b0) {
        const k1 = -W[b1]! * t * dl;
        P[3 * b1]! += k1 * nx;
        P[3 * b1 + 1]! += k1 * ny;
        P[3 * b1 + 2]! += k1 * nz;
      }
    }
  }

  /** Projects particles out of the collider with Coulomb position friction. */
  private solveCollisions(): void {
    const col = this.collider;
    if (!col) return;
    const P = this.predicted;
    const X = this.positions;
    const N = this.normal;
    const mu = this.cal.collisionFriction;
    for (let i = 0; i < this.particleCount; i++) {
      if (this.invMass[i] === 0) continue;
      const k = 3 * i;
      const d = col.signedDistance(P[k]!, P[k + 1]!, P[k + 2]!, N) - this.contactMargin[i]!;
      if (d >= 0) continue;
      const depth = -d;
      P[k]! += depth * N[0]!;
      P[k + 1]! += depth * N[1]!;
      P[k + 2]! += depth * N[2]!;
      // Tangential displacement over this substep.
      const mx = P[k]! - X[k]!;
      const my = P[k + 1]! - X[k + 1]!;
      const mz = P[k + 2]! - X[k + 2]!;
      const mn = mx * N[0]! + my * N[1]! + mz * N[2]!;
      const tx = mx - mn * N[0]!;
      const ty = my - mn * N[1]!;
      const tz = mz - mn * N[2]!;
      const tl = Math.hypot(tx, ty, tz);
      if (tl < 1e-12) continue;
      const scale = tl <= mu * depth ? 1 : (mu * depth) / tl;
      P[k]! -= tx * scale;
      P[k + 1]! -= ty * scale;
      P[k + 2]! -= tz * scale;
    }
  }

  // -------------------------------------------------------------------------
  // Diagnostics
  // -------------------------------------------------------------------------

  /** Total current surface area of all pieces, mm². */
  totalAreaMm2(): number {
    const X = this.positions;
    const T = this.triangles;
    let sum = 0;
    for (let t = 0; t < T.length; t += 3) {
      const a = 3 * T[t]!;
      const b = 3 * T[t + 1]!;
      const c = 3 * T[t + 2]!;
      const ux = X[b]! - X[a]!, uy = X[b + 1]! - X[a + 1]!, uz = X[b + 2]! - X[a + 2]!;
      const vx = X[c]! - X[a]!, vy = X[c + 1]! - X[a + 1]!, vz = X[c + 2]! - X[a + 2]!;
      sum += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    }
    return sum;
  }

  /** Largest and mean distance between stitched seam points, mm. */
  seamGapMm(): { maxMm: number; meanMm: number } {
    const X = this.positions;
    let max = 0;
    let sum = 0;
    for (let c = 0; c < this.seamCount; c++) {
      const a = this.sA[c]!;
      const b0 = this.sB0[c]!;
      const b1 = this.sB1[c]!;
      const t = this.sW[c]!;
      const d = Math.hypot(
        X[3 * a]! - ((1 - t) * X[3 * b0]! + t * X[3 * b1]!),
        X[3 * a + 1]! - ((1 - t) * X[3 * b0 + 1]! + t * X[3 * b1 + 1]!),
        X[3 * a + 2]! - ((1 - t) * X[3 * b0 + 2]! + t * X[3 * b1 + 2]!),
      );
      max = Math.max(max, d);
      sum += d;
    }
    return { maxMm: max, meanMm: this.seamCount > 0 ? sum / this.seamCount : 0 };
  }

  hasNonFinite(): boolean {
    for (let k = 0; k < this.positions.length; k++) {
      if (!Number.isFinite(this.positions[k]!)) return true;
    }
    return false;
  }

  /** World positions of one piece's particles (a copy), xyz interleaved. */
  piecePositions(pieceId: string): Float64Array {
    const info = this.pieces.find((p) => p.pieceId === pieceId);
    if (!info) throw new Error(`Unknown piece "${pieceId}"`);
    return this.positions.slice(3 * info.offset, 3 * (info.offset + info.mesh.vertexCount));
  }

  /** Minimum signed distance from any particle to the collider, mm. */
  minColliderDistanceMm(): number {
    if (!this.collider) return Infinity;
    let min = Infinity;
    for (let i = 0; i < this.particleCount; i++) {
      const k = 3 * i;
      min = Math.min(
        min,
        this.collider.signedDistance(this.positions[k]!, this.positions[k + 1]!, this.positions[k + 2]!, this.normal),
      );
    }
    return min;
  }
}

/** Point on a sampled run at normalised arc s: [vertex0, vertex1, weight of vertex1]. */
function interpolateRun(run: readonly SeamSample[], s: number): [number, number, number] {
  for (let k = 0; k + 1 < run.length; k++) {
    const a = run[k]!;
    const b = run[k + 1]!;
    if (s <= b.s || k + 2 === run.length) {
      const span = b.s - a.s;
      const w = span > 0 ? Math.min(1, Math.max(0, (s - a.s) / span)) : 0;
      return [a.vertex, b.vertex, w];
    }
  }
  const only = run[0]!;
  return [only.vertex, only.vertex, 0];
}

/** Convenience: the standard placement of a flat piece in the x-y plane at z. */
export function planarPlacement(originMm: Vec3Mm): PiecePlacement {
  return { originMm, uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 1, z: 0 } };
}
