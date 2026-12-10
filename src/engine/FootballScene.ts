import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PlayerAnimationController, type LocomotionState, type KickFoot } from './PlayerAnimationController';
import { BALL_RADIUS as DEFAULT_BALL_RADIUS, BALL_COLLISION_GROUPS, PLAYER_COLLISION_GROUPS, createPitchVisuals, createPitchColliders } from './PitchEnvironment';

export type HudSnapshot = {
  status: string;
  playerSpeed: number;
  ballSpeed: number;
  distanceToBall: number;
  movement: string;
  possession: boolean;
  animationStatus: string;
};

type SocketNames = {
  rightFoot: string;
  leftFoot: string;
  head: string;
};

const SOCKETS: SocketNames = {
  rightFoot: 'Socket_Ball_Foot_R',
  leftFoot: 'Socket_Ball_Foot_L',
  head: 'Socket_Ball_Head',
};

const FIXED_STEP = 1 / 240;
const BALL_RADIUS = DEFAULT_BALL_RADIUS;
const BALL_MASS = 0.43;
const AIR_DENSITY = 1.2;
export type BallSurface = 'dry' | 'wet' | 'longGrass';

const BALL_SURFACES: Record<BallSurface, { rollingResistance: number; friction: number; restitutionOffset: number }> = {
  dry: { rollingResistance: 0.075, friction: 0.55, restitutionOffset: 0 },
  wet: { rollingResistance: 0.045, friction: 0.3, restitutionOffset: -0.06 },
  longGrass: { rollingResistance: 0.16, friction: 0.65, restitutionOffset: -0.1 },
};
let BALL_CROSS_SECTION = Math.PI * BALL_RADIUS * BALL_RADIUS;
type PlayerPhysicsMetadata = { units: string; up: string; forward: string; ball_radius: number; sockets: Record<string, { parent_bone: string; world_position: number[] }> };
const PLAYER_BODY_CENTER = 0.9;
const PLAYER_SPEED = 3.2;
const PLAYER_SPRINT_SPEED = 5.1;

type GameRenderer = {
  setPixelRatio(value: number): void;
  outputColorSpace: THREE.ColorSpace;
  shadowMap: { enabled: boolean };
  setSize(width: number, height: number, updateStyle?: boolean): void;
  render(scene: THREE.Scene, camera: THREE.Camera): void;
  dispose(): void;
};

function hasBoneAncestor(object: THREE.Object3D): boolean {
  let parent = object.parent;
  while (parent) {
    if ((parent as THREE.Bone).isBone) return true;
    parent = parent.parent;
  }
  return false;
}

export class FootballScene {
  private renderer: GameRenderer | null = null;
  private rendererBackend = 'WebGL2';
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(52, 1, 0.1, 120);
  private readonly loader = new GLTFLoader();
  private readonly clock = new THREE.Clock();
  private readonly keys = new Set<string>();
  private readonly cameraTarget = new THREE.Vector3();
  private readonly cameraDesired = new THREE.Vector3();
  private readonly movementDirection = new THREE.Vector3();
  private readonly forward = new THREE.Vector3(0, 0, 1);
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly socketWorld = new THREE.Vector3();
  private readonly ballWorld = new THREE.Vector3();
  private readonly contactTarget = new THREE.Vector3();
  private readonly temporaryVector = new THREE.Vector3();
  private readonly ballVelocity = new THREE.Vector3();
  private readonly ballSpin = new THREE.Vector3();
  private readonly aerodynamicForce = new THREE.Vector3();
  private readonly magnusDirection = new THREE.Vector3();
  private readonly ballTarget = new THREE.Vector3();
  private readonly possessionError = new THREE.Vector3();
  private readonly playerToBall = new THREE.Vector3();
  private readonly spinAxis = new THREE.Vector3();

  private ballRadius = BALL_RADIUS;
  private world!: RAPIER.World;
  private playerBody!: RAPIER.RigidBody;
  private playerCollider!: RAPIER.Collider;
  private characterController!: RAPIER.KinematicCharacterController;
  private ballBody!: RAPIER.RigidBody;

  private playerVisual = new THREE.Group();
  private ballVisual = new THREE.Group();
  private animationController = new PlayerAnimationController();
  private animationStatus = 'FBX animations not loaded';
  private ballSurface: BallSurface = 'dry';
  private rightFootSocket: THREE.Object3D | null = null;
  private leftFootSocket: THREE.Object3D | null = null;
  private headSocket: THREE.Object3D | null = null;

  private readonly inputDirection = new THREE.Vector3();
  private readonly desiredVelocity = new THREE.Vector3();
  private readonly currentVelocity = new THREE.Vector3();
  private readonly previousPlayerPosition = new THREE.Vector3();
  private readonly currentPlayerPosition = new THREE.Vector3();
  private readonly previousBallPosition = new THREE.Vector3();
  private readonly currentBallPosition = new THREE.Vector3();
  private readonly previousBallRotation = new THREE.Quaternion();
  private readonly currentBallRotation = new THREE.Quaternion();
  private readonly interpolatedBallRotation = new THREE.Quaternion();
  private readonly previousRightFootPosition = new THREE.Vector3();
  private readonly previousLeftFootPosition = new THREE.Vector3();
  private readonly previousHeadSocketPosition = new THREE.Vector3();
  private readonly socketVelocity = new THREE.Vector3();
  private readonly kickDirection = new THREE.Vector3();

  private hasPossession = false;
  private pendingBallAction: 'pass' | 'shoot' | 'header' | null = null;
  private pendingActionFoot: KickFoot = 'right';
  private pendingActionStarted = 0;
  private pendingActionUntil = 0;
  private previewLocomotion: LocomotionState | null = null;
  private previewUntil = 0;
  private lastReceiveAt = -10;
  private lastTurnAt = -10;
  private shootRequested = false;
  private forcedLeftShotRequested = false;
  private passRequested = false;
  private forcedLeftPassRequested = false;
  private headerRequested = false;
  private turnRequested = false;
  private knuckleballRequested = false;
  private knuckleballActive = false;
  private knucklePhaseA = 0;
  private knucklePhaseB = 0;

  private currentPlayerYaw = 0;
  private previousPlayerYaw = 0;
  private dribbleAnimationActive = false;
  private running = false;
  private disposed = false;
  private frameHandle = 0;
  private accumulator = 0;
  private resetRequested = false;
  private elapsed = 0;
  private status = 'Loading player and ball assets…';
  private movementLabel = 'Idle';
  private lastHudTime = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private readonly onHud: (snapshot: HudSnapshot) => void,
  ) {
    this.scene.background = new THREE.Color(0x14251a);
    this.scene.fog = new THREE.Fog(0x14251a, 35, 85);

    this.createLighting();
    createPitchVisuals(this.scene);
    this.resize();

    window.addEventListener('resize', this.resize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('myfc:animation-preview', this.onAnimationPreview as EventListener);
    window.addEventListener('myfc:surface-change', this.onSurfaceChange as EventListener);
  }

  async start(): Promise<void> {
    await Promise.all([RAPIER.init(), this.initializeRenderer()]);
    if (this.disposed) return;

    const metadataResponse = await fetch('/assets/player/physics_and_sockets.json');
    if (!metadataResponse.ok) {
      throw new Error('Player physics metadata is missing. Run pnpm prepare:assets first.');
    }
    const metadata = await metadataResponse.json() as PlayerPhysicsMetadata;
    if (metadata.units !== 'metres' || metadata.up !== '+Y' || metadata.forward !== '+Z') {
      throw new Error('Player metadata coordinate system is not the expected metre / +Y / +Z setup.');
    }
    if (!Number.isFinite(metadata.ball_radius) || metadata.ball_radius <= 0) {
      throw new Error('Player metadata contains an invalid ball radius.');
    }
    this.ballRadius = metadata.ball_radius;
    BALL_CROSS_SECTION = Math.PI * this.ballRadius * this.ballRadius;
    for (const socketName of Object.values(SOCKETS)) {
      if (!metadata.sockets?.[socketName]) {
        throw new Error(`Player physics metadata is missing ${socketName}.`);
      }
    }

    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = FIXED_STEP;

    this.createPhysicsBodies();
    await this.loadAssets();
    if (this.disposed) return;

    this.status = 'Ready · ' + this.rendererBackend + ' · WASD · Q pass · SPACE shoot';
    this.running = true;
    this.clock.start();
    this.publishHud(true);
    this.frameHandle = requestAnimationFrame(this.animate);
    void this.loadRemainingAnimations();
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    cancelAnimationFrame(this.frameHandle);
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('myfc:animation-preview', this.onAnimationPreview as EventListener);
    window.removeEventListener('myfc:surface-change', this.onSurfaceChange as EventListener);

    this.animationController.dispose();
    this.world?.free();
    this.renderer?.dispose();
  }

  private getRenderPixelRatio(): number {
    const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    const logicalCores = navigator.hardwareConcurrency || 8;
    const lowMemoryDevice = deviceMemory <= 4 || logicalCores <= 4;
    const maximumRatio = lowMemoryDevice ? 0.85 : 1;
    return Math.min(window.devicePixelRatio || 1, maximumRatio);
  }

  private async initializeRenderer(): Promise<void> {
    const options = {
      canvas: this.canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'low-power' as const,
    };

    const hasWebGPU = window.isSecureContext &&
      'gpu' in (navigator as Navigator & { gpu?: unknown });

    if (hasWebGPU) {
      try {
        const { WebGPURenderer } = await import('three/webgpu');
        const renderer = new WebGPURenderer(options);
        renderer.setPixelRatio(this.getRenderPixelRatio());
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.shadowMap.enabled = false;
        await renderer.init();

        this.renderer = renderer as unknown as GameRenderer;
        const backend = (renderer as unknown as {
          backend?: { isWebGPUBackend?: boolean };
        }).backend;
        this.rendererBackend = backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL2 fallback';
        this.resize();
        return;
      } catch (error) {
        console.warn('[MYFC] WebGPU initialization failed; switching to WebGL2.', error);
        // A canvas cannot switch graphics-context types after WebGPU has claimed it.
        const replacement = this.canvas.cloneNode(false) as HTMLCanvasElement;
        replacement.width = this.canvas.width;
        replacement.height = this.canvas.height;
        this.canvas.replaceWith(replacement);
        this.canvas = replacement;
      }
    }

    const renderer = new THREE.WebGLRenderer({
      ...options,
      canvas: this.canvas,
    });
    renderer.setPixelRatio(this.getRenderPixelRatio());
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = false;
    this.renderer = renderer;
    this.rendererBackend = 'WebGL2';
    this.resize();
  }

  private createLighting(): void {
    this.scene.add(new THREE.HemisphereLight(0xe7f1e7, 0x29442f, 2.0));

    const keyLight = new THREE.DirectionalLight(0xfff4dc, 1.5);
    keyLight.position.set(-7, 14, 8);
    this.scene.add(keyLight);
  }

  private createPhysicsBodies(): void {
    createPitchColliders(this.world);

    this.playerBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(0, PLAYER_BODY_CENTER, 0),
    );
    this.playerCollider = this.world.createCollider(
      RAPIER.ColliderDesc.capsule(0.68, 0.22)
        .setFriction(0)
        .setMass(1)
        .setCollisionGroups(PLAYER_COLLISION_GROUPS),
      this.playerBody,
    );
    this.characterController = this.world.createCharacterController(0.01);
    this.characterController.setSlideEnabled(true);
    this.characterController.setApplyImpulsesToDynamicBodies(true);
    this.characterController.setMaxSlopeClimbAngle(Math.PI / 3);
    this.characterController.setMinSlopeSlideAngle(Math.PI / 4);

    this.ballBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, this.ballRadius + 0.015, 0.72)
        .setLinearDamping(0)
        .setAngularDamping(0)
        .setCcdEnabled(true),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.ball(this.ballRadius)
        .setMass(BALL_MASS)
        .setFriction(0.12)
        .setRestitution(0.78)
        .setCollisionGroups(BALL_COLLISION_GROUPS),
      this.ballBody,
    );

    const playerPosition = this.playerBody.translation();
    this.currentPlayerPosition.set(
      playerPosition.x,
      playerPosition.y - PLAYER_BODY_CENTER,
      playerPosition.z,
    );
    this.previousPlayerPosition.copy(this.currentPlayerPosition);

    const ballPosition = this.ballBody.translation();
    this.currentBallPosition.set(ballPosition.x, ballPosition.y, ballPosition.z);
    this.previousBallPosition.copy(this.currentBallPosition);
    this.currentBallRotation.identity();
    this.previousBallRotation.identity();
  }

  private async loadAssets(): Promise<void> {
    const [playerGltf, ballGltf] = await Promise.all([
      this.loader.loadAsync('/assets/player/NPC_Ismail_11.glb'),
      this.loader.loadAsync('/assets/ball/soccer_ball_low-poly_pbr.glb'),
    ]);
    if (this.disposed) return;

    this.playerVisual = new THREE.Group();
    this.playerVisual.add(playerGltf.scene);
    this.scene.add(this.playerVisual);

    const missingAnimations = await this.animationController.load(playerGltf.scene);
    this.animationStatus =
      this.animationController.loadedAnimationCount +
      '/' +
      this.animationController.totalAnimationCount +
      ' idle/jog clips ready · run and actions loading';
    if (missingAnimations.length > 0) {
      this.animationStatus += ' · missing ' + missingAnimations
        .map((name) => name.replace(/\.fbx$/i, ''))
        .join(', ');
      console.warn('[MYFC] Missing or rejected FBX animations in public/assets/player/animations:', missingAnimations);
    }
    if (this.disposed) return;

    this.rightFootSocket = playerGltf.scene.getObjectByName(SOCKETS.rightFoot) ?? null;
    this.leftFootSocket = playerGltf.scene.getObjectByName(SOCKETS.leftFoot) ?? null;
    this.headSocket = playerGltf.scene.getObjectByName(SOCKETS.head) ?? null;

    if (!this.rightFootSocket || !this.leftFootSocket || !this.headSocket) {
      throw new Error('Player GLB is missing one or more named ball sockets.');
    }

    const rightFootSocket = this.rightFootSocket;
    const leftFootSocket = this.leftFootSocket;
    const headSocket = this.headSocket;
    const socketEntries: Array<[string, THREE.Object3D]> = [
      [SOCKETS.rightFoot, rightFootSocket],
      [SOCKETS.leftFoot, leftFootSocket],
      [SOCKETS.head, headSocket],
    ];
    const detachedSockets = socketEntries
      .filter(([, socket]) => !hasBoneAncestor(socket))
      .map(([name]) => name);

    if (detachedSockets.length > 0) {
      throw new Error(
        'Ball sockets are not attached to animated rig bones: ' +
        detachedSockets.join(', ') +
        '. Parent each socket under its matching foot/head bone in the player GLB.',
      );
    }

    this.ballVisual = new THREE.Group();
    const ballBounds = new THREE.Box3().setFromObject(ballGltf.scene);
    const ballSize = ballBounds.getSize(new THREE.Vector3());
    const ballCenter = ballBounds.getCenter(new THREE.Vector3());
    const longestSide = Math.max(ballSize.x, ballSize.y, ballSize.z);

    if (longestSide <= 0) {
      throw new Error('Ball GLB has no measurable geometry.');
    }

    const visualScale = (this.ballRadius * 2) / longestSide;
    ballGltf.scene.scale.setScalar(visualScale);
    ballGltf.scene.position.set(
      -ballCenter.x * visualScale,
      -ballCenter.y * visualScale,
      -ballCenter.z * visualScale,
    );
    this.ballVisual.add(ballGltf.scene);
    this.scene.add(this.ballVisual);

    this.syncVisuals(1);
    this.getSocketContactTarget(this.rightFootSocket, this.previousRightFootPosition);
    this.getSocketContactTarget(this.leftFootSocket, this.previousLeftFootPosition);
    this.getSocketContactTarget(this.headSocket, this.previousHeadSocketPosition);
  }

  private async prefetchAnimationAssets(urls: string[]): Promise<void> {
    if (urls.length === 0 || typeof Worker === 'undefined') return;

    await new Promise<void>((resolve) => {
      let settled = false;
      let worker: Worker;
      try {
        worker = new Worker('/asset-prefetch.worker.js', {
          type: 'module',
          name: 'myfc-asset-prefetch',
        });
      } catch {
        resolve();
        return;
      }
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        worker.terminate();
        resolve();
      };
      const timeout = window.setTimeout(finish, 45000);

      worker.onmessage = (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type === 'complete' || event.data?.type === 'error') finish();
      };
      worker.onerror = finish;
      worker.postMessage({ type: 'prefetch', urls });
    });
  }

  private async loadRemainingAnimations(): Promise<void> {
    if (this.disposed) return;
    const pendingUrls = this.animationController.getPendingAssetUrls();
    if (pendingUrls.length === 0) return;

    this.animationStatus = this.animationController.loadedAnimationCount +
      '/' + this.animationController.totalAnimationCount +
      ' idle/jog ready · run and action clips warming';
    this.publishHud(true);

    try {
      await this.prefetchAnimationAssets(pendingUrls);
      if (this.disposed) return;

      const missing = await this.animationController.loadRemaining();
      this.animationStatus = this.animationController.loadedAnimationCount +
        '/' + this.animationController.totalAnimationCount + ' FBX clips loaded';
      if (missing.length > 0) {
        this.animationStatus += ' · missing ' + missing
          .map((name) => name.replace(/\\.fbx$/i, ''))
          .join(', ');
        console.warn('[MYFC] Missing or rejected background FBX animations:', missing);
      }
    } catch (error) {
      this.animationStatus = 'Core locomotion ready · action animation loading failed';
      console.warn('[MYFC] Background animation loading failed:', error);
    }

    if (!this.disposed) this.publishHud(true);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    if ([' ', 'alt', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
      event.preventDefault();
    }
    this.keys.add(key);

    if (key === ' ' && !event.repeat) this.shootRequested = true;
    if (key === 'e' && !event.repeat) this.forcedLeftShotRequested = true;
    if (key === 'q' && !event.repeat) this.passRequested = true;
    if (key === 'g' && !event.repeat) this.forcedLeftPassRequested = true;
    if (key === 'h' && !event.repeat) this.headerRequested = true;
    if (key === 't' && !event.repeat) this.turnRequested = true;
    if (key === 'k' && !event.repeat) this.knuckleballRequested = true;
    if (key === 'r' && !event.repeat) this.resetRequested = true;
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.key.toLowerCase());
  };

  private onBlur = (): void => {
    this.keys.clear();
  };

  private resize = (): void => {
    if (this.disposed) return;
    const width = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.renderer?.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  };

  private animate = (): void => {
    if (!this.running || this.disposed) return;

    const frameDelta = Math.min(this.clock.getDelta(), 0.05);
    if (this.previewLocomotion && this.elapsed >= this.previewUntil) {
      this.previewLocomotion = null;
    }

    this.accumulator += frameDelta;
    while (this.accumulator >= FIXED_STEP) {
      this.fixedUpdate(FIXED_STEP);
      this.accumulator -= FIXED_STEP;
    }

    this.syncVisuals(this.accumulator / FIXED_STEP);
    this.updateCamera(frameDelta);
    this.renderer?.render(this.scene, this.camera);
    this.publishHud();

    this.frameHandle = requestAnimationFrame(this.animate);
  };

  private fixedUpdate(delta: number): void {
    this.animationController.update(
      delta,
      this.previewLocomotion ?? this.resolveLocomotionState(),
      this.getAnimationPlaybackRate(this.previewLocomotion ?? undefined),
    );

    if (this.resetRequested) {
      this.resetRequested = false;
      this.resetPlayerAndBall();
    }

    const x = (this.keys.has('d') || this.keys.has('arrowright') ? 1 : 0)
      - (this.keys.has('a') || this.keys.has('arrowleft') ? 1 : 0);
    const z = (this.keys.has('w') || this.keys.has('arrowup') ? 1 : 0)
      - (this.keys.has('s') || this.keys.has('arrowdown') ? 1 : 0);

    this.previousPlayerYaw = this.currentPlayerYaw;
    this.inputDirection.set(x, 0, z);
    const hasInput = this.inputDirection.lengthSq() > 0;
    if (hasInput) this.inputDirection.normalize();

    const walking = this.keys.has('alt');
    const sprinting = !walking && hasInput && this.keys.has('shift');
    const targetSpeed = walking ? 1.55 : sprinting ? PLAYER_SPRINT_SPEED : PLAYER_SPEED;

    this.desiredVelocity.copy(this.inputDirection).multiplyScalar(
      hasInput ? targetSpeed : 0,
    );
    const acceleration = hasInput ? 10.5 : 14;
    this.approachVector(this.currentVelocity, this.desiredVelocity, acceleration * delta);

    let speed = this.currentVelocity.length();
    if (speed > 0.05) {
      this.movementDirection.copy(this.currentVelocity).multiplyScalar(1 / speed);
    } else {
      this.movementDirection.set(0, 0, 0);
    }

    const facingDirection = hasInput ? this.inputDirection : this.movementDirection;
    if (facingDirection.lengthSq() > 0.0001) {
      const targetYaw = Math.atan2(facingDirection.x, facingDirection.z);
      const angleDelta = Math.atan2(
        Math.sin(targetYaw - this.currentPlayerYaw),
        Math.cos(targetYaw - this.currentPlayerYaw),
      );
      this.currentPlayerYaw += angleDelta * (1 - Math.exp(-delta * 12));

      if (
        this.hasPossession &&
        Math.abs(angleDelta) > 1.25 &&
        this.elapsed - this.lastTurnAt > 1.1 &&
        !this.animationController.isOneShotPlaying
      ) {
        if (this.animationController.playTurn()) {
          this.lastTurnAt = this.elapsed;
        }
      }
    }

    const current = this.playerBody.translation();
    const desired = {
      x: this.currentVelocity.x * delta,
      y: 0,
      z: this.currentVelocity.z * delta,
    };

    this.characterController.computeColliderMovement(this.playerCollider, desired);
    const corrected = this.characterController.computedMovement();
    if (
      Math.abs(corrected.x - desired.x) > 0.0005 ||
      Math.abs(corrected.z - desired.z) > 0.0005
    ) {
      this.currentVelocity.set(
        corrected.x / Math.max(delta, 0.001),
        0,
        corrected.z / Math.max(delta, 0.001),
      );
      speed = this.currentVelocity.length();
      if (speed > 0.05) {
        this.movementDirection.copy(this.currentVelocity).multiplyScalar(1 / speed);
      } else {
        this.movementDirection.set(0, 0, 0);
      }
    }

    this.playerBody.setNextKinematicTranslation({
      x: current.x + corrected.x,
      y: current.y + corrected.y,
      z: current.z + corrected.z,
    });

    this.previousPlayerPosition.copy(this.currentPlayerPosition);
    this.previousBallPosition.copy(this.currentBallPosition);
    this.previousBallRotation.copy(this.currentBallRotation);

    this.playerVisual.position.set(
      current.x + corrected.x,
      current.y + corrected.y - PLAYER_BODY_CENTER,
      current.z + corrected.z,
    );
    this.playerVisual.rotation.y = this.currentPlayerYaw;
    this.playerVisual.updateMatrixWorld(true);

    this.applyBallAerodynamics();
    this.updateBallPossessionForce();
    this.world.step();

    this.elapsed += delta;
    this.resolveBallGroundContact(delta);

    const playerPosition = this.playerBody.translation();
    this.currentPlayerPosition.set(
      playerPosition.x,
      playerPosition.y - PLAYER_BODY_CENTER,
      playerPosition.z,
    );
    const ballPosition = this.ballBody.translation();
    this.currentBallPosition.set(ballPosition.x, ballPosition.y, ballPosition.z);
    const ballRotation = this.ballBody.rotation();
    this.currentBallRotation.set(
      ballRotation.x,
      ballRotation.y,
      ballRotation.z,
      ballRotation.w,
    );

    this.playerVisual.position.copy(this.currentPlayerPosition);
    this.playerVisual.rotation.y = this.currentPlayerYaw;
    this.playerVisual.updateMatrixWorld(true);

    if (this.shootRequested) {
      this.shootRequested = false;
      this.requestBallAction('shoot');
    }
    if (this.forcedLeftShotRequested) {
      this.forcedLeftShotRequested = false;
      this.requestBallAction('shoot', 'left');
    }
    if (this.passRequested) {
      this.passRequested = false;
      this.requestBallAction('pass');
    }
    if (this.forcedLeftPassRequested) {
      this.forcedLeftPassRequested = false;
      this.requestBallAction('pass', 'left');
    }
    if (this.headerRequested) {
      this.headerRequested = false;
      this.requestHeader();
    }
    if (this.turnRequested) {
      this.turnRequested = false;
      this.requestTurn();
    }

    if (this.pendingBallAction) {
      this.processPendingBallAction(delta);
    } else {
      this.tryAutoAcquirePossession();
    }

    this.captureFootSocketPositions();
    const movementState = this.resolveLocomotionState();
    this.movementLabel = movementState.charAt(0).toUpperCase() + movementState.slice(1);
  }

  private approachVector(
    current: THREE.Vector3,
    target: THREE.Vector3,
    maxDelta: number,
  ): void {
    this.temporaryVector.copy(target).sub(current);
    const distance = this.temporaryVector.length();

    if (distance <= maxDelta || distance === 0) {
      current.copy(target);
      return;
    }

    current.addScaledVector(this.temporaryVector, maxDelta / distance);
  }

  private resolveLocomotionState(): LocomotionState {
    const speed = this.currentVelocity.length();
    if (speed < 0.12) {
      this.dribbleAnimationActive = false;
      return 'idle';
    }
    if (this.keys.has('alt')) {
      this.dribbleAnimationActive = false;
      return 'walk';
    }

    if (this.hasPossession && speed > 0.45) {
      this.dribbleAnimationActive = true;
      return 'dribble';
    }
    this.dribbleAnimationActive = false;

    if (speed < 2.1) return 'walk';
    if (speed < 3.7) return 'jog';
    if (speed < 4.6) return 'run';
    return 'sprint';
  }

  private getAnimationPlaybackRate(state?: LocomotionState): number {
    const currentState = state ?? this.resolveLocomotionState();
    if (currentState === 'idle') return 1;

    const nominalSpeed: Record<LocomotionState, number> = {
      idle: 1,
      walk: 1.55,
      jog: PLAYER_SPEED,
      run: 4.1,
      sprint: PLAYER_SPRINT_SPEED,
      dribble: PLAYER_SPEED,
    };
    // There is no separate walk or sprint FBX. Slow the jog clip for walking,
    // and overdrive the dedicated run clip slightly for sprinting.
    const clipRate: Record<LocomotionState, number> = {
      idle: 1,
      walk: 0.68,
      jog: 1,
      run: 1,
      sprint: 1.18,
      dribble: 0.92,
    };

    const actualSpeed = this.currentVelocity.length();
    if (state && actualSpeed < 0.12) return clipRate[currentState];

    return THREE.MathUtils.clamp(
      (actualSpeed / nominalSpeed[currentState]) * clipRate[currentState],
      0.55,
      1.32,
    );
  }

  private getSocketContactTarget(
    socket: THREE.Object3D | null,
    target: THREE.Vector3,
  ): boolean {
    if (!socket) return false;
    this.playerVisual.updateMatrixWorld(true);
    socket.updateWorldMatrix(true, false);
    socket.getWorldPosition(target);
    return true;
  }

  private getNearestFoot(ballPosition: THREE.Vector3): KickFoot {
    const hasRight = this.getSocketContactTarget(this.rightFootSocket, this.contactTarget);
    const rightDistance = hasRight
      ? this.contactTarget.distanceToSquared(ballPosition)
      : Number.POSITIVE_INFINITY;
    const hasLeft = this.getSocketContactTarget(this.leftFootSocket, this.socketWorld);
    const leftDistance = hasLeft
      ? this.socketWorld.distanceToSquared(ballPosition)
      : Number.POSITIVE_INFINITY;

    if (Math.abs(rightDistance - leftDistance) < 0.0001) {
      const dx = ballPosition.x - this.currentPlayerPosition.x;
      const dz = ballPosition.z - this.currentPlayerPosition.z;
      const localX = dx * Math.cos(this.currentPlayerYaw) - dz * Math.sin(this.currentPlayerYaw);
      return localX >= 0 ? 'right' : 'left';
    }
    return rightDistance <= leftDistance ? 'right' : 'left';
  }

  private requestBallAction(action: 'pass' | 'shoot', forcedFoot?: KickFoot): void {
    if (this.pendingBallAction || this.animationController.isOneShotPlaying) return;

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);
    const distance = Math.hypot(
      this.currentPlayerPosition.x - ballPosition.x,
      this.currentPlayerPosition.z - ballPosition.z,
    );
    if (distance > 1.9 || ballPosition.y > 1.25) return;

    const foot = forcedFoot ?? this.getNearestFoot(this.ballWorld);
    const started = action === 'pass'
      ? this.animationController.playPass(foot)
      : this.animationController.playShoot(foot);
    if (!started) return;

    this.pendingBallAction = action;
    this.pendingActionFoot = foot;
    this.pendingActionStarted = this.elapsed;
    const duration = action === 'pass'
      ? this.animationController.getPassDuration(foot)
      : this.animationController.getShootDuration(foot);
    this.pendingActionUntil = this.elapsed + Math.max(0.35, duration) + 0.14;
    this.hasPossession = false;
    this.dribbleAnimationActive = false;
  }

  private requestHeader(): void {
    if (this.pendingBallAction || this.animationController.isOneShotPlaying) return;
    if (!this.getSocketContactTarget(this.headSocket, this.contactTarget)) return;

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);
    if (ballPosition.y < 0.72 || this.contactTarget.distanceTo(this.ballWorld) > 1.35) return;
    if (!this.animationController.playHeader()) return;

    this.pendingBallAction = 'header';
    this.pendingActionStarted = this.elapsed;
    this.pendingActionUntil =
      this.elapsed + this.animationController.getHeaderDuration() + 0.14;
    this.hasPossession = false;
  }

  private requestTurn(): void {
    if (!this.hasPossession || this.pendingBallAction || this.animationController.isOneShotPlaying) return;
    if (this.elapsed - this.lastTurnAt < 1.25) return;

    if (this.animationController.playTurn()) {
      this.lastTurnAt = this.elapsed;
    }
  }

  private processPendingBallAction(delta: number): void {
    const action = this.pendingBallAction;
    if (!action) return;

    if (this.elapsed > this.pendingActionUntil) {
      this.pendingBallAction = null;
      return;
    }

    const isHeader = action === 'header';
    const socket = isHeader
      ? this.headSocket
      : this.pendingActionFoot === 'right'
        ? this.rightFootSocket
        : this.leftFootSocket;
    if (!this.getSocketContactTarget(socket, this.contactTarget)) {
      this.pendingBallAction = null;
      return;
    }

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);
    const contactDistance = this.contactTarget.distanceTo(this.ballWorld);

    const duration = isHeader
      ? this.animationController.getHeaderDuration()
      : action === 'pass'
        ? this.animationController.getPassDuration(this.pendingActionFoot)
        : this.animationController.getShootDuration(this.pendingActionFoot);
    const elapsedAction = this.elapsed - this.pendingActionStarted;
    const minimumWindup = Math.max(0.12, duration * (isHeader ? 0.22 : 0.2));
    if (elapsedAction < minimumWindup) return;

    const previousSocket = isHeader
      ? this.previousHeadSocketPosition
      : this.pendingActionFoot === 'right'
        ? this.previousRightFootPosition
        : this.previousLeftFootPosition;

    this.socketVelocity
      .copy(this.contactTarget)
      .sub(previousSocket)
      .multiplyScalar(1 / Math.max(delta, 0.001));

    const maximumContactDistance = isHeader
      ? this.ballRadius + 0.34
      : this.ballRadius + 0.31;
    const lateFallback = elapsedAction >= duration * 0.78
      && contactDistance <= this.ballRadius + 0.62;
    const socketHasStruck = this.socketVelocity.length() > (isHeader ? 0.6 : 1.15);
    if (contactDistance > maximumContactDistance && !lateFallback) return;
    if (!socketHasStruck && !lateFallback) return;

    const facing = this.forward.set(0, 0, 1).applyAxisAngle(
      this.up,
      this.currentPlayerYaw,
    );
    const direction = this.currentVelocity.lengthSq() > 0.2
      ? this.movementDirection.clone()
      : facing.clone();

    let targetSpeed: number;
    let liftSpeed: number;
    if (isHeader) {
      targetSpeed = 8.5 + this.currentVelocity.length() * 0.45;
      liftSpeed = 3.1;
    } else if (action === 'pass') {
      targetSpeed = THREE.MathUtils.clamp(
        9.5 + this.currentVelocity.length() * 0.9 + this.socketVelocity.length() * 0.18,
        8.5,
        15.5,
      );
      liftSpeed = 0.9;
    } else {
      targetSpeed = THREE.MathUtils.clamp(
        21 + this.currentVelocity.length() * 1.35 + this.socketVelocity.length() * 0.22,
        19,
        31,
      );
      liftSpeed = 2.8;
    }

    this.ballBody.applyImpulse({
      x: direction.x * BALL_MASS * targetSpeed,
      y: BALL_MASS * liftSpeed,
      z: direction.z * BALL_MASS * targetSpeed,
    }, true);

    this.knuckleballActive = action === 'shoot' && this.knuckleballRequested;
    if (action === 'shoot') this.knuckleballRequested = false;
    this.knucklePhaseA = (this.elapsed * 7.5) % (Math.PI * 2);
    this.knucklePhaseB = (this.elapsed * 5.3 + 1.7) % (Math.PI * 2);

    this.spinAxis.crossVectors(direction, this.up).normalize();
    const backspin = this.knuckleballActive
      ? 0
      : (action === 'pass' ? 2.3 : action === 'shoot' ? 4.2 : 1.1) * Math.PI * 2;
    this.ballBody.setAngvel({
      x: this.spinAxis.x * backspin,
      y: 0,
      z: this.spinAxis.z * backspin,
    }, true);

    this.pendingBallAction = null;
    this.hasPossession = false;
  }

  private tryAutoAcquirePossession(): void {
    if (this.hasPossession || this.pendingBallAction) return;

    const ballPosition = this.ballBody.translation();
    const velocity = this.ballBody.linvel();
    const ballSpeed = Math.hypot(velocity.x, velocity.y, velocity.z);
    const horizontalDistance = Math.hypot(
      this.currentPlayerPosition.x - ballPosition.x,
      this.currentPlayerPosition.z - ballPosition.z,
    );

    // A nearby stationary ball must not attach itself to an idle player.
    // The player must approach it, or the ball must be travelling towards them.
    if (horizontalDistance > 0.95 || ballPosition.y > 1.0) return;

    const toPlayer = this.playerToBall
      .set(
        this.currentPlayerPosition.x - ballPosition.x,
        0,
        this.currentPlayerPosition.z - ballPosition.z,
      )
      .normalize();
    const travellingTowardPlayer =
      velocity.x * toPlayer.x + velocity.z * toPlayer.z > 0.25;
    const playerApproachingBall =
      this.currentVelocity.length() > 0.45 &&
      this.movementDirection.x * -toPlayer.x +
        this.movementDirection.z * -toPlayer.z > 0.35;
    const ballApproachingPlayer = ballSpeed > 0.35 && travellingTowardPlayer;

    if (!playerApproachingBall && !ballApproachingPlayer) return;
    if (ballSpeed > 8.5 && !travellingTowardPlayer) return;

    this.hasPossession = true;
    this.knuckleballActive = false;
    this.ballBody.setAngvel({ x: 0, y: 0, z: 0 }, true);

    if (ballSpeed > 1.8 && this.elapsed - this.lastReceiveAt >= 1.6) {
      if (this.animationController.playReceive()) this.lastReceiveAt = this.elapsed;
    }
  }

  private updateBallPossessionForce(): void {
    if (!this.hasPossession || this.pendingBallAction) return;

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);

    const right = this.getSocketContactTarget(this.rightFootSocket, this.contactTarget);
    const rightDistance = right
      ? this.contactTarget.distanceToSquared(this.ballWorld)
      : Number.POSITIVE_INFINITY;
    const left = this.getSocketContactTarget(this.leftFootSocket, this.socketWorld);
    const leftDistance = left
      ? this.socketWorld.distanceToSquared(this.ballWorld)
      : Number.POSITIVE_INFINITY;
    if (!right && !left) return;

    const foot = rightDistance <= leftDistance ? this.contactTarget : this.socketWorld;
    const facing = this.forward.set(0, 0, 1).applyAxisAngle(
      this.up,
      this.currentPlayerYaw,
    );
    this.ballTarget.copy(foot).addScaledVector(facing, this.ballRadius + 0.17);
    this.ballTarget.y = this.ballRadius + 0.015;

    this.possessionError.subVectors(this.ballTarget, this.ballWorld);
    const velocity = this.ballBody.linvel();
    const acceleration = this.possessionError.multiplyScalar(34);
    acceleration.x -= velocity.x * 8.5;
    acceleration.y -= velocity.y * 8;
    acceleration.z -= velocity.z * 8.5;

    const magnitude = acceleration.length();
    if (magnitude > 42) acceleration.multiplyScalar(42 / magnitude);

    this.ballBody.addForce({
      x: acceleration.x * BALL_MASS,
      y: acceleration.y * BALL_MASS,
      z: acceleration.z * BALL_MASS,
    }, true);

    // A controlled ball should not accumulate free spin while being held at the foot.
    this.ballBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  private applyBallAerodynamics(): void {
    const velocity = this.ballBody.linvel();
    this.ballVelocity.set(velocity.x, velocity.y, velocity.z);
    const speed = this.ballVelocity.length();

    if (speed > 0.01) {
      const dragCoefficient = speed < 8
        ? 0.46
        : speed > 14
          ? 0.2
          : 0.46 - ((speed - 8) / 6) * 0.26;

      this.aerodynamicForce
        .copy(this.ballVelocity)
        .multiplyScalar(-0.5 * AIR_DENSITY * BALL_CROSS_SECTION * dragCoefficient * speed);

      const angular = this.ballBody.angvel();
      this.ballSpin.set(angular.x, angular.y, angular.z);
      const spinRate = this.ballSpin.length();
      if (spinRate > 0.01) {
        const spinRatio = this.ballRadius * spinRate / speed;
        const liftCoefficient = 1 / (2 + 1 / spinRatio);
        this.magnusDirection.crossVectors(this.ballSpin, this.ballVelocity);
        if (this.magnusDirection.lengthSq() > 0.000001) {
          this.aerodynamicForce.addScaledVector(
            this.magnusDirection.normalize(),
            0.5 * AIR_DENSITY * BALL_CROSS_SECTION * liftCoefficient * speed * speed,
          );
        }
      }

      if (this.knuckleballActive && spinRate < 3 && speed > 16) {
        this.magnusDirection.set(-this.ballVelocity.z, 0, this.ballVelocity.x);
        if (this.magnusDirection.lengthSq() > 0.000001) {
          const knuckleForce = 0.5 * AIR_DENSITY * BALL_CROSS_SECTION * 0.09 * speed * speed;
          this.aerodynamicForce.addScaledVector(
            this.magnusDirection.normalize(),
            knuckleForce * Math.sin(this.elapsed * 7.5 + this.knucklePhaseA),
          );
          this.aerodynamicForce.y +=
            0.6 * knuckleForce * Math.sin(this.elapsed * 5.3 + this.knucklePhaseB);
        }
      }

      this.ballBody.addForce({
        x: this.aerodynamicForce.x,
        y: this.aerodynamicForce.y,
        z: this.aerodynamicForce.z,
      }, true);
    }

    const angular = this.ballBody.angvel();
    const position = this.ballBody.translation();
    const spinDamping = position.y > this.ballRadius + 0.01 ? 7 : 2.5;
    const damping = Math.exp(-FIXED_STEP / spinDamping);
    this.ballBody.setAngvel({
      x: angular.x * damping,
      y: angular.y * damping,
      z: angular.z * damping,
    }, true);
  }

  private resolveBallGroundContact(delta: number): void {
    const position = this.ballBody.translation();
    if (position.y >= this.ballRadius) return;

    position.y = this.ballRadius;
    this.ballBody.setTranslation(position, true);

    const velocity = this.ballBody.linvel();
    const angular = this.ballBody.angvel();
    const inertia = (2 / 3) * BALL_MASS * this.ballRadius * this.ballRadius;
    const surface = BALL_SURFACES[this.ballSurface];

    if (velocity.y < -0.5) {
      const normalSpeed = -velocity.y;
      const restitution = THREE.MathUtils.clamp(
        0.8 - 0.022 * normalSpeed + surface.restitutionOffset,
        0.4,
        0.8,
      );
      velocity.y = normalSpeed * restitution;

      const contactX = velocity.x + this.ballRadius * angular.z;
      const contactZ = velocity.z - this.ballRadius * angular.x;
      const contactSpeed = Math.hypot(contactX, contactZ);
      if (contactSpeed > 0.0001) {
        const impulse = Math.min(
          surface.friction * BALL_MASS * (1 + restitution) * normalSpeed,
          0.4 * BALL_MASS * contactSpeed,
        );
        const ux = contactX / contactSpeed;
        const uz = contactZ / contactSpeed;
        velocity.x -= impulse * ux / BALL_MASS;
        velocity.z -= impulse * uz / BALL_MASS;
        angular.x += this.ballRadius * impulse * uz / inertia;
        angular.z -= this.ballRadius * impulse * ux / inertia;
      }
      angular.y *= 0.8;
    } else {
      velocity.y = 0;
      const contactX = velocity.x + this.ballRadius * angular.z;
      const contactZ = velocity.z - this.ballRadius * angular.x;
      const contactSpeed = Math.hypot(contactX, contactZ);

      if (contactSpeed > 0.05) {
        const impulse = Math.min(
          surface.friction * 0.6 * BALL_MASS * 9.81 * delta,
          0.4 * BALL_MASS * contactSpeed,
        );
        const ux = contactX / contactSpeed;
        const uz = contactZ / contactSpeed;
        velocity.x -= impulse * ux / BALL_MASS;
        velocity.z -= impulse * uz / BALL_MASS;
        angular.x += this.ballRadius * impulse * uz / inertia;
        angular.z -= this.ballRadius * impulse * ux / inertia;
      } else {
        const horizontalSpeed = Math.hypot(velocity.x, velocity.z);
        if (horizontalSpeed > 0.0001) {
          const scale = Math.max(
            0,
            horizontalSpeed - BALL_SURFACES[this.ballSurface].rollingResistance * 9.81 * delta,
          ) / horizontalSpeed;
          velocity.x *= scale;
          velocity.z *= scale;
        }
        angular.x = velocity.z / this.ballRadius;
        angular.z = -velocity.x / this.ballRadius;
      }
      angular.y *= Math.exp(-delta * 2);
    }

    this.ballBody.setLinvel(velocity, true);
    if (this.hasPossession) {
      angular.x = 0;
      angular.y = 0;
      angular.z = 0;
    }
    this.ballBody.setAngvel(angular, true);
  }

  private captureFootSocketPositions(): void {
    if (this.getSocketContactTarget(this.rightFootSocket, this.contactTarget)) {
      this.previousRightFootPosition.copy(this.contactTarget);
    }
    if (this.getSocketContactTarget(this.leftFootSocket, this.contactTarget)) {
      this.previousLeftFootPosition.copy(this.contactTarget);
    }
    if (this.getSocketContactTarget(this.headSocket, this.contactTarget)) {
      this.previousHeadSocketPosition.copy(this.contactTarget);
    }
  }

  private onSurfaceChange = (event: Event): void => {
    const value = (event as CustomEvent<string>).detail;
    if (value === 'dry' || value === 'wet' || value === 'longGrass') {
      this.ballSurface = value;
      this.status = 'Ready · ' + value + ' turf · ' + this.animationStatus;
      if (this.running) this.publishHud(true);
    }
  };

  private onAnimationPreview = (event: Event): void => {
    const key = (event as CustomEvent<string>).detail;
    const states: LocomotionState[] = ['idle', 'walk', 'jog', 'run', 'sprint', 'dribble'];
    if (states.includes(key as LocomotionState)) {
      this.previewLocomotion = key as LocomotionState;
      this.previewUntil = this.elapsed + 2.6;
      this.status = 'Animation preview · ' + key;
      if (this.running) this.publishHud(true);
      return;
    }

    const actions = [
      'passRight', 'passLeft', 'shootRight', 'shootLeft',
      'turnWithBall', 'header', 'receive',
    ];
    if (actions.includes(key)) {
      const loaded = this.animationController.playAction(
        key as 'passRight' | 'passLeft' | 'shootRight' | 'shootLeft'
          | 'turnWithBall' | 'header' | 'receive',
      );
      this.status = loaded
        ? 'Animation preview · ' + key
        : 'Animation clip unavailable · ' + key;
      if (this.running) this.publishHud(true);
    }
  };

  private resetPlayerAndBall(): void {
    this.playerBody.setTranslation(
      { x: 0, y: PLAYER_BODY_CENTER, z: 0 },
      true,
    );
    this.playerBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.playerBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.playerBody.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);

    this.ballBody.setTranslation(
      { x: 0, y: this.ballRadius + 0.015, z: 0.72 },
      true,
    );
    this.ballBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.ballBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.ballBody.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);

    this.currentVelocity.set(0, 0, 0);
    this.desiredVelocity.set(0, 0, 0);
    this.movementDirection.set(0, 0, 0);
    this.currentPlayerYaw = 0;
    this.previousPlayerYaw = 0;
    this.pendingBallAction = null;
    this.hasPossession = false;
    this.pendingActionStarted = 0;
    this.pendingActionUntil = 0;
    this.shootRequested = false;
    this.forcedLeftShotRequested = false;
    this.passRequested = false;
    this.forcedLeftPassRequested = false;
    this.headerRequested = false;
    this.turnRequested = false;
    this.previewLocomotion = null;
    this.animationController.cancelOneShot();
    this.animationController.update(0, 'idle', 1);

    this.dribbleAnimationActive = false;
    this.movementLabel = 'IDLE';

    this.currentPlayerPosition.set(0, 0, 0);
    this.previousPlayerPosition.copy(this.currentPlayerPosition);
    this.currentBallPosition.set(0, this.ballRadius + 0.015, 0.72);
    this.previousBallPosition.copy(this.currentBallPosition);
    this.currentBallRotation.identity();
    this.previousBallRotation.identity();
  }

  private syncVisuals(alpha = 1): void {
    const interpolation = THREE.MathUtils.clamp(alpha, 0, 1);

    this.playerVisual.position.lerpVectors(
      this.previousPlayerPosition,
      this.currentPlayerPosition,
      interpolation,
    );

    const yawDelta = Math.atan2(
      Math.sin(this.currentPlayerYaw - this.previousPlayerYaw),
      Math.cos(this.currentPlayerYaw - this.previousPlayerYaw),
    );
    this.playerVisual.rotation.set(
      0,
      this.previousPlayerYaw + yawDelta * interpolation,
      0,
    );

    this.ballVisual.position.lerpVectors(
      this.previousBallPosition,
      this.currentBallPosition,
      interpolation,
    );
    this.interpolatedBallRotation
      .copy(this.previousBallRotation)
      .slerp(this.currentBallRotation, interpolation);
    this.ballVisual.quaternion.copy(this.interpolatedBallRotation);
    this.playerVisual.updateMatrixWorld(true);
  }

  private updateCamera(delta: number): void {
    const playerPosition = this.playerVisual.position;
    this.cameraTarget.set(
      playerPosition.x + Math.sin(this.playerVisual.rotation.y) * 0.5,
      playerPosition.y + PLAYER_BODY_CENTER + 0.35,
      playerPosition.z + Math.cos(this.playerVisual.rotation.y) * 0.5,
    );
    this.cameraDesired.set(
      playerPosition.x - Math.sin(this.playerVisual.rotation.y) * 6.3,
      playerPosition.y + PLAYER_BODY_CENTER + 3.0,
      playerPosition.z - Math.cos(this.playerVisual.rotation.y) * 6.3,
    );

    const smoothing = 1 - Math.exp(-delta * 5.5);
    this.camera.position.lerp(this.cameraDesired, smoothing);
    this.camera.lookAt(this.cameraTarget);
  }

  private publishHud(force = false): void {
    const now = performance.now();
    if (!force && now - this.lastHudTime < 120) return;
    this.lastHudTime = now;

    const playerVelocity = this.currentVelocity.length();
    const ballVelocity = this.ballBody.linvel();
    const ballSpeed = Math.hypot(ballVelocity.x, ballVelocity.y, ballVelocity.z);
    const playerPosition = this.playerBody.translation();
    const ballPosition = this.ballBody.translation();
    const distanceToBall = Math.hypot(
      playerPosition.x - ballPosition.x,
      playerPosition.z - ballPosition.z,
    );

    this.onHud({
      status: this.status,
      playerSpeed: playerVelocity,
      ballSpeed,
      distanceToBall,
      movement: this.movementLabel,
      possession: this.hasPossession,
      animationStatus: this.animationStatus,
    });
  }
}
