# PatternMaker

Clean-room 2D/3D garment CAD and cloth simulation studio (Vite + React +
TypeScript + Three.js, tested with Vitest).

The rules below are non-negotiable. If a change would break one, stop and ask.

## 1. Units

- The canonical internal unit is **millimetres (`mm`)**. Every stored
  coordinate, seam allowance, bolt width, grading delta and physics length is
  in mm. Never store inch or cm values in state.
- **1 Three.js world unit = 100 mm.** Convert only with `mmToWorld` /
  `worldToMm` from `src/utils/units.ts`.
- All display formatting for distances, grid rulers, seam allowances and
  fabric rolls goes through `src/utils/units.ts`, which supports the display
  units `'mm' | 'cm' | 'in'` (`UnitSystem` in `src/types/cad.ts`). Inputs are
  parsed back with `toCanonicalMm`.
- Fabric bolt length defaults to **yards (`yd`)**, shown as decimal yards and
  fractional eighths together, e.g. `1.75 yd / 1 3/4 yd` (`formatFabricYield`).
  The eighths readout rounds up so a cutting list never buys short. When metric
  is active, metres (`m`) are shown alongside the yards.
- Conversion round trips must hold within `1e-6 mm`.

## 2. Pattern drafting invariants

- **Seam parity:** paired seam edges (`SeamEdgePair`) must match in arc length
  within `1.5 mm`, after applying the pair's `easeRatio` (default `1.0`).
- **Seam allowances:** never scale a polygon from its centroid. Use true
  parallel outward offsetting (`clipper2-js` or equivalent) with mitred or
  notched corners.
- **Grainline:** every piece has `grainlineAngleDeg`: `0°` on-grain (warp),
  `90°` cross-grain (weft), `45°` true bias.
- **Triangulation:** uniform interior grid plus constrained Delaunay
  triangulation (`earcut`) at a target `particleDistanceMm` of 8 to 15 mm, with
  no sliver triangles (no interior angle under 20°).
- Sizes are graded across `XS, S, M, L, XL, XXL` via per-vertex `gradeRules`.

## 3. Simulation and rendering

- `src/engine/` is headless: it must never import React, `react-dom` or
  `three`.
- Cloth uses anisotropic XPBD: stretch stiffness varies with each edge's angle
  to the grainline (`stretchWarp` at 0°, `stretchWeft` at 90°, lower
  `shearBias` at 45° so bias cuts drape and elongate).
- **Zero hardcoded physics constants in components.** GSM, thickness,
  stiffness, damping and every shader parameter load from
  `src/data/fabrics.json`, read through `src/data/fabrics.ts`, which validates
  it.
- Fabric renders with `THREE.MeshPhysicalMaterial`, **never
  `MeshStandardMaterial`**, using `sheen`, `sheenRoughness`, procedural
  tileable weave normal/roughness maps (`plain`, `twill`, `satin`, `knit`),
  `THREE.DoubleSide`, and self-shadowing.

## 4. UI theme

A clean, high-density technical CAD workspace. No decorative or kawaii
clutter, no emojis, no sketchbook styling.

| Token | Hex | Use |
|---|---|---|
| Canvas | `#F7F2F4` | light blush-slate drafting canvas |
| Hairline | `#E4DCE0` | grid lines, panel borders |
| Ink | `#231F22` | technical text and linework |
| Active | `#E85D9E` | rose-pink selection and active highlights |

## 5. Workflow

- Build one requested phase at a time.
- Run `npm test` and fix every failure before calling a phase done.
  `npm run typecheck` must also pass.

## Layout

| Path | Purpose |
|---|---|
| `src/utils/units.ts` | unit conversion and display formatting |
| `src/types/cad.ts` | core data contracts (`PatternPiece`, `SeamEdgePair`, `FabricPreset`) |
| `src/data/fabrics.json` | fabric presets: physics and PBR parameters |
| `src/data/fabrics.ts` | typed, validated loader for the presets |
| `src/engine/` | headless geometry and simulation (no React, no Three.js); see `src/engine/README.md` |
| `src/engine/patternMath.ts` | arc length, seam parity, grain classification, seam allowance (`clipper2-ts`), meshing (`earcut` + CDT) |
| `src/engine/xpbdSolver.ts` | anisotropic XPBD cloth solver; `dressForm.ts` is its collision proxy |
