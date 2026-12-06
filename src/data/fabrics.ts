/**
 * Typed, validated access to src/data/fabrics.json. This is the only place
 * fabric physics and shader parameters come from.
 */

import raw from './fabrics.json';
import type { FabricPreset, SolverCalibration, WeaveType } from '../types/cad';

const WEAVE_TYPES: readonly WeaveType[] = ['plain', 'twill', 'satin', 'knit'];

function inUnitRange(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

function positive(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

/** Returns a list of problems; empty when the preset is valid. */
export function validateFabricPreset(p: FabricPreset): string[] {
  const errors: string[] = [];
  const where = `fabric "${p.id}"`;
  if (!p.id) errors.push(`${where}: missing id`);
  if (!p.name) errors.push(`${where}: missing name`);
  if (!positive(p.gsm)) errors.push(`${where}: gsm must be > 0`);
  if (!positive(p.thicknessMm)) errors.push(`${where}: thicknessMm must be > 0`);
  if (!positive(p.boltWidthMm)) errors.push(`${where}: boltWidthMm must be > 0`);
  for (const [k, v] of Object.entries(p.physics)) {
    if (!inUnitRange(v)) errors.push(`${where}: physics.${k} must be in [0, 1]`);
  }
  const s = p.pbrShader;
  for (const k of ['roughness', 'sheen', 'sheenRoughness'] as const) {
    if (!inUnitRange(s[k])) errors.push(`${where}: pbrShader.${k} must be in [0, 1]`);
  }
  if (!WEAVE_TYPES.includes(s.weaveType)) {
    errors.push(`${where}: unknown weaveType "${String(s.weaveType)}"`);
  }
  if (!(typeof s.normalScale === 'number' && s.normalScale >= 0)) {
    errors.push(`${where}: pbrShader.normalScale must be >= 0`);
  }
  if (!/^#[0-9A-Fa-f]{6}$/.test(s.baseColorHex)) {
    errors.push(`${where}: pbrShader.baseColorHex must be #RRGGBB`);
  }
  return errors;
}

function load(): readonly FabricPreset[] {
  const list = (raw as unknown as { fabrics: FabricPreset[] }).fabrics;
  const errors = list.flatMap(validateFabricPreset);
  const ids = new Set<string>();
  for (const f of list) {
    if (ids.has(f.id)) errors.push(`duplicate fabric id "${f.id}"`);
    ids.add(f.id);
  }
  if (errors.length > 0) {
    throw new Error(`Invalid fabrics.json:\n${errors.join('\n')}`);
  }
  return Object.freeze(list.map((f) => Object.freeze(f)));
}

export const FABRIC_PRESETS: readonly FabricPreset[] = load();

export function getFabricPreset(id: string): FabricPreset {
  const preset = FABRIC_PRESETS.find((f) => f.id === id);
  if (!preset) throw new Error(`Unknown fabric id "${id}"`);
  return preset;
}

/** Returns a list of problems; empty when the calibration is valid. */
export function validateSolverCalibration(c: SolverCalibration): string[] {
  const errors: string[] = [];
  const keys: (keyof SolverCalibration)[] = [
    'stretchComplianceRigid',
    'stretchComplianceSoft',
    'bendRigidityMaxMilliNewtonMm',
    'dampingRateMaxPerS',
    'seamComplianceStart',
    'seamComplianceEnd',
    'seamRampTicks',
    'collisionContactOffsetMm',
    'substepsPerTick',
    'tickRateHz',
  ];
  for (const k of keys) {
    if (!positive(c[k])) errors.push(`solverCalibration.${k} must be > 0`);
  }
  if (!(c.stretchComplianceRigid < c.stretchComplianceSoft)) {
    errors.push('solverCalibration: stretchComplianceRigid must be below stretchComplianceSoft');
  }
  if (!(c.seamComplianceEnd <= c.seamComplianceStart)) {
    errors.push('solverCalibration: seamComplianceEnd must not exceed seamComplianceStart');
  }
  if (!(typeof c.collisionFriction === 'number' && c.collisionFriction >= 0)) {
    errors.push('solverCalibration.collisionFriction must be >= 0');
  }
  if (!Number.isInteger(c.substepsPerTick)) {
    errors.push('solverCalibration.substepsPerTick must be an integer');
  }
  return errors;
}

function loadCalibration(): Readonly<SolverCalibration> {
  const c = (raw as unknown as { solverCalibration: SolverCalibration }).solverCalibration;
  if (!c) throw new Error('Invalid fabrics.json: missing solverCalibration');
  const errors = validateSolverCalibration(c);
  if (errors.length > 0) throw new Error(`Invalid fabrics.json:\n${errors.join('\n')}`);
  return Object.freeze({ ...c });
}

/** Score-to-physics mapping used by the XPBD solver. */
export const SOLVER_CALIBRATION: Readonly<SolverCalibration> = loadCalibration();
