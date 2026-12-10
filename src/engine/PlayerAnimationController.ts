import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

export type LocomotionState =
  | 'idle'
  | 'walk'
  | 'jog'
  | 'run'
  | 'sprint'
  | 'dribble';

export type KickFoot = 'right' | 'left';
export type PlayerAction =
  | 'receive'
  | 'header'
  | 'turnWithBall'
  | 'passRight'
  | 'passLeft'
  | 'shootRight'
  | 'shootLeft';

type AnimationKey = LocomotionState | PlayerAction;

type AnimationAsset = {
  key: AnimationKey;
  file: string;
  loop: boolean;
};

const ANIMATION_DIRECTORY = '/assets/player/animations/';

const ANIMATION_ASSETS: AnimationAsset[] = [
  { key: 'idle', file: 'Offensive Idle.fbx', loop: true },
  { key: 'jog', file: 'Jog Forward.fbx', loop: true },
  { key: 'run', file: 'Jog Forward (1).fbx', loop: true },
  { key: 'receive', file: 'Receive.fbx', loop: false },
  { key: 'header', file: 'Header.fbx', loop: false },
  { key: 'turnWithBall', file: 'Soccer Spin.fbx', loop: false },
  { key: 'passRight', file: 'Soccer Pass.fbx', loop: false },
  { key: 'passLeft', file: 'Soccer Pass (1).fbx', loop: false },
  { key: 'shootRight', file: 'Strike Foward Jog.fbx', loop: false },
  { key: 'shootLeft', file: 'Strike Foward Jog (1).fbx', loop: false },
];

// Mixamo's source rig uses names like mixamorig:LeftUpLeg. The target GLB
// uses custom names such as LeftUpperLeg and RightLowerLeg.
const MIXAMO_ALIASES: Record<string, string[]> = {
  leftupperleg: ['LeftUpLeg', 'LeftUpperLeg'],
  rightupperleg: ['RightUpLeg', 'RightUpperLeg'],
  leftlowerleg: ['LeftLeg', 'LeftLowerLeg'],
  rightlowerleg: ['RightLeg', 'RightLowerLeg'],
  leftupperarm: ['LeftArm', 'LeftUpperArm'],
  rightupperarm: ['RightArm', 'RightUpperArm'],
  leftlowerarm: ['LeftForeArm', 'LeftLowerArm'],
  rightlowerarm: ['RightForeArm', 'RightLowerArm'],
  leftclavicle: ['LeftShoulder', 'LeftClavicle'],
  rightclavicle: ['RightShoulder', 'RightClavicle'],
  pelvis: ['Hips', 'Pelvis'],
  hips: ['Hips', 'Pelvis'],
  spine: ['Spine'],
  // The custom MYFC rig merges Mixamo Spine1/Spine2 into one Chest joint.
  chest: ['Spine2', 'Spine1'],
  spine1: ['Spine1', 'Spine2'],
  spine2: ['Spine2', 'Spine3'],
  spine3: ['Spine3'],
  neck: ['Neck'],
  head: ['Head'],
  leftshoulder: ['LeftShoulder'],
  rightshoulder: ['RightShoulder'],
  lefthand: ['LeftHand'],
  righthand: ['RightHand'],
  leftfoot: ['LeftFoot'],
  rightfoot: ['RightFoot'],
  lefttoes: ['LeftToeBase'],
  righttoes: ['RightToeBase'],
  lefttoebase: ['LeftToeBase'],
  righttoebase: ['RightToeBase'],
};

const LOCOMOTION_FALLBACKS: Record<LocomotionState, AnimationKey[]> = {
  idle: ['idle', 'jog'],
  walk: ['jog', 'run'],
  jog: ['jog', 'run'],
  run: ['run', 'jog'],
  sprint: ['run', 'jog'],
  dribble: ['jog', 'run'],
};

const FADE_SECONDS = 0.2;
const ACTION_FADE_SECONDS = 0.1;
const MAX_PLAYBACK_RATE = 1.3;

function waitForBrowserIdle(): Promise<void> {
  return new Promise((resolve) => {
    const idleWindow = window as unknown as {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    };
    if (idleWindow.requestIdleCallback) {
      idleWindow.requestIdleCallback(resolve, { timeout: 1200 });
    } else {
      window.setTimeout(resolve, 32);
    }
  });
}

function normalizeBoneName(name: string): string {
  return name
    .replace(/^mixamorig[:_]?/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

function findSourceBoneName(
  targetBoneName: string,
  sourceBones: THREE.Bone[],
): string | undefined {
  const candidates = [
    ...(MIXAMO_ALIASES[normalizeBoneName(targetBoneName)] ?? []),
    targetBoneName,
  ].map(normalizeBoneName);

  for (const candidate of candidates) {
    const match = sourceBones.find(
      (bone) => normalizeBoneName(bone.name) === candidate,
    );
    if (match) return match.name;
  }

  return undefined;
}

function collectTargetSkins(root: THREE.Object3D): THREE.SkinnedMesh[] {
  const skins: THREE.SkinnedMesh[] = [];

  root.traverse((object) => {
    const mesh = object as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.skeleton) return;

    const sharesSkeleton = skins.some((existing) => {
      const a = existing.skeleton.bones;
      const b = mesh.skeleton.bones;
      return a.length === b.length && a.every((bone, index) => bone === b[index]);
    });

    if (!sharesSkeleton) skins.push(mesh);
  });

  return skins;
}

function collectSourceSkeleton(root: THREE.Object3D): THREE.Skeleton {
  const skinnedMeshes: THREE.SkinnedMesh[] = [];
  const bones: THREE.Bone[] = [];

  root.traverse((object) => {
    const candidate = object as THREE.SkinnedMesh;
    if (candidate.isSkinnedMesh && candidate.skeleton) {
      skinnedMeshes.push(candidate);
    }

    const bone = object as THREE.Bone;
    if (bone.isBone) bones.push(bone);
  });

  if (skinnedMeshes.length > 0) return skinnedMeshes[0].skeleton;
  if (bones.length === 0) {
    throw new Error('FBX contains no usable skeleton.');
  }

  return new THREE.Skeleton(bones);
}

function disposeSource(root: THREE.Object3D): void {
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();

    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];

    for (const material of materials) material?.dispose();
  });
}

export class PlayerAnimationController {
  private readonly loader = new FBXLoader();
  private readonly mixers: THREE.AnimationMixer[] = [];
  private readonly clips = new Map<AnimationKey, THREE.AnimationClip[]>();
  private readonly actions = new Map<AnimationKey, THREE.AnimationAction[]>();

  private activeLocomotion: LocomotionState = 'idle';
  private activeLocomotionKey: AnimationKey | null = null;
  private activeLocomotionActions: THREE.AnimationAction[] = [];
  private oneShotKey: PlayerAction | null = null;
  private oneShotActions: THREE.AnimationAction[] = [];
  private oneShotRemaining = 0;
  private savedLocomotionPhase = 0;
  private playbackRate = 1;
  private requestedPlaybackRate = 1;
  private loadedCount = 0;
  private targetSkins: THREE.SkinnedMesh[] = [];
  private playerRoot: THREE.Object3D | null = null;
  private disposed = false;

  get isOneShotPlaying(): boolean {
    return this.oneShotKey !== null;
  }

  get activeAction(): PlayerAction | null {
    return this.oneShotKey;
  }

  get loadedAnimationCount(): number {
    return this.loadedCount;
  }

  get totalAnimationCount(): number {
    return ANIMATION_ASSETS.length;
  }

  get loadedAnimationNames(): string[] {
    return [...this.clips.keys()];
  }

  async load(
    playerRoot: THREE.Object3D,
    assetsToLoad: AnimationAsset[] = ANIMATION_ASSETS.filter((asset) => asset.key === 'idle' || asset.key === 'jog'),
    yieldBetweenAssets = false,
  ): Promise<string[]> {
    if (this.disposed) return [];

    if (this.targetSkins.length === 0) {
      const targetSkins = collectTargetSkins(playerRoot);
      if (targetSkins.length === 0) {
        throw new Error(
          'Player GLB is not rigged: no SkinnedMesh with a bound skeleton was found. ' +
          'A static OBJ/GLB cannot be animated by FBX clips; export the player with an armature and skin weights.',
        );
      }

      this.playerRoot = playerRoot;
      this.targetSkins = targetSkins;
      // A single mixer per unique skeleton avoids duplicate animation work.
      this.mixers.push(...targetSkins.map((skin) => new THREE.AnimationMixer(skin)));
    }

    const targetSkins = this.targetSkins;
    const missing: string[] = [];

    // Heavy action clips are fetched by a worker first, then parsed one-at-a-time
    // when the browser has idle time. This keeps the first playable frame early.
    for (const asset of assetsToLoad) {
      if (this.disposed) break;
      if (this.clips.has(asset.key)) continue;
      if (yieldBetweenAssets) await waitForBrowserIdle();

      let source: THREE.Group | null = null;

      try {
        source = await this.loader.loadAsync(ANIMATION_DIRECTORY + asset.file);
        if (this.disposed) {
          disposeSource(source);
          source = null;
          break;
        }

        const rawClip = (source as THREE.Group & {
          animations?: THREE.AnimationClip[];
        }).animations?.[0];

        if (!rawClip || rawClip.duration <= 0 || rawClip.tracks.length === 0) {
          throw new Error('FBX contains no usable animation clip.');
        }

        const sourceSkeleton = collectSourceSkeleton(source);
        const sourceBones = sourceSkeleton.bones;
        const clipsForTarget: THREE.AnimationClip[] = [];

        for (const targetSkin of targetSkins) {
          const boneMap = new Map<string, string>();

          for (const targetBone of targetSkin.skeleton.bones) {
            const sourceName = findSourceBoneName(targetBone.name, sourceBones);
            if (sourceName) boneMap.set(targetBone.name, sourceName);
          }

          const mappedCount = boneMap.size;
          const targetBoneCount = targetSkin.skeleton.bones.length;
          const minimumMapped = Math.max(8, Math.ceil(targetBoneCount * 0.45));

          if (mappedCount < minimumMapped) {
            throw new Error(
              'Only ' + mappedCount + '/' + targetBoneCount +
              ' bones matched. This clip is not compatible with the player rig.',
            );
          }

          // The foot bones must be present: ball contact is sampled from the
          // animated Socket_Ball_Foot_L and Socket_Ball_Foot_R nodes.
          for (const requiredName of ['LeftFoot', 'RightFoot']) {
            const targetBone = targetSkin.skeleton.bones.find(
              (bone) => normalizeBoneName(bone.name) === normalizeBoneName(requiredName),
            );
            if (targetBone && !boneMap.has(targetBone.name)) {
              throw new Error('FBX is missing the animated ' + requiredName + ' bone.');
            }
          }

          const hipName =
            boneMap.get('Hips') ??
            boneMap.get('Pelvis') ??
            sourceBones.find((bone) => /hips|pelvis/i.test(bone.name))?.name ??
            'hip';

          const retargeted = SkeletonUtils.retargetClip(
            targetSkin,
            sourceSkeleton,
            rawClip,
            {
              fps: 30,
              getBoneName: (bone: THREE.Bone) =>
                boneMap.get(bone.name) ?? bone.name,
              hip: hipName,
              hipInfluence: new THREE.Vector3(0, 1, 0),
              preserveBoneMatrix: true,
              useTargetMatrix: false,
              useFirstFramePosition: false,
            },
          );

          retargeted.name = asset.key;
          retargeted.optimize();
          clipsForTarget.push(retargeted);
        }

        this.clips.set(asset.key, clipsForTarget);
        this.loadedCount += 1;
      } catch (error) {
        missing.push(asset.file);
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[MYFC] Skipped ' + asset.file + ': ' + message);
      } finally {
        if (source) disposeSource(source);
      }
    }

    if (this.disposed) {
      this.clips.clear();
      return missing;
    }

    for (const [key, clipsForTarget] of this.clips) {
      if (this.actions.has(key)) continue;
      const actionsForKey = clipsForTarget.map((clip, index) => {
        const action = this.mixers[index].clipAction(clip);
        action.enabled = true;
        action.setEffectiveWeight(0);
        return action;
      });

      this.actions.set(key, actionsForKey);
    }

    if (this.activeLocomotionActions.length === 0) {
      this.transitionLocomotion('idle');
    }
    return missing;
  }

  getPendingAssetUrls(): string[] {
    return ANIMATION_ASSETS
      .filter((asset) => asset.key !== 'idle' && asset.key !== 'jog' && !this.clips.has(asset.key))
      .map((asset) => ANIMATION_DIRECTORY + asset.file);
  }

  async loadRemaining(): Promise<string[]> {
    if (!this.playerRoot || this.disposed) return [];
    const actionAssets = ANIMATION_ASSETS.filter((asset) => asset.key !== 'idle' && asset.key !== 'jog');
    return this.load(this.playerRoot, actionAssets, true);
  }

  update(
    delta: number,
    locomotion: LocomotionState,
    playbackRate: number,
  ): void {
    if (this.disposed) return;

    this.activeLocomotion = locomotion;
    this.requestedPlaybackRate = THREE.MathUtils.clamp(
      playbackRate,
      0.65,
      MAX_PLAYBACK_RATE,
    );

    const smoothing = 1 - Math.exp(-delta * 7);
    this.playbackRate +=
      (this.requestedPlaybackRate - this.playbackRate) * smoothing;

    if (!this.oneShotKey) this.transitionLocomotion(locomotion);

    for (const action of this.activeLocomotionActions) {
      action.setEffectiveTimeScale(this.playbackRate);
    }

    if (this.oneShotKey) {
      this.oneShotRemaining -= delta;
      if (this.oneShotRemaining <= 0) this.finishOneShot();
    }

    for (const mixer of this.mixers) mixer.update(delta);
  }

  getActionDuration(action: PlayerAction): number {
    return this.actions.get(action)?.[0]?.getClip().duration ?? 0;
  }

  playAction(action: PlayerAction): boolean {
    const nextActions = this.actions.get(action);
    if (!nextActions?.length) return false;

    const currentAction = this.activeLocomotionActions[0];
    if (currentAction) {
      const duration = currentAction.getClip().duration;
      this.savedLocomotionPhase =
        duration > 0 ? (currentAction.time % duration) / duration : 0;

      for (const locomotionAction of this.activeLocomotionActions) {
        locomotionAction.fadeOut(ACTION_FADE_SECONDS);
      }
    }

    if (this.oneShotKey) {
      for (const existingAction of this.oneShotActions) existingAction.stop();
    }

    this.oneShotKey = action;
    this.oneShotActions = nextActions;
    this.oneShotRemaining = Math.max(0.1, nextActions[0].getClip().duration);

    for (const nextAction of nextActions) {
      nextAction.stop();
      nextAction.reset();
      nextAction.setLoop(THREE.LoopOnce, 1);
      nextAction.clampWhenFinished = false;
      nextAction.enabled = true;
      nextAction.setEffectiveTimeScale(1);
      nextAction.setEffectiveWeight(0);
      nextAction.fadeIn(ACTION_FADE_SECONDS);
      nextAction.play();
    }

    return true;
  }

  playPass(foot: KickFoot): boolean {
    return this.playAction(foot === 'right' ? 'passRight' : 'passLeft');
  }

  playShot(foot: KickFoot): boolean {
    return this.playAction(foot === 'right' ? 'shootRight' : 'shootLeft');
  }

  playShoot(foot: KickFoot): boolean {
    return this.playShot(foot);
  }

  getPassDuration(foot: KickFoot): number {
    return this.getActionDuration(foot === 'right' ? 'passRight' : 'passLeft');
  }

  getShootDuration(foot: KickFoot): number {
    return this.getActionDuration(foot === 'right' ? 'shootRight' : 'shootLeft');
  }

  getHeaderDuration(): number {
    return this.getActionDuration('header');
  }

  playHeader(): boolean {
    return this.playAction('header');
  }

  playReceive(): boolean {
    return this.playAction('receive');
  }

  playTurn(): boolean {
    return this.playAction('turnWithBall');
  }

  playKick(foot: KickFoot): boolean {
    return this.playShot(foot);
  }

  cancelOneShot(): void {
    if (!this.oneShotKey) return;
    this.finishOneShot();
  }

  dispose(): void {
    this.disposed = true;

    for (const mixer of this.mixers) {
      mixer.stopAllAction();
      mixer.uncacheRoot(mixer.getRoot());
    }

    this.mixers.length = 0;
    this.actions.clear();
    this.clips.clear();
    this.activeLocomotionActions.length = 0;
    this.oneShotActions.length = 0;
  }

  private resolveAvailableKey(state: LocomotionState): AnimationKey | null {
    return (
      LOCOMOTION_FALLBACKS[state].find((key) => this.actions.has(key)) ?? null
    );
  }

  private transitionLocomotion(state: LocomotionState): void {
    const nextKey = this.resolveAvailableKey(state);
    if (!nextKey) return;

    const nextActions = this.actions.get(nextKey);
    if (!nextActions?.length) return;
    if (nextKey === this.activeLocomotionKey) return;

    const previousAction = this.activeLocomotionActions[0];
    const previousDuration = previousAction?.getClip().duration ?? 0;
    const phase = previousDuration > 0
      ? (previousAction!.time % previousDuration) / previousDuration
      : this.savedLocomotionPhase;

    for (const action of nextActions) {
      action.stop();
      action.reset();
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;

      const duration = action.getClip().duration;
      action.time = duration > 0 ? phase * duration : 0;
      action.enabled = true;
      action.setEffectiveTimeScale(this.playbackRate);
      action.setEffectiveWeight(0);
      action.play();
    }

    nextActions.forEach((action, index) => {
      const previous = this.activeLocomotionActions[index];
      if (previous) {
        action.crossFadeFrom(previous, FADE_SECONDS, false);
      } else {
        action.fadeIn(FADE_SECONDS);
      }
    });

    this.activeLocomotionKey = nextKey;
    this.activeLocomotionActions = nextActions;
  }

  private finishOneShot(): void {
    for (const action of this.oneShotActions) {
      action.fadeOut(ACTION_FADE_SECONDS);
    }

    this.oneShotKey = null;
    this.oneShotActions = [];
    this.oneShotRemaining = 0;

    const key = this.resolveAvailableKey(this.activeLocomotion);
    const actions = key ? this.actions.get(key) : undefined;
    if (!key || !actions?.length) return;

    this.activeLocomotionKey = key;
    this.activeLocomotionActions = actions;

    for (const action of actions) {
      action.stop();
      action.reset();
      action.setLoop(THREE.LoopRepeat, Infinity);
      action.clampWhenFinished = false;

      const duration = action.getClip().duration;
      action.time = duration > 0 ? this.savedLocomotionPhase * duration : 0;
      action.enabled = true;
      action.setEffectiveTimeScale(this.playbackRate);
      action.setEffectiveWeight(0);
      action.fadeIn(FADE_SECONDS);
      action.play();
    }
  }
}
