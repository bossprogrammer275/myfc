# MYFC

A lightweight React + Three.js + Rapier football-player testbed. The current build focuses on one controllable player, one physical ball, ball possession, and validating the football animation pack.

## Run locally

Use Node.js 22.12 or newer.

```bash
pnpm install
pnpm prepare:assets
pnpm dev
```

Open the local URL printed by Vite (normally http://localhost:5173).

`pnpm prepare:assets` extracts the player GLB and socket metadata from `NPC_Ismail_11.zip`, copies the football GLB into `public/assets/ball`, and ensures the committed FBX directory exists at `public/assets/player/animations`.

**Rigging requirement:** `NPC_Ismail_11.glb` must contain a real `SkinnedMesh`, a bound armature/skeleton, and skin weights. A static OBJ converted to GLB is not animatable, even when it contains separately named mesh parts. The three ball socket nodes (`Socket_Ball_Foot_R`, `Socket_Ball_Foot_L`, and `Socket_Ball_Head`) must be parented to their corresponding animated rig bones. The runtime now reports a clear error when this requirement is not met.

## Player FBX pack

The game loads these committed assets from `public/assets/player/animations/`:

| FBX file | Engine role |
| --- | --- |
| `Offensive Idle.fbx` | Idle stance |
| `Jog Forward.fbx` | Jog |
| `Jog Forward (1).fbx` | Run and sprint |
| `Receive.fbx` | First touch / receive |
| `Soccer Spin.fbx` | Turn with ball (single available clip) |
| `Header.fbx` | Header |
| `Soccer Pass.fbx` | Right-foot pass |
| `Soccer Pass (1).fbx` | Left-foot pass |
| `Strike Foward Jog.fbx` | Right-foot shot |
| `Strike Foward Jog (1).fbx` | Left-foot shot |

The two strike-foot assignments are provisional until checked in the animation preview panel. The current pack contains one `Soccer Spin.fbx`, so it is exposed as a single `Turn with ball` action rather than pretending there are separate left/right clips. Use the preview panel to confirm its visible direction and contact pose on the player model.

The committed `NPC_Ismail_11.glb` has a 23-joint rig and skinned mesh weights. Its torso uses a `Chest` joint where Mixamo uses `Spine2`; the retarget map translates that joint name, and maps the target toe joints to Mixamo's `ToeBase` joints.

### Locomotion without separate walk/sprint files

There is no separate walk or sprint FBX in the current pack:

- Walk reuses `Jog Forward.fbx` at approximately 0.68×.
- Jog uses `Jog Forward.fbx` at its normal cycle rate.
- Run uses `Jog Forward (1).fbx`.
- Sprint uses the run clip at approximately 1.18×.
- Dribbling uses the jog clip at a slightly reduced rate while the ball is possessed.

The controller phase-matches loops and crossfades between clips. The FBX files are loaded sequentially, retargeted to the player's Mixamo-compatible skeleton, and their temporary source scenes are released after retargeting.

### Skeleton and Mixamo settings

The uploaded files contain Mixamo-style `mixamorig` skeleton tracks. The FBX clips are baked animation data; settings such as Arm Space and Overdrive are not exposed as editable runtime controls inside the FBX. Their effects are already represented by the exported keyframes. Runtime tuning is done through animation playback speed, blending, and transition timing.

Walk, jog and run clips should be cyclic and in-place. Rapier controls world movement, so horizontal root translation in a locomotion clip should be removed during export. The retargeter checks that the target skeleton and both foot bones are mapped before accepting a clip.

## Test controls

| Input | Action |
| --- | --- |
| W A S D | Move and face the input direction |
| Alt | Walk |
| Shift | Sprint |
| Space | Shoot using the nearest foot socket |
| E | Force left-foot shot |
| Q | Pass using the nearest foot socket |
| G | Force left-foot pass |
| H | Header when the ball is close to the head socket |
| K | Enable knuckleball physics for the next shot |
| T | Turn with the ball |
| R | Reset player and ball |

The on-screen Animation Visual Test panel previews idle, walk, jog, run, sprint, dribble, receive, the single turn-with-ball clip, header, both passes, and both shots. The panel also changes the ball surface physics between dry, wet, and long grass.

## Player movement and ball possession

- Rapier controls the player capsule and the ball rigid body.
- Movement accelerates and brakes instead of snapping immediately to full speed.
- Player facing eases towards the movement direction.
- The player and ball visuals are interpolated between fixed physics steps.
- Physics and animated socket sampling run at 240 Hz, matching the ball reference simulation step.
- Approaching a controllable ball automatically acquires possession.
- During possession, a spring-damper force keeps the dynamic ball close to the animated foot socket. The ball is not parented to the player and remains a Rapier rigid body.
- Passes and shots release possession and wait for the relevant animated foot socket to reach the ball before applying the kick impulse.
- The closest foot socket selects left or right automatically. The explicit left-foot controls override that selection.
- Headers use the named head socket.

## Ball physics reference

The runtime translates the mechanics from `Ball Physics Test Field.html` into the Rapier ball update:

- Gravity, speed-dependent aerodynamic drag, and the Magnus force from angular velocity.
- Spin damping while airborne and rolling.
- Ground bounce using the speed-dependent restitution formula.
- Spin-aware ground contact friction and rolling resistance.
- Dry, wet, and long-grass friction / rolling-resistance presets.
- Collision against the goal posts, crossbars, net enclosure, and perimeter fence.

The ball radius and player socket definitions are read from `physics_and_sockets.json`. World units are metres, +Y is up, and the player model faces +Z.

## Pitch environment

- Regulation playing area: 105 m × 68 m.
- Full markings, halfway line, centre circle, penalty areas and goal areas.
- Two 7.32 m × 2.44 m goals with visual nets and collision geometry for posts, crossbars, back, sides and roof.
- A tall enclosed perimeter fence prevents the ball leaving the test arena.
- Lightweight surrounding ground, sky/fog, fence mesh and floodlight structures.
- The scene uses direct Three.js rendering, without React Three Fiber or post-processing.

## Current verification limits

The FBX files have been inspected as binary FBX assets and their Mixamo skeleton naming is consistent. The runtime includes an in-app visual preview for checking the actual retargeted poses and which foot each action uses. A live browser visual run and frame-rate measurement have not been performed in this environment, so the preview panel should be used locally to confirm the strike/pass/spin left-right assignments and final contact timing.

The prototype is not yet a full match. It has no AI, goalkeeper, multiplayer, tackling, player switching, or full match rules.


## Loading, caching and renderer fallback

- The renderer tries Three.js `WebGPURenderer` on secure contexts with a WebGPU API. Three.js automatically uses its WebGL 2 backend when WebGPU is unavailable; a separate `WebGLRenderer` is retained as a final initialization fallback.
- Rendering resolution is capped at 1.0 device pixel ratio, and at 0.85 on lower-memory / lower-core devices to reduce GPU fill cost.
- The first playable state loads the player, ball, idle and jog. Run, passing, shooting, receiving, heading and turn clips are fetched in a dedicated worker, cached, and parsed sequentially during browser idle periods. Until the run clip arrives, its state uses the jog fallback.
- The production service worker uses network-first navigation and stale-while-revalidate caching for same-origin build and game assets. The runtime cache is versioned and old MYFC caches are removed on activation.
- The worker only downloads and caches assets; Three.js FBX retargeting still runs on the main thread because it must bind the loaded clips to the live player skeleton. This reduces network contention but does not eliminate every possible parse-time frame spike.
- The service worker is production-only. Use `pnpm build` and `pnpm preview` (or deploy over HTTPS) to test offline caching. Local development on Vite does not register the production worker.
