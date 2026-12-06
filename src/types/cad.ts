/**
 * Core CAD data contracts. Every length in these types is in canonical
 * millimetres (mm) unless the field name says otherwise.
 */

/** Display units for lengths. Internal storage is always mm. */
export type UnitSystem = 'mm' | 'cm' | 'in';

/** Graded size range. */
export type SizeLabel = 'XS' | 'S' | 'M' | 'L' | 'XL' | 'XXL';

export const SIZE_LABELS: readonly SizeLabel[] = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

/** A 2D point on the drafting plane, in mm. +x right, +y up. */
export interface Vec2Mm {
  x: number;
  y: number;
}

/**
 * One vertex of a piece boundary. When `handleOut` of this vertex and
 * `handleIn` of the next vertex are both absent the segment between them is
 * straight; otherwise it is a cubic Bezier using the given control points
 * (missing handles collapse onto their anchor point).
 */
export interface BoundaryVertex {
  point: Vec2Mm;
  /** Bezier control point arriving at this vertex (absolute mm). */
  handleIn?: Vec2Mm;
  /** Bezier control point leaving this vertex (absolute mm). */
  handleOut?: Vec2Mm;
}

/**
 * Closed outline of a piece on the stitching line (no seam allowance).
 * Closure is implicit: the last vertex connects back to the first.
 * Vertices are ordered counter-clockwise.
 */
export type ClosedBoundary = readonly BoundaryVertex[];

/** A dart, folded out of the piece before stitching. */
export type Dart =
  | {
      id: string;
      kind: 'triangle';
      /** Point of the dart (where stitching ends). */
      apex: Vec2Mm;
      /** The two leg endpoints on the boundary or seamline. */
      legA: Vec2Mm;
      legB: Vec2Mm;
    }
  | {
      id: string;
      kind: 'polyline';
      /** Closed outline of a shaped/fisheye dart. */
      points: readonly Vec2Mm[];
    };

export type NotchType = 'single' | 'double' | 'triangle' | 'slit';

/** A match mark on the boundary used to align seams during sewing. */
export interface Notch {
  id: string;
  /** Index of the boundary segment that starts at `boundary[edgeIndex]`. */
  edgeIndex: number;
  /** Parametric position along that segment, 0..1. */
  t: number;
  type: NotchType;
  /** Cut depth into the seam allowance, mm. */
  depthMm: number;
}

/**
 * Per-vertex grading offsets from the base size, in mm. Array index i applies
 * to `boundary[i]`; the base size's array holds zero offsets.
 */
export interface GradeDelta {
  dxMm: number;
  dyMm: number;
}

export type GradeRules = Record<SizeLabel, GradeDelta[]>;

/**
 * Grainline angle in degrees, measured from the piece's +x axis to the warp
 * (lengthwise) thread direction.
 *   0  = on-grain (warp)
 *   90 = cross-grain (weft)
 *   45 = true bias
 */
export type GrainlineAngleDeg = number;

export interface PatternPiece {
  id: string;
  name: string;
  boundary: ClosedBoundary;
  internalDarts: Dart[];
  notches: Notch[];
  /** Parallel offset distance for the cutting line, mm. */
  seamAllowanceMm: number;
  grainlineAngleDeg: GrainlineAngleDeg;
  /** References `FabricPreset.id`. */
  fabricId: string;
  gradeRules: GradeRules;
}

export type StitchType =
  | 'plain'
  | 'french'
  | 'flat-felled'
  | 'overlock'
  | 'topstitch'
  | 'coverstitch'
  | 'zigzag';

/**
 * Two edges stitched together. Each `edge*Indices` is an ordered run of
 * consecutive boundary vertex indices on its piece; the runs are joined
 * start-to-start. Arc lengths must satisfy
 *   |lengthA - lengthB * easeRatio| <= 1.5 mm.
 */
export interface SeamEdgePair {
  id: string;
  pieceAId: string;
  edgeAIndices: number[];
  pieceBId: string;
  edgeBIndices: number[];
  /**
   * lengthA / lengthB. 1.0 = no ease. >1 eases A into a shorter B
   * (e.g. sleeve cap into armhole).
   */
  easeRatio: number;
  stitchType: StitchType;
}

export const DEFAULT_EASE_RATIO = 1.0;
export const SEAM_PARITY_TOLERANCE_MM = 1.5;

export type WeaveType = 'plain' | 'twill' | 'satin' | 'knit';

/**
 * Normalised anisotropic material parameters for the XPBD solver, each in
 * [0, 1] (1 = fully rigid / fully damped). The solver maps these to
 * compliance values; nothing physical is hardcoded outside fabrics.json.
 */
export interface FabricPhysics {
  /** Resistance to stretch along the warp (0°). */
  stretchWarp: number;
  /** Resistance to stretch along the weft (90°). */
  stretchWeft: number;
  /** Resistance to stretch on the bias (45°). Lower than warp/weft for wovens. */
  shearBias: number;
  /** Out-of-plane bending resistance. */
  bendStiffness: number;
  /** Velocity damping per step. */
  damping: number;
}

/** Inputs for THREE.MeshPhysicalMaterial plus the procedural weave map. */
export interface FabricPbrShader {
  roughness: number;
  sheen: number;
  sheenRoughness: number;
  weaveType: WeaveType;
  /** Strength of the procedural weave normal map. */
  normalScale: number;
  /** Base colour, "#RRGGBB". */
  baseColorHex: string;
}

export interface FabricPreset {
  id: string;
  name: string;
  /** Grams per square metre. */
  gsm: number;
  thicknessMm: number;
  /** Usable bolt width, mm (1143 = 45", 1371.6 = 54", 1524 = 60"). */
  boltWidthMm: number;
  physics: FabricPhysics;
  pbrShader: FabricPbrShader;
}

/**
 * Global mapping from the normalised [0, 1] fabric scores to physical XPBD
 * parameters. Lives in fabrics.json next to the presets so no solver constant
 * is hardcoded. Units: mass kg, length mm, time s, force mN, so stretch
 * compliance is mm/mN (identical to m/N).
 */
export interface SolverCalibration {
  /** Edge compliance (m/N) at a stretch score of 1. Scores map log-linearly. */
  stretchComplianceRigid: number;
  /** Edge compliance (m/N) at a stretch score of 0. */
  stretchComplianceSoft: number;
  /** Bending rigidity (mN·mm) at bendStiffness = 1. Scales linearly. */
  bendRigidityMaxMilliNewtonMm: number;
  /** Exponential velocity decay rate (1/s) at damping = 1. Scales linearly. */
  dampingRateMaxPerS: number;
  /** Seam stitch compliance (m/N) on the first tick. */
  seamComplianceStart: number;
  /** Seam stitch compliance (m/N) once the ramp completes. */
  seamComplianceEnd: number;
  /** Ticks over which stitch compliance ramps (log-linearly) start to end. */
  seamRampTicks: number;
  /** Coulomb friction coefficient against the dress-form proxy. */
  collisionFriction: number;
  /** Extra contact gap (mm) added to half the fabric thickness. */
  collisionContactOffsetMm: number;
  /** XPBD substeps per tick (small-steps XPBD, one iteration each). */
  substepsPerTick: number;
  /** Simulation ticks per second. */
  tickRateHz: number;
}
