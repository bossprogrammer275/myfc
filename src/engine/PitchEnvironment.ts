import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

export const FIELD_LENGTH = 105;
export const FIELD_WIDTH = 68;
export const HALF_LENGTH = FIELD_LENGTH / 2;
export const HALF_WIDTH = FIELD_WIDTH / 2;
export const GOAL_WIDTH = 7.32;
export const GOAL_HEIGHT = 2.44;
export const GOAL_DEPTH = 2.4;
export const BALL_RADIUS = 0.11;

const FENCE_HALF_LENGTH = 65;
const FENCE_HALF_WIDTH = 44;
const FENCE_HEIGHT = 4.4;
const GOAL_POST_RADIUS = 0.06;

const GROUP_GROUND = 1;
const GROUP_BALL = 2;
const GROUP_PLAYER = 4;
const GROUP_STATIC = 8;

function interactionGroups(membership: number, filter: number): number {
  return (((membership & 0xffff) << 16) | (filter & 0xffff)) >>> 0;
}

export const PLAYER_COLLISION_GROUPS = interactionGroups(
  GROUP_PLAYER,
  GROUP_GROUND | GROUP_BALL | GROUP_STATIC,
);
export const BALL_COLLISION_GROUPS = interactionGroups(
  GROUP_BALL,
  GROUP_PLAYER | GROUP_STATIC,
);
const GROUND_COLLISION_GROUPS = interactionGroups(GROUP_GROUND, GROUP_PLAYER);
const STATIC_COLLISION_GROUPS = interactionGroups(
  GROUP_STATIC,
  GROUP_BALL | GROUP_PLAYER,
);

function addBoxCollider(
  world: RAPIER.World,
  center: THREE.Vector3,
  halfExtents: THREE.Vector3,
  groups: number,
  friction = 0.65,
  restitution = 0.12,
): void {
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(center.x, center.y, center.z),
  );

  world.createCollider(
    RAPIER.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z)
      .setCollisionGroups(groups)
      .setFriction(friction)
      .setRestitution(restitution),
    body,
  );
}

function addCylinderBetween(
  scene: THREE.Scene,
  start: THREE.Vector3,
  end: THREE.Vector3,
  radius: number,
  material: THREE.Material,
  radialSegments = 8,
): THREE.Mesh {
  const direction = new THREE.Vector3().subVectors(end, start);
  const length = direction.length();
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, length, radialSegments),
    material,
  );

  mesh.position.copy(start).add(end).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction.normalize(),
  );
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  scene.add(mesh);
  return mesh;
}

function createPitchTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 2100;
  canvas.height = 1360;
  const context = canvas.getContext('2d');

  if (!context) throw new Error('Could not create the pitch texture canvas.');

  const scale = 20;
  const px = (x: number) => (x + HALF_LENGTH) * scale;
  const pz = (z: number) => (z + HALF_WIDTH) * scale;

  context.fillStyle = '#397c36';
  context.fillRect(0, 0, canvas.width, canvas.height);

  // Alternating mower bands across the full regulation pitch.
  for (let x = 0; x < FIELD_LENGTH; x += 10.5) {
    context.fillStyle = Math.floor(x / 10.5) % 2 === 0
      ? 'rgba(255,255,255,0.055)'
      : 'rgba(0,0,0,0.065)';
    context.fillRect(px(x - HALF_LENGTH), 0, 10.5 * scale, canvas.height);
  }

  context.strokeStyle = 'rgba(248,250,242,0.92)';
  context.lineWidth = 3;
  context.lineJoin = 'round';

  const rect = (x: number, z: number, width: number, height: number) => {
    context.strokeRect(px(x), pz(z), width * scale, height * scale);
  };

  const circle = (x: number, z: number, radius: number) => {
    context.beginPath();
    context.arc(px(x), pz(z), radius * scale, 0, Math.PI * 2);
    context.stroke();
  };

  // Outer boundary, halfway line, centre circle and centre spot.
  rect(-HALF_LENGTH, -HALF_WIDTH, FIELD_LENGTH, FIELD_WIDTH);
  context.beginPath();
  context.moveTo(px(0), pz(-HALF_WIDTH));
  context.lineTo(px(0), pz(HALF_WIDTH));
  context.stroke();
  circle(0, 0, 9.15);

  context.fillStyle = '#f6f7f1';
  context.beginPath();
  context.arc(px(0), pz(0), 0.11 * scale, 0, Math.PI * 2);
  context.fill();

  for (const side of [-1, 1]) {
    const goalLine = side * HALF_LENGTH;
    const penaltyX = side * (HALF_LENGTH - 16.5);
    const goalAreaX = side * (HALF_LENGTH - 5.5);

    rect(
      side < 0 ? -HALF_LENGTH : HALF_LENGTH - 16.5,
      -20.16,
      16.5,
      40.32,
    );
    rect(
      side < 0 ? -HALF_LENGTH : HALF_LENGTH - 5.5,
      -9.16,
      5.5,
      18.32,
    );

    // Penalty mark and penalty arc.
    context.beginPath();
    context.arc(px(side * (HALF_LENGTH - 11)), pz(0), 0.11 * scale, 0, Math.PI * 2);
    context.fill();

    const angle = Math.acos(5.5 / 9.15);
    context.beginPath();
    if (side > 0) {
      context.arc(px(penaltyX), pz(0), 9.15 * scale, Math.PI - angle, Math.PI + angle);
    } else {
      context.arc(px(penaltyX), pz(0), 9.15 * scale, -angle, angle);
    }
    context.stroke();

    // Corner arcs.
    for (const sign of [-1, 1]) {
      context.beginPath();
      const startAngle = side > 0
        ? (sign < 0 ? Math.PI / 2 : Math.PI)
        : (sign < 0 ? 0 : -Math.PI / 2);
      context.arc(px(goalLine), pz(sign * HALF_WIDTH), 1 * scale, startAngle, startAngle + Math.PI / 2);
      context.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

function createFenceVisual(scene: THREE.Scene): void {
  const postMaterial = new THREE.MeshStandardMaterial({
    color: 0x435a51,
    metalness: 0.7,
    roughness: 0.48,
  });
  const wireMaterial = new THREE.LineBasicMaterial({
    color: 0x8b9c91,
    transparent: true,
    opacity: 0.42,
  });

  const fenceLines: number[] = [];
  const postXs: number[] = [];
  const postZs: number[] = [];

  for (let x = -FENCE_HALF_LENGTH; x <= FENCE_HALF_LENGTH; x += 4) {
    postXs.push(x);
  }
  for (let z = -FENCE_HALF_WIDTH; z <= FENCE_HALF_WIDTH; z += 4) {
    postZs.push(z);
  }

  const addFenceRun = (a: THREE.Vector3, b: THREE.Vector3) => {
    fenceLines.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };

  for (const z of [-FENCE_HALF_WIDTH, FENCE_HALF_WIDTH]) {
    for (let y = 0.35; y <= FENCE_HEIGHT; y += 0.55) {
      addFenceRun(
        new THREE.Vector3(-FENCE_HALF_LENGTH, y, z),
        new THREE.Vector3(FENCE_HALF_LENGTH, y, z),
      );
    }
    for (const x of postXs) {
      addCylinderBetween(
        scene,
        new THREE.Vector3(x, 0, z),
        new THREE.Vector3(x, FENCE_HEIGHT, z),
        0.055,
        postMaterial,
        6,
      );
    }
  }

  for (const x of [-FENCE_HALF_LENGTH, FENCE_HALF_LENGTH]) {
    for (let y = 0.35; y <= FENCE_HEIGHT; y += 0.55) {
      addFenceRun(
        new THREE.Vector3(x, y, -FENCE_HALF_WIDTH),
        new THREE.Vector3(x, y, FENCE_HALF_WIDTH),
      );
    }
    for (const z of postZs) {
      addCylinderBetween(
        scene,
        new THREE.Vector3(x, 0, z),
        new THREE.Vector3(x, FENCE_HEIGHT, z),
        0.055,
        postMaterial,
        6,
      );
    }
  }

  // Vertical mesh wires between the horizontal rails.
  for (const x of postXs) {
    for (const z of [-FENCE_HALF_WIDTH, FENCE_HALF_WIDTH]) {
      addFenceRun(
        new THREE.Vector3(x, 0.15, z),
        new THREE.Vector3(x, FENCE_HEIGHT, z),
      );
    }
  }
  for (const z of postZs) {
    for (const x of [-FENCE_HALF_LENGTH, FENCE_HALF_LENGTH]) {
      addFenceRun(
        new THREE.Vector3(x, 0.15, z),
        new THREE.Vector3(x, FENCE_HEIGHT, z),
      );
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(fenceLines, 3),
  );
  scene.add(new THREE.LineSegments(geometry, wireMaterial));
}

function createGoalVisual(scene: THREE.Scene, side: -1 | 1): void {
  const white = new THREE.MeshStandardMaterial({
    color: 0xf3f5f0,
    roughness: 0.34,
    metalness: 0.12,
  });
  const netMaterial = new THREE.LineBasicMaterial({
    color: 0xd5dfd6,
    transparent: true,
    opacity: 0.46,
  });

  const lineX = side * HALF_LENGTH;
  const backX = side * (HALF_LENGTH + GOAL_DEPTH);
  const halfGoal = GOAL_WIDTH / 2;
  const left = new THREE.Vector3(lineX, 0, -halfGoal);
  const right = new THREE.Vector3(lineX, 0, halfGoal);
  const leftTop = new THREE.Vector3(lineX, GOAL_HEIGHT, -halfGoal);
  const rightTop = new THREE.Vector3(lineX, GOAL_HEIGHT, halfGoal);

  addCylinderBetween(scene, left, leftTop, GOAL_POST_RADIUS, white, 12);
  addCylinderBetween(scene, right, rightTop, GOAL_POST_RADIUS, white, 12);
  addCylinderBetween(scene, leftTop, rightTop, GOAL_POST_RADIUS, white, 12);

  const backLeft = new THREE.Vector3(backX, 0, -halfGoal);
  const backRight = new THREE.Vector3(backX, 0, halfGoal);
  const backLeftTop = new THREE.Vector3(backX, GOAL_HEIGHT, -halfGoal);
  const backRightTop = new THREE.Vector3(backX, GOAL_HEIGHT, halfGoal);

  const netVertices: number[] = [];
  const addLine = (a: THREE.Vector3, b: THREE.Vector3) => {
    netVertices.push(a.x, a.y, a.z, b.x, b.y, b.z);
  };

  for (let index = 0; index <= 12; index += 1) {
    const z = -halfGoal + (GOAL_WIDTH * index) / 12;
    addLine(
      new THREE.Vector3(lineX, 0, z),
      new THREE.Vector3(backX, 0, z),
    );
    addLine(
      new THREE.Vector3(lineX, GOAL_HEIGHT, z),
      new THREE.Vector3(backX, GOAL_HEIGHT, z),
    );
    addLine(
      new THREE.Vector3(backX, 0, z),
      new THREE.Vector3(backX, GOAL_HEIGHT, z),
    );
  }

  for (let index = 0; index <= 8; index += 1) {
    const y = (GOAL_HEIGHT * index) / 8;
    addLine(
      new THREE.Vector3(lineX, y, -halfGoal),
      new THREE.Vector3(backX, y, -halfGoal),
    );
    addLine(
      new THREE.Vector3(lineX, y, halfGoal),
      new THREE.Vector3(backX, y, halfGoal),
    );
    addLine(
      new THREE.Vector3(backX, y, -halfGoal),
      new THREE.Vector3(backX, y, halfGoal),
    );
  }

  addLine(left, backLeft);
  addLine(right, backRight);
  addLine(leftTop, backLeftTop);
  addLine(rightTop, backRightTop);

  const netGeometry = new THREE.BufferGeometry();
  netGeometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(netVertices, 3),
  );
  scene.add(new THREE.LineSegments(netGeometry, netMaterial));
}

function createFloodlights(scene: THREE.Scene): void {
  const steel = new THREE.MeshStandardMaterial({
    color: 0x43534d,
    metalness: 0.72,
    roughness: 0.5,
  });
  const lamps = new THREE.MeshStandardMaterial({
    color: 0xe9f3eb,
    emissive: 0xd7f2df,
    emissiveIntensity: 0.45,
    roughness: 0.35,
  });

  for (const x of [-56, 56]) {
    for (const z of [-36, 36]) {
      const base = new THREE.Vector3(x, 0, z);
      const top = new THREE.Vector3(x + (x > 0 ? -1.4 : 1.4), 17, z);
      addCylinderBetween(scene, base, top, 0.13, steel, 8);

      const barStart = top.clone().add(new THREE.Vector3(-1.8, 0, 0));
      const barEnd = top.clone().add(new THREE.Vector3(1.8, 0, 0));
      addCylinderBetween(scene, barStart, barEnd, 0.07, steel, 8);

      for (let index = 0; index < 5; index += 1) {
        const lamp = new THREE.Mesh(
          new THREE.BoxGeometry(0.36, 0.22, 0.12),
          lamps,
        );
        lamp.position.set(
          barStart.x + (index * 3.6) / 4,
          top.y - 0.14,
          top.z,
        );
        scene.add(lamp);
      }
    }
  }
}

export function createPitchVisuals(scene: THREE.Scene): void {
  scene.background = new THREE.Color(0x8fb9d6);
  scene.fog = new THREE.Fog(0x8fb9d6, 120, 280);

  const surroundingGround = new THREE.Mesh(
    new THREE.PlaneGeometry(180, 130),
    new THREE.MeshStandardMaterial({
      color: 0x2b5a2d,
      roughness: 1,
      metalness: 0,
    }),
  );
  surroundingGround.rotation.x = -Math.PI / 2;
  surroundingGround.position.y = -0.12;
  scene.add(surroundingGround);

  const pitch = new THREE.Mesh(
    new THREE.PlaneGeometry(FIELD_LENGTH, FIELD_WIDTH),
    new THREE.MeshStandardMaterial({
      map: createPitchTexture(),
      roughness: 0.96,
      metalness: 0,
    }),
  );
  pitch.rotation.x = -Math.PI / 2;
  pitch.position.y = -0.015;
  pitch.receiveShadow = false;
  scene.add(pitch);

  createGoalVisual(scene, -1);
  createGoalVisual(scene, 1);
  createFenceVisual(scene);
  createFloodlights(scene);
}

export function createPitchColliders(world: RAPIER.World): void {
  // Ground only collides with the kinematic player. The rolling ball uses the
  // reference HTML's custom spin-aware turf contact solver in FootballScene.
  addBoxCollider(
    world,
    new THREE.Vector3(0, -0.1, 0),
    new THREE.Vector3(85, 0.1, 62),
    GROUND_COLLISION_GROUPS,
    0.9,
    0,
  );

  // Goal mouths and net backs. These are separate solid colliders so shots
  // rebound from the posts/crossbar and remain inside the enclosed test field.
  for (const side of [-1, 1] as const) {
    const lineX = side * HALF_LENGTH;
    const backX = side * (HALF_LENGTH + GOAL_DEPTH);
    const halfGoal = GOAL_WIDTH / 2;

    addBoxCollider(
      world,
      new THREE.Vector3(lineX, GOAL_HEIGHT / 2, -halfGoal),
      new THREE.Vector3(GOAL_POST_RADIUS, GOAL_HEIGHT / 2, GOAL_POST_RADIUS),
      STATIC_COLLISION_GROUPS,
      0.45,
      0.78,
    );
    addBoxCollider(
      world,
      new THREE.Vector3(lineX, GOAL_HEIGHT / 2, halfGoal),
      new THREE.Vector3(GOAL_POST_RADIUS, GOAL_HEIGHT / 2, GOAL_POST_RADIUS),
      STATIC_COLLISION_GROUPS,
      0.45,
      0.78,
    );
    addBoxCollider(
      world,
      new THREE.Vector3(lineX, GOAL_HEIGHT, 0),
      new THREE.Vector3(GOAL_POST_RADIUS, GOAL_POST_RADIUS, halfGoal),
      STATIC_COLLISION_GROUPS,
      0.45,
      0.72,
    );

    addBoxCollider(
      world,
      new THREE.Vector3(backX, GOAL_HEIGHT / 2, 0),
      new THREE.Vector3(0.08, GOAL_HEIGHT / 2, halfGoal),
      STATIC_COLLISION_GROUPS,
      0.6,
      0.35,
    );
    for (const z of [-halfGoal, halfGoal]) {
      addBoxCollider(
        world,
        new THREE.Vector3(lineX + side * GOAL_DEPTH / 2, GOAL_HEIGHT / 2, z),
        new THREE.Vector3(GOAL_DEPTH / 2, GOAL_HEIGHT / 2, 0.06),
        STATIC_COLLISION_GROUPS,
        0.6,
        0.25,
      );
    }
    addBoxCollider(
      world,
      new THREE.Vector3(lineX + side * GOAL_DEPTH / 2, GOAL_HEIGHT, 0),
      new THREE.Vector3(GOAL_DEPTH / 2, 0.06, halfGoal),
      STATIC_COLLISION_GROUPS,
      0.6,
      0.25,
    );
  }

  // High, enclosed perimeter fencing: the ball stays inside the test arena.
  const wallY = FENCE_HEIGHT / 2;
  for (const z of [-FENCE_HALF_WIDTH, FENCE_HALF_WIDTH]) {
    addBoxCollider(
      world,
      new THREE.Vector3(0, wallY, z),
      new THREE.Vector3(FENCE_HALF_LENGTH, wallY, 0.12),
      STATIC_COLLISION_GROUPS,
      0.55,
      0.25,
    );
  }
  for (const x of [-FENCE_HALF_LENGTH, FENCE_HALF_LENGTH]) {
    addBoxCollider(
      world,
      new THREE.Vector3(x, wallY, 0),
      new THREE.Vector3(0.12, wallY, FENCE_HALF_WIDTH),
      STATIC_COLLISION_GROUPS,
      0.55,
      0.25,
    );
  }
}
