# src/engine

Headless geometry and cloth-simulation code. Nothing in this folder may import
React, `react-dom`, or `three` (a test enforces this). It works purely in
canonical millimetres and is tested with Vitest in a Node environment.

| File | Purpose |
|---|---|
| `patternMath.ts` | Bezier arc length, seam parity (with `easeRatio`), grain classification, Clipper2 parallel seam allowance, grain-aligned grid + constrained Delaunay meshing |
| `dressForm.ts` | Dress-form collision proxy: ellipsoid/capsule SDF sized from bust, waist, hip and shoulder measurements |
| `xpbdSolver.ts` | Small-steps XPBD cloth: anisotropic stretch, dihedral bending, ramped seam stitching, SDF collision with friction |

## Solver units

Length mm, mass kg, time s, so force is mN and stretch compliance is mm/mN
(identical to m/N). Particle mass is triangle area times fabric `gsm`.

The fabric scores in `fabrics.json` (0 to 1) become physical values through
`solverCalibration` in the same file:

- **Stretch:** each edge's score is interpolated from its angle to the
  grainline, `s = (1 - b)(warp cos²θ + weft sin²θ) + b·bias` with
  `b = sin²(2θ)`, then mapped log-linearly between `stretchComplianceSoft`
  (score 0) and `stretchComplianceRigid` (score 1).
- **Bending:** rigidity `B = bendStiffness × bendRigidityMaxMilliNewtonMm`,
  per hinge `k = 3B|e|² / (A1 + A2)` so it is mesh-independent.
- **Damping:** velocity decays at `damping × dampingRateMaxPerS` per second.
- **Seams:** zero-rest-length stitches whose compliance ramps log-linearly from
  `seamComplianceStart` to `seamComplianceEnd` over `seamRampTicks`.

Meshes are built on a square grid aligned with the grainline, so interior
edges run exactly along warp, weft and true bias.

## Known limits

- No cloth self-collision yet.
- Pieces must not start threaded through the collider. Overlap is resolved at
  setup, but a piece pierced by the form (such as the neck through the middle
  of a panel) can be flung through it.
