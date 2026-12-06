/**
 * Dress-form collision proxy: a union of ellipsoids and capsules evaluated as
 * a signed distance field, in mm. World frame: +y up, +z toward the viewer
 * (the front of the form), origin at the natural waist on the centre axis.
 *
 * Headless: no React or three imports.
 */

export interface Vec3Mm {
  x: number;
  y: number;
  z: number;
}

export type ColliderPrimitive =
  | { kind: 'ellipsoid'; center: Vec3Mm; radii: Vec3Mm }
  | { kind: 'capsule'; a: Vec3Mm; b: Vec3Mm; radius: number };

/** Anything the solver can project particles out of. */
export interface SdfCollider {
  /**
   * Signed distance (mm, negative inside) from (x, y, z) to the surface.
   * Writes the outward unit normal into out[0..2].
   */
  signedDistance(x: number, y: number, z: number, out: Float64Array): number;
}

function ellipsoidSdf(
  p: Extract<ColliderPrimitive, { kind: 'ellipsoid' }>,
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): number {
  const dx = x - p.center.x;
  const dy = y - p.center.y;
  const dz = z - p.center.z;
  const rx = p.radii.x;
  const ry = p.radii.y;
  const rz = p.radii.z;
  // Inigo Quilez's first-order ellipsoid distance bound, accurate near the
  // surface (where projection happens).
  const k0 = Math.hypot(dx / rx, dy / ry, dz / rz);
  const gx = dx / (rx * rx);
  const gy = dy / (ry * ry);
  const gz = dz / (rz * rz);
  const k1 = Math.hypot(gx, gy, gz);
  if (k1 < 1e-12) {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
    return -Math.min(rx, ry, rz);
  }
  out[0] = gx / k1;
  out[1] = gy / k1;
  out[2] = gz / k1;
  return (k0 * (k0 - 1)) / k1;
}

function capsuleSdf(
  p: Extract<ColliderPrimitive, { kind: 'capsule' }>,
  x: number,
  y: number,
  z: number,
  out: Float64Array,
): number {
  const ex = p.b.x - p.a.x;
  const ey = p.b.y - p.a.y;
  const ez = p.b.z - p.a.z;
  const len2 = ex * ex + ey * ey + ez * ez;
  const t =
    len2 > 0
      ? Math.min(1, Math.max(0, ((x - p.a.x) * ex + (y - p.a.y) * ey + (z - p.a.z) * ez) / len2))
      : 0;
  const nx = x - (p.a.x + t * ex);
  const ny = y - (p.a.y + t * ey);
  const nz = z - (p.a.z + t * ez);
  const d = Math.hypot(nx, ny, nz);
  if (d < 1e-12) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 1;
  } else {
    out[0] = nx / d;
    out[1] = ny / d;
    out[2] = nz / d;
  }
  return d - p.radius;
}

/** Union of primitives (min distance). */
export class CompositeSdf implements SdfCollider {
  private readonly scratch = new Float64Array(3);

  constructor(readonly primitives: readonly ColliderPrimitive[]) {}

  signedDistance(x: number, y: number, z: number, out: Float64Array): number {
    let best = Infinity;
    for (const p of this.primitives) {
      const d =
        p.kind === 'ellipsoid'
          ? ellipsoidSdf(p, x, y, z, this.scratch)
          : capsuleSdf(p, x, y, z, this.scratch);
      if (d < best) {
        best = d;
        out[0] = this.scratch[0]!;
        out[1] = this.scratch[1]!;
        out[2] = this.scratch[2]!;
      }
    }
    return best;
  }
}

/** Body measurements the proxy is sized from, mm. */
export interface DressFormMeasurements {
  bustCircumferenceMm: number;
  waistCircumferenceMm: number;
  hipCircumferenceMm: number;
  /** Waist to the shoulder line along the centre axis. */
  waistToShoulderMm: number;
  /** Shoulder tip to shoulder tip. */
  shoulderWidthMm: number;
}

/** A standard misses size-M form (ASTM D5585-style body, rounded). */
export const DEFAULT_DRESS_FORM: Readonly<DressFormMeasurements> = Object.freeze({
  bustCircumferenceMm: 920,
  waistCircumferenceMm: 740,
  hipCircumferenceMm: 1000,
  waistToShoulderMm: 430,
  shoulderWidthMm: 390,
});

/** Ramanujan's ellipse perimeter approximation. */
function ellipsePerimeter(a: number, b: number): number {
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

/** Half-width a and half-depth b = ratio * a with the given perimeter. */
function ellipseForCircumference(circumference: number, depthRatio: number): [number, number] {
  const unit = ellipsePerimeter(1, depthRatio);
  const a = circumference / unit;
  return [a, a * depthRatio];
}

/** Builds the collision proxy for a set of measurements. */
export function createDressFormProxy(
  m: DressFormMeasurements = DEFAULT_DRESS_FORM,
): CompositeSdf {
  const [bustA, bustB] = ellipseForCircumference(m.bustCircumferenceMm, 0.72);
  const [waistA, waistB] = ellipseForCircumference(m.waistCircumferenceMm, 0.72);
  const [hipA, hipB] = ellipseForCircumference(m.hipCircumferenceMm, 0.7);
  const shoulderY = m.waistToShoulderMm;
  const shoulderR = 0.13 * m.waistToShoulderMm;
  const neckR = 0.6 * shoulderR + 20;
  const halfShoulder = m.shoulderWidthMm / 2 - shoulderR;
  return new CompositeSdf([
    // Bust and rib cage.
    {
      kind: 'ellipsoid',
      center: { x: 0, y: 0.58 * shoulderY, z: 0.04 * bustB },
      radii: { x: bustA, y: 0.42 * shoulderY, z: bustB },
    },
    // Waist.
    {
      kind: 'ellipsoid',
      center: { x: 0, y: 0, z: 0 },
      radii: { x: waistA, y: 0.35 * shoulderY, z: waistB },
    },
    // Hips.
    {
      kind: 'ellipsoid',
      center: { x: 0, y: -0.45 * shoulderY, z: -0.05 * hipB },
      radii: { x: hipA, y: 0.4 * shoulderY, z: hipB },
    },
    // Shoulder line.
    {
      kind: 'capsule',
      a: { x: -halfShoulder, y: shoulderY - shoulderR, z: 0 },
      b: { x: halfShoulder, y: shoulderY - shoulderR, z: 0 },
      radius: shoulderR,
    },
    // Neck.
    {
      kind: 'capsule',
      a: { x: 0, y: shoulderY - shoulderR, z: 0 },
      b: { x: 0, y: shoulderY + 0.3 * shoulderY, z: 0 },
      radius: neckR,
    },
  ]);
}
