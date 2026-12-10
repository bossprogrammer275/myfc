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

type AnimationKey = LocomotionState | 'kickRight' | 'kickLeft';

type AnimationAsset = {
  key: AnimationKey;
  file: string;
};

const ANIMATION_ASSETS: AnimationAsset[] = [
  { key: 'idle', file: 'Idle.fbx' },
  { key: 'walk', file: 'Walk.fbx' },
  { key: 'jog', file: 'Jog.fbx' },
  { key: 'run', file: 'Run.fbx' },
  { key: 'sprint', file: 'Sprint.fbx' },
  { key: 'dribble', file: 'Dribble.fbx' },
  { key: 'kickRight', file: 'Kick_Right.fbx' },
  { key: 'kickLeft', file: 'Kick_Left.fbx' },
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
const ONE_SHOT_FADE_SECONDS = 0.09;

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

    // Load one FBX at a time to keep temporary source rigs out of memory.
    for (const asset of ANIMATION_ASSETS) {
      if (this.disposed) break;

      let source: THREE.Group | null = null;

      try {
        source = await this.loader.loadAsync('/assets/animations/' + asset.file);
        if (this.disposed) {
          disposeSource(source);
          source = null;
          break;
        }
        const rawClip = (source as THREE.Group & { animations?: THREE.AnimationClip[] }).animations?.[0];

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

          const requiredFootBones = ['LeftFoot', 'RightFoot'];
          for (const requiredName of requiredFootBones) {
            const targetBone = targetSkin.skeleton.bones.find(
              (bone) => normalizeBoneName(bone.name) === normalizeBoneName(requiredName),
            );
            if (targetBone && !boneMap.has(targetBone.name)) {
              throw new Error(
                'The FBX does not map ' + requiredName +
                '. Both foot bones must animate so the named ball sockets stay accurate.',
              );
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

  getKickDuration(foot: KickFoot): number {
    const key: AnimationKey = foot === 'right' ? 'kickRight' : 'kickLeft';
    return this.actions.get(key)?.[0]?.getClip().duration ?? 0;
  }

  playKick(foot: KickFoot): boolean {
    const key: AnimationKey = foot === 'right' ? 'kickRight' : 'kickLeft';
    const nextActions = this.actions.get(key);

    if (!nextActions?.length) return false;

    const currentAction = this.activeLocomotionActions[0];
    if (currentAction) {
      const duration = currentAction.getClip().duration;
      this.savedLocomotionPhase =
        duration > 0 ? (currentAction.time % duration) / duration : 0;
      for (const action of this.activeLocomotionActions) {
        action.fadeOut(ONE_SHOT_FADE_SECONDS);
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
      action.fadeIn(ONE_SHOT_FADE_SECONDS);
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
    this.requestedPlaybackRate = THREE.MathUtils.clamp(playbackRate, 0.7, 1.35);

    if (this.oneShotKey) return;
    this.transitionLocomotion(state);
  }

  private resolveAvailableKey(state: LocomotionState): AnimationKey | null {
    const fallbacks: Record<LocomotionState, AnimationKey[]> = {
      idle: ['idle'],
      walk: ['walk', 'jog', 'run', 'idle'],
      jog: ['jog', 'run', 'walk', 'idle'],
      run: ['run', 'jog', 'walk', 'idle'],
      sprint: ['sprint', 'run', 'jog', 'walk'],
      dribble: ['dribble', 'run', 'jog', 'walk'],
    };

    return fallbacks[state].find((key) => this.actions.has(key)) ?? null;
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
    for (const action of this.oneShotActions) action.fadeOut(ONE_SHOT_FADE_SECONDS);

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
