import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export type HudSnapshot = {
  status: string;
  playerSpeed: number;
  ballSpeed: number;
  distanceToBall: number;
  movement: string;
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
const BALL_RADIUS = 0.11;
const BALL_MASS = 0.43;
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

  private ballRadius = BALL_RADIUS;
  private world!: RAPIER.World;
  private playerBody!: RAPIER.RigidBody;
  private playerCollider!: RAPIER.Collider;
  private characterController!: RAPIER.KinematicCharacterController;
  private ballBody!: RAPIER.RigidBody;

  private playerVisual = new THREE.Group();
  private ballVisual = new THREE.Group();
  private playerMixer: THREE.AnimationMixer | null = null;
  private idleAction: THREE.AnimationAction | null = null;
  private kickAction: THREE.AnimationAction | null = null;
  private rightFootSocket: THREE.Object3D | null = null;
  private leftFootSocket: THREE.Object3D | null = null;
  private headSocket: THREE.Object3D | null = null;
  private readonly gaitBones: Array<{ bone: THREE.Bone; restX: number; phase: number }> = [];

  private running = false;
  private disposed = false;
  private frameHandle = 0;
  private accumulator = 0;
  private kickRequested = false;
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
    this.createPitch();
    this.resize();

    window.addEventListener('resize', this.resize);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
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

    this.status = 'Ready · WASD to move';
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

    this.playerMixer?.stopAllAction();
    this.world?.free();
    this.renderer.dispose();
  }

  private createLighting(): void {
    this.scene.add(new THREE.HemisphereLight(0xe7f1e7, 0x29442f, 2.0));

    const keyLight = new THREE.DirectionalLight(0xfff4dc, 1.5);
    keyLight.position.set(-7, 14, 8);
    this.scene.add(keyLight);
  }

  private createPitch(): void {
    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 60),
      new THREE.MeshStandardMaterial({
        color: 0x347744,
        roughness: 1,
        metalness: 0,
      }),
    );
    grass.rotation.x = -Math.PI / 2;
    grass.position.y = -0.105;
    this.scene.add(grass);

    const lineMaterial = new THREE.LineBasicMaterial({
      color: 0xd8e8d8,
      transparent: true,
      opacity: 0.58,
    });
    const points = [
      new THREE.Vector3(-18, 0.006, -12),
      new THREE.Vector3(18, 0.006, -12),
      new THREE.Vector3(18, 0.006, 12),
      new THREE.Vector3(-18, 0.006, 12),
      new THREE.Vector3(-18, 0.006, -12),
      new THREE.Vector3(0, 0.006, -12),
      new THREE.Vector3(0, 0.006, 12),
    ];
    const fieldLines = new THREE.BufferGeometry().setFromPoints(points);
    this.scene.add(new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints([
        points[0], points[1], points[1], points[2],
        points[2], points[3], points[3], points[4],
        points[5], points[6],
      ]),
      lineMaterial,
    ));
    fieldLines.dispose();

    const centreCircle = new THREE.Mesh(
      new THREE.RingGeometry(2.95, 3, 48),
      new THREE.MeshBasicMaterial({ color: 0xd8e8d8, transparent: true, opacity: 0.58, side: THREE.DoubleSide }),
    );
    centreCircle.rotation.x = -Math.PI / 2;
    centreCircle.position.y = 0.008;
    this.scene.add(centreCircle);
  }

  private createPhysicsBodies(): void {
    const groundBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.1, 0),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(30, 0.1, 30).setFriction(0.9),
      groundBody,
    );

    this.playerBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(0, PLAYER_BODY_CENTER, 0),
    );
    this.playerCollider = this.world.createCollider(
      RAPIER.ColliderDesc.capsule(0.68, 0.22)
        .setFriction(0)
        .setMass(1),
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
        .setLinearDamping(0.12)
        .setAngularDamping(0.08)
        .setCcdEnabled(true),
    );
    this.world.createCollider(
      RAPIER.ColliderDesc.ball(this.ballRadius)
        .setMass(BALL_MASS)
        .setFriction(0.72)
        .setRestitution(0.28),
      this.ballBody,
    );
  }

  private async loadAssets(): Promise<void> {
    const [playerGltf, ballGltf] = await Promise.all([
      this.loader.loadAsync('/assets/player/NPC_Ismail_11.glb'),
      this.loader.loadAsync('/assets/ball/soccer_ball_low-poly_pbr.glb'),
    ]);

    this.playerVisual = new THREE.Group();
    this.playerVisual.add(playerGltf.scene);
    this.scene.add(this.playerVisual);

    this.playerMixer = new THREE.AnimationMixer(playerGltf.scene);
    const idleClip = playerGltf.animations.find((clip) => clip.name === 'Idle');
    const kickClip = playerGltf.animations.find((clip) => clip.name === 'Kick_R');

    if (idleClip) {
      this.idleAction = this.playerMixer.clipAction(idleClip);
      this.idleAction.play();
    }

    if (kickClip) {
      this.kickAction = this.playerMixer.clipAction(kickClip);
      this.kickAction.setLoop(THREE.LoopOnce, 1);
      this.kickAction.clampWhenFinished = false;
      this.playerMixer.addEventListener('finished', () => {
        this.kickAction?.fadeOut(0.1);
        this.idleAction?.reset().fadeIn(0.14).play();
      });
    }

    this.rightFootSocket = playerGltf.scene.getObjectByName(SOCKETS.rightFoot) ?? null;
    this.leftFootSocket = playerGltf.scene.getObjectByName(SOCKETS.leftFoot) ?? null;
    this.headSocket = playerGltf.scene.getObjectByName(SOCKETS.head) ?? null;

    if (!this.rightFootSocket || !this.leftFootSocket || !this.headSocket) {
      throw new Error('Player GLB is missing one or more named ball sockets.');
    }

    this.captureGaitBones(playerGltf.scene);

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

    this.syncVisuals();
  }

  private captureGaitBones(model: THREE.Object3D): void {
    const names = [
      { name: 'LeftUpperLeg', phase: 0 },
      { name: 'RightUpperLeg', phase: Math.PI },
      { name: 'LeftLowerLeg', phase: Math.PI / 2 },
      { name: 'RightLowerLeg', phase: -Math.PI / 2 },
    ];

    for (const item of names) {
      const bone = model.getObjectByName(item.name) as THREE.Bone | undefined;
      if (bone) {
        this.gaitBones.push({
          bone,
          restX: bone.rotation.x,
          phase: item.phase,
        });
      }
    }
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const key = event.key.toLowerCase();
    if (key === ' ' || key.startsWith('arrow')) event.preventDefault();
    this.keys.add(key);

    if (key === ' ' && !event.repeat) this.kickRequested = true;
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
    this.accumulator += frameDelta;

    while (this.accumulator >= FIXED_STEP) {
      this.fixedUpdate(FIXED_STEP);
      this.accumulator -= FIXED_STEP;
    }

    this.playerMixer?.update(frameDelta);
    this.updateTemporaryGait();
    this.syncVisuals();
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

    this.movementDirection.set(x, 0, z);
    const moving = this.movementDirection.lengthSq() > 0;
    if (moving) this.movementDirection.normalize();

    const sprinting = moving && this.keys.has('shift');
    const speed = sprinting ? PLAYER_SPRINT_SPEED : PLAYER_SPEED;
    this.movementLabel = moving ? (sprinting ? 'Sprint' : 'Run test') : 'Idle';

    const current = this.playerBody.translation();
    const desired = {
      x: this.movementDirection.x * speed * delta,
      y: 0,
      z: this.movementDirection.z * speed * delta,
    };

    this.characterController.computeColliderMovement(this.playerCollider, desired);
    const corrected = this.characterController.computedMovement();
    this.playerBody.setNextKinematicTranslation({
      x: current.x + corrected.x,
      y: current.y + corrected.y,
      z: current.z + corrected.z,
    });

    if (moving && !this.kickAction?.isRunning()) {
      this.playerVisual.rotation.y = Math.atan2(
        this.movementDirection.x,
        this.movementDirection.z,
      );
    }

    this.world.step();
    this.elapsed += delta;

    if (this.kickRequested) {
      this.kickRequested = false;
      this.kickBallFromRightFoot();
    }

    if (moving && !this.kickAction?.isRunning()) {
      this.tryDribbleTouch(delta);
    }
  }

  private updateTemporaryGait(): void {
    const moving = this.movementDirection.lengthSq() > 0;
    const kicking = this.kickAction?.isRunning() ?? false;
    const amount = moving && !kicking ? 0.52 : 0;
    const frequency = this.keys.has('shift') ? 11.5 : 9;

    for (const item of this.gaitBones) {
      const swing = Math.sin(this.elapsed * frequency + item.phase) * amount;
      const kneeBend = item.bone.name.includes('LowerLeg')
        ? Math.max(0, swing) * 0.85
        : swing;
      item.bone.rotation.x = item.restX + kneeBend;
    }

    if (this.playerVisual.children[0]) {
      this.playerVisual.children[0].updateWorldMatrix(true, true);
    }
  }

  private getSocketContactTarget(
    socket: THREE.Object3D | null,
    target: THREE.Vector3,
  ): boolean {
    if (!socket) return false;

    socket.updateWorldMatrix(true, false);
    socket.getWorldPosition(target);

    const facing = this.forward.set(0, 0, 1).applyAxisAngle(
      this.up,
      this.playerVisual.rotation.y,
    );
    target.addScaledVector(facing, this.ballRadius);
    return true;
  }

  private kickBallFromRightFoot(): void {
    const playerPosition = this.playerBody.translation();
    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);

    if (this.getSocketContactTarget(this.rightFootSocket, this.contactTarget)) {
      const contactDistance = this.contactTarget.distanceTo(this.ballWorld);

      if (contactDistance <= 1.05) {
        const facing = this.forward.set(0, 0, 1).applyAxisAngle(
          this.up,
          this.playerVisual.rotation.y,
        );
        this.ballBody.applyImpulse({
          x: facing.x * 4.5,
          y: 0.95,
          z: facing.z * 4.5,
        }, true);
      }
    }

    if (this.kickAction && this.playerMixer) {
      this.kickAction.reset();
      this.kickAction.fadeIn(0.08).play();
      this.idleAction?.fadeOut(0.08);
    }

    this.playerVisual.position.set(
      playerPosition.x,
      playerPosition.y - PLAYER_BODY_CENTER,
      playerPosition.z,
    );
  }

  private tryDribbleTouch(_delta: number): void {
    if (this.elapsed - this.lastDribbleTouch < 0.24) return;

    const ballPosition = this.ballBody.translation();
    this.ballWorld.set(ballPosition.x, ballPosition.y, ballPosition.z);

    const rightDistance = this.getSocketContactTarget(
      this.rightFootSocket,
      this.contactTarget,
    ) ? this.contactTarget.distanceTo(this.ballWorld) : Number.POSITIVE_INFINITY;

    const leftDistance = this.getSocketContactTarget(
      this.leftFootSocket,
      this.socketWorld,
    ) ? this.socketWorld.distanceTo(this.ballWorld) : Number.POSITIVE_INFINITY;

    const closestDistance = Math.min(rightDistance, leftDistance);
    if (closestDistance > 0.34) return;

    const direction = this.movementDirection.lengthSq() > 0
      ? this.movementDirection
      : this.temporaryVector.set(0, 0, 1).applyAxisAngle(this.up, this.playerVisual.rotation.y);

    this.ballBody.applyImpulse({
      x: direction.x * 0.48,
      y: 0.025,
      z: direction.z * 0.48,
    }, true);

    this.lastDribbleTouch = this.elapsed;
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
    this.playerVisual.rotation.set(0, 0, 0);
    this.kickAction?.stop();
    this.idleAction?.reset().fadeIn(0.12).play();
    this.lastDribbleTouch = this.elapsed;
    this.movementLabel = 'Idle';
  }

  private syncVisuals(): void {
    const playerPosition = this.playerBody.translation();
    this.playerVisual.position.set(
      playerPosition.x,
      playerPosition.y - PLAYER_BODY_CENTER,
      playerPosition.z,
    );

    const ballPosition = this.ballBody.translation();
    this.ballVisual.position.set(
      ballPosition.x,
      ballPosition.y,
      ballPosition.z,
    );
  }

  private updateCamera(delta: number): void {
    const playerPosition = this.playerBody.translation();
    this.cameraTarget.set(
      playerPosition.x + Math.sin(this.playerVisual.rotation.y) * 0.5,
      playerPosition.y + 0.35,
      playerPosition.z + Math.cos(this.playerVisual.rotation.y) * 0.5,
    );
    this.cameraDesired.set(
      playerPosition.x - Math.sin(this.playerVisual.rotation.y) * 6.3,
      playerPosition.y + 3.0,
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

    const playerVelocity = this.movementDirection.length()
      * (this.keys.has('shift') ? PLAYER_SPRINT_SPEED : PLAYER_SPEED);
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
