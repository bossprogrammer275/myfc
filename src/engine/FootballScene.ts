import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PlayerAnimationController, type LocomotionState, type KickFoot, type TurnDirection } from './PlayerAnimationController';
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

const FIXED_STEP = 1 / 60;
const BALL_RADIUS = DEFAULT_BALL_RADIUS;
const BALL_MASS = 0.43;
const AIR_DENSITY = 1.2;
const DRY_ROLLING_RESISTANCE = 0.075;
const DRY_SURFACE_FRICTION = 0.55;
let BALL_CROSS_SECTION = Math.PI * BALL_RADIUS * BALL_RADIUS;
type PlayerPhysicsMetadata = { units: string; up: string; forward: string; ball_radius: number; sockets: Record<string, { parent_bone: string; world_position: number[] }> };
const PLAYER_BODY_CENTER = 0.9;
const PLAYER_SPEED = 3.2;
const PLAYER_SPRINT_SPEED = 5.1;

export class FootballScene {
  private readonly renderer: THREE.WebGLRenderer;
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
  private headerRequested = false;
  private turnRequested = false;

  private currentPlayerYaw = 0;
  private previousPlayerYaw = 0;
  private pendingKickFoot: KickFoot | null = null;
  private pendingKickUntil = 0;
  private dribbleAnimationActive = false;
  private running = false;
  private disposed = false;
  private frameHandle = 0;
  private accumulator = 0;
  private resetRequested = false;
  private lastDribbleTouch = 0;
  private elapsed = 0;
  private status = 'Loading player and ball assets…';
  private movementLabel = 'Idle';
  private lastHudTime = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onHud: (snapshot: HudSnapshot) => void,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'low-power',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = false;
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
  }

  async start(): Promise<void> {
    await RAPIER.init();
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

    this.status = 'Ready · WASD · Q pass · SPACE shoot · ' + this.animationStatus;
    this.running = true;
    this.clock.start();
    this.publishHud(true);
    this.frameHandle = requestAnimationFrame(this.animate);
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

    this.animationController.dispose();
    this.world?.free();
    this.renderer.dispose();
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
      ' FBX clips loaded';
    if (missingAnimations.length > 0) {
      console.warn('[MYFC] Missing or rejected FBX animations in public/assets/player/animations:', missingAnimations);
    }
    if (this.disposed) return;

    this.rightFootSocket = playerGltf.scene.getObjectByName(SOCKETS.rightFoot) ?? null;
    this.leftFootSocket = playerGltf.scene.getObjectByName(SOCKETS.leftFoot) ?? null;
    this.headSocket = playerGltf.scene.getObjectByName(SOCKETS.head) ?? null;

    if (!this.rightFootSocket || !this.leftFootSocket || !this.headSocket) {
      throw new Error('Player GLB is missing one or more named ball sockets.');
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
    if (key === 'h' && !event.repeat) this.headerRequested = true;
    if (key === 't' && !event.repeat) this.turnRequested = true;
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
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  };

  private animate = (): void => {
    if (!this.running || this.disposed) return;

    const frameDelta = Math.min(this.clock.getDelta(), 0.05);
    if (this.previewLocomotion && this.elapsed >= this.previewUntil) {
      this.previewLocomotion = null;
    }

    this.animationController.update(
      frameDelta,
      this.previewLocomotion ?? this.resolveLocomotionState(),
      this.getAnimationPlaybackRate(this.previewLocomotion ?? undefined),
    );

    this.accumulator += frameDelta;
    while (this.accumulator >= FIXED_STEP) {
      this.fixedUpdate(FIXED_STEP);
      this.accumulator -= FIXED_STEP;
    }

    this.syncVisuals(this.accumulator / FIXED_STEP);
    this.updateCamera(frameDelta);
    this.renderer.render(this.scene, this.camera);
    this.publishHud();

    this.frameHandle = requestAnimationFrame(this.animate);
  };

  private fixedUpdate(delta: number): void {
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
      this.tryAutoReceive();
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

    const playerPosition = this.currentPlayerPosition;
    const ballPosition = this.currentBallPosition;
    const distanceToBall = Math.hypot(
      playerPosition.x - ballPosition.x,
      playerPosition.z - ballPosition.z,
    );

    // Separate enter/exit radii stop the dribble state flickering at one threshold.
    if (this.dribbleAnimationActive) {
      if (distanceToBall > 1.55 || speed < 0.5) {
        this.dribbleAnimationActive = false;
      }
    } else if (distanceToBall < 1.15 && speed > 0.7) {
      this.dribbleAnimationActive = true;
    }

    if (this.dribbleAnimationActive) return 'dribble';
    if (speed < 2.15) return 'walk';
    if (speed < 2.95) return 'jog';
    if (speed < 4.25) return 'run';
    return 'sprint';
  }

  private getAnimationPlaybackRate(): number {
    const state = this.resolveLocomotionState();
    if (state === 'idle') return 1;

    const nominalSpeed: Record<LocomotionState, number> = {
      idle: 1,
      walk: 1.55,
      jog: 2.55,
      run: 3.2,
      sprint: PLAYER_SPRINT_SPEED,
      dribble: 2.9,
    };

    return THREE.MathUtils.clamp(
      this.currentVelocity.length() / nominalSpeed[state],
      0.82,
      1.18,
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

  private requestKick(foot: KickFoot): void {
    if (!this.animationController.playKick(foot)) {
      console.warn('[MYFC] The ' + foot + '-foot FBX kick clip is not loaded yet.');
      return;
    }

    this.pendingKickFoot = foot;
    this.pendingKickUntil =
      this.elapsed + this.animationController.getKickDuration(foot) + 0.18;
  }

  private processPendingKick(delta: number): void {
    const foot = this.pendingKickFoot;
    if (!foot) return;

    if (this.elapsed > this.pendingKickUntil) {
      this.pendingKickFoot = null;
      return;
    }

    const socket = foot === 'right' ? this.rightFootSocket : this.leftFootSocket;
    if (!this.getSocketContactTarget(socket, this.contactTarget)) {
      this.pendingKickFoot = null;
      return;
    }

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);

    // The named socket is the foot contact point. Account for the ball radius
    // and a small shoe/contact margin, rather than using a broad player-radius test.
    const contactDistance = this.contactTarget.distanceTo(this.ballWorld);
    if (contactDistance > this.ballRadius + 0.22) return;

    const previousFootPosition = foot === 'right'
      ? this.previousRightFootPosition
      : this.previousLeftFootPosition;

    this.socketVelocity
      .copy(this.contactTarget)
      .sub(previousFootPosition)
      .multiplyScalar(1 / Math.max(delta, 0.001));

    const facing = this.forward.set(0, 0, 1).applyAxisAngle(
      this.up,
      this.currentPlayerYaw,
    );

    this.kickDirection
      .set(this.socketVelocity.x, 0, this.socketVelocity.z)
      .multiplyScalar(0.58)
      .addScaledVector(this.currentVelocity, 0.17)
      .addScaledVector(facing, 0.25);

    if (this.kickDirection.lengthSq() < 0.04) {
      this.kickDirection.copy(facing);
    }
    this.kickDirection.normalize();

    const power = THREE.MathUtils.clamp(
      4.8 + this.socketVelocity.length() * 0.18,
      4.5,
      7,
    );
    const lift = THREE.MathUtils.clamp(
      0.35 + Math.max(0, this.socketVelocity.y) * 0.08,
      0.35,
      1.05,
    );

    this.ballBody.applyImpulse({
      x: this.kickDirection.x * power,
      y: lift,
      z: this.kickDirection.z * power,
    }, true);

    this.pendingKickFoot = null;
    this.lastDribbleTouch = this.elapsed;
  }

  private tryDribbleTouch(_delta: number): void {
    if (this.elapsed - this.lastDribbleTouch < 0.18) return;

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);

    const hasRight = this.getSocketContactTarget(
      this.rightFootSocket,
      this.contactTarget,
    );
    const rightDistance = hasRight
      ? this.contactTarget.distanceTo(this.ballWorld)
      : Number.POSITIVE_INFINITY;

    const hasLeft = this.getSocketContactTarget(
      this.leftFootSocket,
      this.socketWorld,
    );
    const leftDistance = hasLeft
      ? this.socketWorld.distanceTo(this.ballWorld)
      : Number.POSITIVE_INFINITY;

    const closestDistance = Math.min(rightDistance, leftDistance);
    if (closestDistance > this.ballRadius + 0.22) return;

    const direction = this.currentVelocity.lengthSq() > 0.05
      ? this.movementDirection
      : this.forward.set(0, 0, 1).applyAxisAngle(this.up, this.currentPlayerYaw);

    this.ballBody.applyImpulse({
      x: direction.x * 0.34,
      y: 0.018,
      z: direction.z * 0.34,
    }, true);

    this.lastDribbleTouch = this.elapsed;
  }

  private captureFootSocketPositions(): void {
    if (this.getSocketContactTarget(this.rightFootSocket, this.contactTarget)) {
      this.previousRightFootPosition.copy(this.contactTarget);
    }
    if (this.getSocketContactTarget(this.leftFootSocket, this.contactTarget)) {
      this.previousLeftFootPosition.copy(this.contactTarget);
    }
  }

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
    this.pendingKickFoot = null;
    this.animationController.cancelOneShot();
    this.animationController.update(0, 'idle', 1);

    this.lastDribbleTouch = this.elapsed;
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
    });
  }
}
