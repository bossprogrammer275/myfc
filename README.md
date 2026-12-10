# MYFC

A lightweight React + Three.js + Rapier testbed for the first football player prototype.

## Current target

One controllable player, one physical ball, and one small pitch. This phase validates player locomotion, animation blending, foot-to-ball contact, and basic ball movement. It is not yet a full match, AI, goalkeeper, multiplayer, stadium, or advanced ball-flight simulation.

## Stack

- React + TypeScript + Vite for the test application.
- Three.js for GLB rendering, FBX animation loading/retargeting, and the camera.
- Rapier 3D for the kinematic player collider and dynamic football rigid body.
- Direct Three.js rendering. No React Three Fiber or post-processing.

## Run locally

Use Node.js 22.12 or newer.

```bash
pnpm install
pnpm prepare:assets
pnpm dev
```

Open the local URL printed by Vite (normally http://localhost:5173).

`pnpm prepare:assets` extracts the player GLB and socket metadata from `NPC_Ismail_11.zip`, copies the football GLB into `public/assets`, and creates `public/assets/animations`.

## Player FBX animation pack

Place these exact filenames in `public/assets/animations/`:

| File | Runtime state | Loop |
| --- | --- | --- |
| `Idle.fbx` | Idle | Yes |
| `Walk.fbx` | Walk | Yes |
| `Jog.fbx` | Jog | Yes |
| `Run.fbx` | Run | Yes |
| `Sprint.fbx` | Sprint | Yes |
| `Dribble.fbx` | Close-control dribble | Yes |
| `Kick_Right.fbx` | Right-foot kick | No |
| `Kick_Left.fbx` | Left-foot kick | No |

The runtime loads the files one at a time, retargets them to the player skeleton, then releases each temporary FBX source scene. The GLB's embedded `Idle` and `Kick_R` clips are not used. There is no procedural leg-gait fallback.

### FBX export requirements

- Export animation-only FBX files with the complete armature/skeleton included. A mesh is optional; the animation skeleton is not.
- Use the same Mixamo-compatible source skeleton and naming convention for all eight files. The retargeter maps the common Mixamo names to this player's custom bone names.
- The left and right foot bones must be present and animated. The game reads `Socket_Ball_Foot_L` and `Socket_Ball_Foot_R` from the player GLB after each animation update.
- Walk, jog, run, sprint, and dribble must be cyclic and in-place. Do not include horizontal root travel; Rapier owns world movement. Vertical hip motion is retained.
- Kick clips must be single actions, not looping. Keep both feet visible in the animation and avoid translating the character root.
- Avoid mixing rigs or retargeting to a different skeleton between clips. If a clip fails bone-coverage or foot-bone validation, it is skipped and reported in the browser console.

The controller crossfades between locomotion states over a short blend window and carries the normalized animation phase between cycles. It also smooths playback-rate changes to reduce foot-cycle pops. Missing clips are reported in the HUD; movement falls back to the closest available locomotion clip.

## Test controls

| Input | Action |
| --- | --- |
| W A S D | Move |
| Alt | Walk slowly |
| Shift | Sprint |
| Space | Right-foot kick |
| E | Left-foot kick |
| R | Reset player and ball |

Movement accelerates and brakes instead of snapping to full speed. Player and ball transforms are interpolated between fixed 60 Hz Rapier steps before rendering, and the camera follows the interpolated player transform.

## Player rig and ball sockets

The player asset is `NPC_Ismail_11/NPC_Ismail_11.glb` inside the ZIP. It has a skinned 23-joint rig and 19 mesh groups.

Important named nodes:

- `Socket_Ball_Foot_R` under `RightFoot`
- `Socket_Ball_Foot_L` under `LeftFoot`
- `Socket_Ball_Head` under `Head`

The game reads `physics_and_sockets.json` for its coordinate system and ball radius. Socket world positions are read from the animated player rig. The head socket is reserved for a later heading action.

## Ball integration

The original `Ball Physics Test Field.html` is a reference for the earlier custom ball simulation only. Its speed presets, wind/drag model, Magnus curve, spin controls, surface presets, and goal/net test configuration are not used by the runtime.

The current test uses:

- A Rapier dynamic rigid body and sphere collider for the ball.
- A kinematic character controller for the player.
- A fixed 60 Hz physics step.
- Basic gravity, collision, friction, and restitution.
- Short impulses from the actual animated left/right foot socket positions. Dribble touches and kicks are only applied when the ball is within the foot-contact radius; the ball is never parented to the player.
- Interpolated player and ball visuals between physics steps.

World units are metres, +Y is up, and the player model faces +Z. The ball radius is read from the player's socket metadata.

## Current limitations

- The FBX files are not included yet. Until they are placed in `public/assets/animations/`, the player stays in its GLB rest pose and the HUD reports how many FBX clips loaded.
- Kick contact is based on the animated foot socket reaching the ball, not a hand-authored animation event track.
- No passing selector, tackle, jump, header, goalkeeper, or AI is implemented yet.
- The ball physics HTML is intentionally not used as the runtime engine.
