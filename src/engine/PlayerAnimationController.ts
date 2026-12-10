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
export type BallAction = 'pass' | 'shoot';
export type TurnDirection = 'left' | 'right';

type AnimationKey =
  | LocomotionState
  | 'passRight'
  | 'passLeft'
  | 'shootRight'
  | 'shootLeft'
  | 'turnRight'
  | 'turnLeft'
  | 'header'
  | 'receive';

type AnimationAsset = {
  key: AnimationKey;
  file: string;
};

const ANIMATION_DIRECTORY = '/assets/player/animations/';

const ANIMATION_ASSETS: AnimationAsset[] = [
  { key: 'idle', file: 'Offensive Idle.fbx' },
  { key: 'jog', file: 'Jog Forward.fbx' },
  { key: 'run', file: 'Jog Forward (1).fbx' },
  { key: 'passRight', file: 'Soccer Pass.fbx' },
  { key: 'passLeft', file: 'Soccer Pass (1).fbx' },
  { key: 'turnRight', file: 'Soccer Spin.fbx' },
  { key: 'shootRight', file: 'Strike Foward Jog.fbx' },
  { key: 'shootLeft', file: 'Strike Foward Jog (1).fbx' },
  { key: 'header', file: 'Header.fbx' },
  { key: 'receive', file: 'Receive.fbx' },
];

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
  lefttoebase: ['LeftToeBase'],
  righttoebase: ['RightToeBase'],
};

const FADE_SECONDS = 0.18;
const ACTION_FADE_SECONDS = 0.09;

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
  const aliases = MIXAMO_ALIASES[normalizeBoneName(targetBoneName)] ?? [];
  const candidates = [...aliases, targetBoneName].map(normalizeBoneName);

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
    const mesh = object as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh && mesh.skeleton) skinnedMeshes.push(mesh);

    const bone = object as THREE.Bone;
    if (bone.isBone) bones.push(bone);
  });

  if (skinnedMeshes.length > 0) return skinnedMeshes[0].skeleton;
  if (bones.length === 0) {
    throw new Error('FBX contains no usable skeleton. Export it with its armature.');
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

function mirrorSideName(name: string): string {
  return name
    .replace(/Left(?=[A-Z])/g, '__MYFC_RIGHT__')
    .replace(/Right(?=[A-Z])/g, 'Left')
    .replace(/__MYFC_RIGHT__/g, 'Right');
}

/**
 * Mirror a retargeted clip over the player's local sagittal plane.
 * Left/right bones are exchanged; quaternion and position tracks are reflected.
 */
function mirrorClip(source: THREE.AnimationClip, name: string): THREE.AnimationClip {
  const tracks = source.tracks.map((original) => {
    const track = original.clone();
    track.name = mirrorSideName(track.name);

    if (track.name.endsWith('.quaternion')) {
      for (let i = 0; i < track.values.length; i += 4) {
        track.values[i + 1] *= -1;
        track.values[i + 2] *= -1;
      }
    } else if (track.name.endsWith('.position')) {
      for (let i = 0; i < track.values.length; i += 3) {
        track.values[i] *= -1;
      }
    }

    return track;
  });

  const mirrored = new THREE.AnimationClip(name, source.duration, tracks);
  mirrored.optimize();
  return mirrored;
}

const LOCOMOTION_CLIP: Record<LocomotionState, AnimationKey> = {
  idle: 'idle',
  walk: 'jog',
  jog: 'jog',
  run: 'run',
  sprint: 'run',
  dribble: 'jog',
};

export class PlayerAnimationController {
  private readonly loader = new FBXLoader();
  private readonly mixers: THREE.AnimationMixer[] = [];
  private readonly clips = new Map<AnimationKey, THREE.AnimationClip[]>();
  private readonly actions = new Map<AnimationKey, THREE.AnimationAction[]>();

  private activeLocomotion: LocomotionState = 'idle';
  private activeLocomotionKey: AnimationKey | null = null;
  private activeLocomotionActions: THREE.AnimationAction[] = [];
  private oneShotKey: AnimationKey | null = null;
  private oneShotActions: THREE.AnimationAction[] = [];
  private oneShotRemaining = 0;
  private savedLocomotionPhase = 0;
  private playbackRate = 1;
  private requestedPlaybackRate = 1;
  private loadedCount = 0;
  private disposed = false;

  get isOneShotPlaying(): boolean {
    return this.oneShotKey !== null;
  }

  get loadedAnimationCount(): number {
    return this.loadedCount;
  }

  get totalAnimationCount(): number {
    return ANIMATION_ASSETS.length;
  }

  async load(playerRoot: THREE.Object3D): Promise<string[]> {
    if (this.disposed) return [];

    const targetSkins = collectTargetSkins(playerRoot);
    if (targetSkins.length === 0) {
      throw new Error('Player GLB has no skinned mesh to receive FBX animations.');
    }

    this.mixers.push(...targetSkins.map((skin) => new THREE.AnimationMixer(skin)));
    const missing: string[] = [];

    // Process a single FBX at a time. Some downloads include 19 unnecessary mesh
    // groups; those meshes are disposed immediately after their animation is retargeted.
    for (const asset of ANIMATION_ASSETS) {
      if (this.disposed) break;

      let source: THREE.Group | null = null;
      try {
        source = await this.loader.loadAsync(
          ANIMATION_DIRECTORY + encodeURIComponent(asset.file),
        );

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
              ' bones matched. Use a Mixamo-compatible FBX rig or add bone aliases.',
            );
          }

          for (const requiredName of ['LeftFoot', 'RightFoot']) {
            const targetBone = targetSkin.skeleton.bones.find(
              (bone) => normalizeBoneName(bone.name) === normalizeBoneName(requiredName),
            );

            if (targetBone && !boneMap.has(targetBone.name)) {
              throw new Error(
                'The FBX does not map ' + requiredName +
                '. Foot bones must animate so the ball sockets stay accurate.',
              );
            }
          }

          const hipName =
            sourceBones.find((bone) => /(^|:)hips$/i.test(bone.name))?.name ??
            sourceBones.find((bone) => /pelvis/i.test(bone.name))?.name ??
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

        // The only spin download is duplicated byte-for-byte. Build the opposite
        // direction by mirroring the actual source clip instead of loading it twice.
        if (asset.key === 'turnRight') {
          this.clips.set(
            'turnLeft',
            clipsForTarget.map((clip) => mirrorClip(clip, 'turnLeft')),
          );
        }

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
      const actionsForKey = clipsForTarget.map((clip, index) => {
        const action = this.mixers[index].clipAction(clip);
        action.enabled = true;
        action.setEffectiveWeight(0);
        return action;
      });

      this.actions.set(key, actionsForKey);
    }

    this.transitionLocomotion('idle');
    return missing;
  }

  update(
    delta: number,
    locomotion: LocomotionState,
    playbackRate: number,
  ): void {
    if (this.disposed) return;

    this.setLocomotion(locomotion, playbackRate);

    const smoothing = 1 - Math.exp(-delta * 8);
    this.playbackRate +=
      (this.requestedPlaybackRate - this.playbackRate) * smoothing;

    for (const action of this.activeLocomotionActions) {
      action.setEffectiveTimeScale(this.playbackRate);
    }

    if (this.oneShotKey) {
      this.oneShotRemaining -= delta;
      if (this.oneShotRemaining <= 0) this.finishOneShot();
    }

    for (const mixer of this.mixers) mixer.update(delta);
  }

  getActionDuration(key: AnimationKey): number {
    return this.actions.get(key)?.[0]?.getClip().duration ?? 0;
  }

  playPass(foot: KickFoot): boolean {
    return this.playAction(foot === 'right' ? 'passRight' : 'passLeft');
  }

  playShoot(foot: KickFoot): boolean {
    return this.playAction(foot === 'right' ? 'shootRight' : 'shootLeft');
  }

  playTurn(direction: TurnDirection): boolean {
    return this.playAction(direction === 'right' ? 'turnRight' : 'turnLeft');
  }

  playHeader(): boolean {
    return this.playAction('header');
  }

  playReceive(): boolean {
    return this.playAction('receive');
  }

  getPassDuration(_foot: KickFoot): number {
    return this.actions.get('passRight')?.[0]?.getClip().duration ?? 0;
  }

  getShootDuration(foot: KickFoot): number {
    const key: AnimationKey = foot === 'right' ? 'shootRight' : 'shootLeft';
    return this.actions.get(key)?.[0]?.getClip().duration ?? 0;
  }

  getHeaderDuration(): number {
    return this.actions.get('header')?.[0]?.getClip().duration ?? 0;
  }

  getTurnDuration(direction: TurnDirection): number {
    const key: AnimationKey = direction === 'right' ? 'turnRight' : 'turnLeft';
    return this.actions.get(key)?.[0]?.getClip().duration ?? 0;
  }

  playAction(key: AnimationKey): boolean {
    const nextActions = this.actions.get(key);
    if (!nextActions?.length) return false;

    const currentAction = this.activeLocomotionActions[0];
    if (currentAction) {
      const duration = currentAction.getClip().duration;
      this.savedLocomotionPhase =
        duration > 0 ? (currentAction.time % duration) / duration : 0;

      for (const action of this.activeLocomotionActions) {
        action.fadeOut(ACTION_FADE_SECONDS);
      }
    }

    if (this.oneShotKey) {
      for (const action of this.oneShotActions) action.stop();
    }

    this.oneShotKey = key;
    this.oneShotActions = nextActions;
    this.oneShotRemaining = Math.max(0.1, nextActions[0].getClip().duration);

    for (const action of nextActions) {
      action.stop();
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = false;
      action.enabled = true;
      action.setEffectiveTimeScale(1);
      action.setEffectiveWeight(0);
      action.fadeIn(ACTION_FADE_SECONDS);
      action.play();
    }

    return true;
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

  private setLocomotion(
    state: LocomotionState,
    playbackRate: number,
  ): void {
    this.activeLocomotion = state;
    this.requestedPlaybackRate = THREE.MathUtils.clamp(playbackRate, 0.55, 1.4);

    if (this.oneShotKey) return;
    this.transitionLocomotion(state);
  }

  private resolveAvailableKey(state: LocomotionState): AnimationKey | null {
    const key = LOCOMOTION_CLIP[state];
    return this.actions.has(key) ? key : null;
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
    for (const action of this.oneShotActions) action.fadeOut(ACTION_FADE_SECONDS);

    this.oneShotKey = null;
    this.oneShotActions = [];
    this.oneShotRemaining = 0;

    const state = this.activeLocomotion;
    const key = this.resolveAvailableKey(state);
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
