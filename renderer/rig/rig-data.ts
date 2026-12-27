import { Euler, Matrix4, Vector3, type Group } from 'three/webgpu';
import { getInstanceLocalBox, getInstanceWorldMatrix, objectRef } from '../scene-store/object-access';

export type Vec3 = [number, number, number];
/**
 * A Blockbench armature bone. `origin` is where it turns, given like Blockbench in its parent's unrotated frame (its offset from the
 * parent's origin turns with the parent); `rotation` (degrees, ZYX like Blockbench) turns its own frame, and the bone points along its +Y.
 * piecesOnly: its move carries the displays of its child bones but not the bones; they pose under its own pose parent (rigPoseParent),
 * so what hangs from them stays (a torso control turning only the torso pieces, the arms and legs left where they are).
 */
export type RigBone = { id: string; name: string; parent: string | null; origin: Vec3; rotation: Vec3; length: number; width: number; color: number; joint?: RigJoint; piecesOnly?: true; hidden?: true };
/**
 * A joint at this bone's origin (straight is this bone with no rotation of its own). A display weighted to this bone and its parent
 * only is the joint piece: at any bend it is sheared to bridge the gap the bend opens with a flat chamfer from where the parent's own
 * displays end to where the child's begin. Joint pieces weighted differently share the bend and the twist, so copies round the joint.
 * `start`/`end` (degrees) are left from an earlier blend toward the fill and no longer used; files keep them.
 */
export type RigJoint = { start: number; end: number };
/**
 * A Blockbench null object: never exported; with ikTarget (chain end bone) and ikSource (chain start bone) the chain reaches for it and its end bone turns with it, unless ikOff.
 * rotation: as a bone's, in its parent's frame; size: of its drawn handle only (1 when unset).
 */
export type RigNull = { id: string; name: string; parent: string | null; position: Vec3; rotation?: Vec3; size?: number; ikTarget?: string; ikSource?: string; ikPole?: string; ikOff?: true; hidden?: true };
/** keyed: an animation's IK key at this tick, over the null's own setting. */
export const isNullIkOn = (point: RigNull, keyed?: boolean): boolean => !!point.ikTarget && !!point.ikSource && (keyed ?? !point.ikOff);
/**
 * weights: display uuid → bone id → weight. A display is one skinned "vertex": it follows the weighted blend of its bones' moves.
 * hidden (here or on a node): the bone panel's eye, hiding it and what is under it in the viewport only, as a scene item's eye.
 */
export type RigArmature = { id: string; name: string; bones: RigBone[]; nulls: RigNull[]; weights: Record<string, Record<string, number>>; hidden?: true };
export type RigData = { armatures: RigArmature[] };

export const rigBoneColors = [0x6cb8ff, 0xffd34d, 0xff8a3d, 0x7ed957, 0xc58cff, 0xff7eb6, 0x4de0d0, 0xe0e0e0];
const degrees = Math.PI / 180;

export function rigData(root: Group): RigData { return root.userData.rig ??= { armatures: [] }; }
export function captureRig(root: Group): RigData { return structuredClone(rigData(root)); }
export function restoreRig(root: Group, rig: RigData): void { root.userData.rig = structuredClone(rig); }

export function findRigNode(root: Group, id: string): { armature: RigArmature; bone?: RigBone; null?: RigNull } | undefined {
    for (const armature of rigData(root).armatures) {
        if (armature.id === id) return { armature };
        const bone = armature.bones.find(entry => entry.id === id);
        if (bone) return { armature, bone };
        const point = armature.nulls.find(entry => entry.id === id);
        if (point) return { armature, null: point };
    }
    return undefined;
}

/** Bone and null ids; these are animation targets next to groups and objects. */
/** Hidden by the eye of the node, a bone above it or its armature: not drawn, clicked, box selected or selected by select all. */
export function isRigNodeHidden(armature: RigArmature, node: RigBone | RigNull): boolean {
    if (armature.hidden) return true;
    for (let at: RigBone | RigNull | undefined = node; at; at = at.parent ? armature.bones.find(bone => bone.id === at!.parent) : undefined) if (at.hidden) return true;
    return false;
}

export function rigNodeIds(root: Group): Set<string> {
    return new Set((root.userData.rig as RigData | undefined)?.armatures.flatMap(armature => [...armature.bones, ...armature.nulls].map(node => node.id)) ?? []);
}

/** A node's own rotation; a null that was never turned has none. */
export const rigTurn = ([x, y, z]: Vec3 = [0, 0, 0]): Matrix4 => new Matrix4().makeRotationFromEuler(new Euler(x * degrees, y * degrees, z * degrees, 'ZYX'));
const turnAngles = (turn: Matrix4): Vec3 => {
    const angles = new Euler().setFromRotationMatrix(turn, 'ZYX');
    return [angles.x / degrees, angles.y / degrees, angles.z / degrees];
};

export function rigRestLocal(armature: RigArmature, node: RigBone | RigNull): Matrix4 {
    const base = node.parent ? armature.bones.find(bone => bone.id === node.parent)?.origin ?? [0, 0, 0] : [0, 0, 0];
    const at = 'origin' in node ? node.origin : node.position;
    const value = new Matrix4().makeTranslation(at[0] - base[0], at[1] - base[1], at[2] - base[2]);
    return node.rotation ? value.multiply(rigTurn(node.rotation)) : value;
}

/** Rest (bind) pose of every bone and null in root space. A parent cycle is cut where it closes. */
export function rigRestWorlds(armature: RigArmature): Map<string, Matrix4> {
    const nodes = new Map<string, RigBone | RigNull>([...armature.bones, ...armature.nulls].map(node => [node.id, node]));
    const worlds = new Map<string, Matrix4>(), visiting = new Set<string>();
    const visit = (id: string): Matrix4 => {
        const known = worlds.get(id);
        if (known) return known;
        const node = nodes.get(id)!;
        visiting.add(id);
        const parent = node.parent && nodes.has(node.parent) && !visiting.has(node.parent) ? visit(node.parent) : undefined;
        const world = parent ? parent.clone().multiply(rigRestLocal(armature, node)) : rigRestLocal(armature, node);
        visiting.delete(id);
        worlds.set(id, world);
        return world;
    };
    nodes.forEach((_, id) => visit(id));
    return worlds;
}

/** Writes a root-space rest pose back as Blockbench origin/rotation; descendants keep their offsets, so they move along. A null takes the position only (setRigNullTurn). */
export function setRigRestWorld(armature: RigArmature, id: string, world: Matrix4): void {
    const node = armature.bones.find(bone => bone.id === id) ?? armature.nulls.find(point => point.id === id);
    if (!node) return;
    const parentWorld = node.parent ? rigRestWorlds(armature).get(node.parent) : undefined;
    const local = parentWorld ? parentWorld.clone().invert().multiply(world) : world.clone();
    const base = node.parent ? armature.bones.find(bone => bone.id === node.parent)?.origin ?? [0, 0, 0] : [0, 0, 0];
    const position = new Vector3().setFromMatrixPosition(local).add(new Vector3(...base));
    const before = 'origin' in node ? node.origin : node.position;
    const delta = position.clone().sub(new Vector3(...before));
    if ('origin' in node) {
        node.origin = position.toArray() as Vec3;
        node.rotation = turnAngles(new Matrix4().extractRotation(local));
    } else node.position = position.toArray() as Vec3;
    if (!delta.lengthSq()) return;
    for (const child of rigDescendants(armature, id)) {
        const value = 'origin' in child ? child.origin : child.position;
        for (let axis = 0; axis < 3; axis++) value[axis] += delta.getComponent(axis);
    }
}

const nullFrame = (armature: RigArmature, point: RigNull) => new Matrix4().extractRotation(point.parent && rigRestWorlds(armature).get(point.parent) || new Matrix4());
/** A null's rotation about the root's axes: how far its IK turns the end bone at rest, whichever bone the null is under. */
export function rigNullTurn(armature: RigArmature, point: RigNull): Matrix4 {
    const frame = nullFrame(armature, point);
    return frame.clone().multiply(rigTurn(point.rotation)).multiply(frame.invert());
}
export function setRigNullTurn(armature: RigArmature, point: RigNull, turn: Matrix4): void {
    const frame = nullFrame(armature, point);
    point.rotation = turnAngles(frame.clone().invert().multiply(turn).multiply(frame));
}

export function rigDescendants(armature: RigArmature, id: string, parentOf = (node: RigBone | RigNull) => node.parent): (RigBone | RigNull)[] {
    const result: (RigBone | RigNull)[] = [], queue = [id];
    while (queue.length) {
        const parent = queue.shift()!;
        for (const node of [...armature.bones, ...armature.nulls]) if (parentOf(node) === parent && !result.includes(node)) { result.push(node); queue.push(node.id); }
    }
    return result;
}

/** The bone a bone or null poses under in animation: past piecesOnly bones, whose moves reach only their child bones' displays (applyRigPose). */
export function rigPoseParent(armature: RigArmature, node: RigBone | RigNull): string | null {
    let parent = node.parent;
    for (let guard = 0; parent && guard <= armature.bones.length; guard++) {
        const bone = armature.bones.find(entry => entry.id === parent);
        if (!bone?.piecesOnly) break;
        parent = bone.parent;
    }
    return parent;
}

function uniqueName(names: string[], base: string): string {
    if (!names.includes(base)) return base;
    let index = 2;
    while (names.includes(`${base}${index}`)) index++;
    return `${base}${index}`;
}

function tip(bone: RigBone | undefined): Vec3 {
    return bone ? [bone.origin[0], bone.origin[1] + bone.length, bone.origin[2]] : [0, 0, 0];
}

export function addRigArmature(root: Group): RigArmature {
    const rig = rigData(root);
    const armature: RigArmature = { id: crypto.randomUUID(), name: uniqueName(rig.armatures.map(entry => entry.name), 'armature'), bones: [], nulls: [], weights: {} };
    rig.armatures.push(armature);
    addRigBone(root, armature.id, null);
    return armature;
}

/** Like Blockbench, a new child bone starts at its parent's tip. */
export function addRigBone(root: Group, armatureId: string, parent: string | null): RigBone {
    const armature = rigData(root).armatures.find(entry => entry.id === armatureId);
    if (!armature) throw new Error('아마추어를 먼저 선택해 주세요.');
    const parentBone = parent ? armature.bones.find(bone => bone.id === parent) : undefined;
    const bone: RigBone = { id: crypto.randomUUID(), name: uniqueName(armature.bones.map(entry => entry.name), 'bone'), parent: parentBone?.id ?? null,
        origin: tip(parentBone), rotation: [0, 0, 0], length: 0.5, width: 0.125, color: armature.bones.length % rigBoneColors.length };
    armature.bones.push(bone);
    return bone;
}

export function addRigNull(root: Group, armatureId: string, parent: string | null): RigNull {
    const armature = rigData(root).armatures.find(entry => entry.id === armatureId);
    if (!armature) throw new Error('아마추어를 먼저 선택해 주세요.');
    const parentBone = parent ? armature.bones.find(bone => bone.id === parent) : undefined;
    const point: RigNull = { id: crypto.randomUUID(), name: uniqueName(armature.nulls.map(entry => entry.name), 'null'), parent: parentBone?.id ?? null, position: tip(parentBone) };
    armature.nulls.push(point);
    return point;
}

/**
 * Null IK ending at a bone, as Blender's Add IK: the IK null sits on that bone's origin (nothing moves at rest) at the top level, so the
 * chain's parents moving leave it planted; `chain` bones above it turn. A pole null (side: +1/-1 along Z, 0 none) goes half the chain's
 * length out from the chain's middle joint.
 */
export function addRigIk(root: Group, targetId: string, chain: number, side: number): RigNull {
    const found = findRigNode(root, targetId), armature = found?.armature, target = found?.bone;
    if (!armature || !target) throw new Error('IK 끝 본을 선택해 주세요.');
    const ids = [target.id];
    for (let parent = target.parent; parent && ids.length <= chain; parent = armature.bones.find(bone => bone.id === parent)?.parent ?? null) ids.unshift(parent);
    if (ids.length < 2) throw new Error('부모 본이 있는 본만 IK 끝 본이 될 수 있습니다.');
    const worlds = rigRestWorlds(armature), at = (id: string) => new Vector3().setFromMatrixPosition(worlds.get(id)!);
    // A top-level null's position is its root-space spot.
    const place = (name: string, position: Vector3) => {
        const point = addRigNull(root, armature.id, null);
        point.name = uniqueName(armature.nulls.map(entry => entry.name), name);
        point.position = position.toArray() as Vec3;
        return point;
    };
    const ik = place(`${target.name} IK`, at(target.id));
    ik.ikTarget = target.id;
    ik.ikSource = ids[0];
    if (side && ids.length > 2) {
        const length = ids.slice(1).reduce((sum, id, index) => sum + at(id).distanceTo(at(ids[index])), 0);
        ik.ikPole = place(`${target.name} 폴`, at(ids[Math.floor(ids.length / 2)]).add(new Vector3(0, 0, Math.sign(side) * length / 2))).id;
    }
    return ik;
}

export function removeRigNode(root: Group, id: string): void {
    const rig = rigData(root), found = findRigNode(root, id);
    if (!found) return;
    const { armature } = found;
    if (!found.bone && !found.null) { rig.armatures = rig.armatures.filter(entry => entry !== armature); return; }
    const removed = new Set([id, ...rigDescendants(armature, id).map(node => node.id)]);
    armature.bones = armature.bones.filter(bone => !removed.has(bone.id));
    armature.nulls = armature.nulls.filter(point => !removed.has(point.id));
    for (const weights of Object.values(armature.weights)) for (const bone of removed) delete weights[bone];
    for (const point of armature.nulls) for (const key of ['ikTarget', 'ikSource', 'ikPole'] as const) if (point[key] && removed.has(point[key]!)) delete point[key];
}

/** Clipped nodes: copies of some nodes with everything under them, and each top node's rest pose, so a paste lands where they were. */
export type RigClip = { nodes: (RigBone | RigNull)[]; worlds: Record<string, number[]> };

export function copyRigNodes(armature: RigArmature, ids: Iterable<string>): RigClip {
    const clipped = new Set<string>();
    for (const id of ids) if ([...armature.bones, ...armature.nulls].some(node => node.id === id)) {
        clipped.add(id);
        for (const child of rigDescendants(armature, id)) clipped.add(child.id);
    }
    const rest = rigRestWorlds(armature), nodes = [...armature.bones, ...armature.nulls].filter(node => clipped.has(node.id)).map(node => structuredClone(node));
    return { nodes, worlds: Object.fromEntries(nodes.filter(node => !node.parent || !clipped.has(node.parent)).map(node => [node.id, rest.get(node.id)!.toArray()])) };
}

/**
 * Adds the clip with new ids and unique names, as Blockbench pastes and duplicates. Top nodes go under `parent` (undefined keeps
 * each one's own parent) at their copied rest pose; IK links inside the clip point at the copies. Returns the new top ids.
 * shortcut: a turned null pasted under a bone facing another way turns about that bone's axes; keep its rigNullTurn in the clip if that matters.
 */
export function pasteRigNodes(armature: RigArmature, clip: RigClip, parent?: string | null): string[] {
    const ids = new Map(clip.nodes.map(node => [node.id, crypto.randomUUID()]));
    const names = [...armature.bones, ...armature.nulls].map(node => node.name), existing = new Set([...armature.bones, ...armature.nulls].map(node => node.id));
    for (const node of clip.nodes) {
        const copy = structuredClone(node), top = node.id in clip.worlds;
        copy.id = ids.get(node.id)!;
        copy.name = uniqueName(names, node.name.replace(/\d+$/, '') || node.name);
        names.push(copy.name);
        copy.parent = top ? (parent === undefined ? node.parent : parent) : ids.get(node.parent!)!;
        if (top && copy.parent && !armature.bones.some(bone => bone.id === copy.parent)) copy.parent = null;
        if ('origin' in copy) { armature.bones.push(copy); continue; }
        for (const key of ['ikTarget', 'ikSource', 'ikPole'] as const) {
            const link = copy[key];
            if (link && ids.has(link)) copy[key] = ids.get(link);
            else if (link && !existing.has(link)) delete copy[key];
        }
        armature.nulls.push(copy);
    }
    return Object.entries(clip.worlds).map(([id, world]) => {
        setRigRestWorld(armature, ids.get(id)!, new Matrix4().fromArray(world));
        return ids.get(id)!;
    });
}

/** Moves a bone or null under another bone of its armature (null: to the top), keeping where it and everything under it are. */
export function reparentRigNode(armature: RigArmature, id: string, parent: string | null): void {
    const node = armature.bones.find(bone => bone.id === id) ?? armature.nulls.find(point => point.id === id);
    if (!node) throw new Error('옮길 본을 찾을 수 없습니다.');
    if (parent !== null && (!armature.bones.some(bone => bone.id === parent) || parent === id || rigDescendants(armature, id).some(child => child.id === parent))) {
        throw new Error('본은 같은 아마추어의 다른 본 아래로만 옮길 수 있고, 자기 자신이나 자식 아래로는 옮길 수 없습니다.');
    }
    if (node.parent === parent) return;
    const world = rigRestWorlds(armature).get(id)!, turned = !('origin' in node) && node.rotation ? node : undefined, turn = turned && rigNullTurn(armature, turned);
    node.parent = parent;
    setRigRestWorld(armature, id, world);
    if (turned) setRigNullTurn(armature, turned, turn!);
}

/**
 * Moves bones or nulls (no one under another) beside a node of their armature, under its parent, keeping where they are. The lists'
 * order is the panel's sibling order; bones list before nulls, so beside a node of the other kind they go to the nearest end.
 */
export function moveRigNodesBeside(armature: RigArmature, ids: string[], target: string, after: boolean): void {
    const anchor = armature.bones.find(bone => bone.id === target) ?? armature.nulls.find(point => point.id === target);
    if (!anchor || ids.includes(target)) throw new Error('옮길 자리를 찾을 수 없습니다.');
    for (const id of ids) reparentRigNode(armature, id, anchor.parent);
    for (const list of [armature.bones, armature.nulls] as (RigBone | RigNull)[][]) {
        const moving = list.filter(node => ids.includes(node.id)), rest = list.filter(node => !ids.includes(node.id)), at = rest.indexOf(anchor);
        if (!moving.length) continue;
        rest.splice(at >= 0 ? at + Number(after) : list === armature.bones ? rest.length : 0, 0, ...moving);
        list.splice(0, list.length, ...rest);
    }
}

/** Moves a null before or after another of its armature, keeping its parent: IK nulls are solved in this order (applyRigPose). */
export function moveRigNull(armature: RigArmature, id: string, target: string, after: boolean): void {
    const point = armature.nulls.find(entry => entry.id === id), anchor = armature.nulls.find(entry => entry.id === target);
    if (!point || !anchor || point === anchor) throw new Error('옮길 자리를 찾을 수 없습니다.');
    armature.nulls.splice(armature.nulls.indexOf(point), 1);
    armature.nulls.splice(armature.nulls.indexOf(anchor) + Number(after), 0, point);
}

function objectCenter(root: Group, id: string): Vector3 | undefined {
    const ref = objectRef(root, id);
    if (!ref) return undefined;
    ref.mesh.updateWorldMatrix(true, false);
    const world = getInstanceWorldMatrix(ref.mesh, ref.instanceId, new Matrix4());
    root.updateWorldMatrix(true, false);
    return (getInstanceLocalBox(ref.mesh, ref.instanceId)?.getCenter(new Vector3()) ?? new Vector3()).applyMatrix4(world).applyMatrix4(root.matrixWorld.clone().invert());
}

/** Root-space corners of a display's model box. */
function objectCorners(root: Group, id: string): Vector3[] | undefined {
    const ref = objectRef(root, id), box = ref && getInstanceLocalBox(ref.mesh, ref.instanceId);
    if (!ref || !box) return undefined;
    ref.mesh.updateWorldMatrix(true, false);
    root.updateWorldMatrix(true, false);
    const toRoot = root.matrixWorld.clone().invert().multiply(getInstanceWorldMatrix(ref.mesh, ref.instanceId, new Matrix4()));
    return [0, 1, 2, 3, 4, 5, 6, 7].map(index => new Vector3(index & 1 ? box.max.x : box.min.x, index & 2 ? box.max.y : box.min.y, index & 4 ? box.max.z : box.min.z).applyMatrix4(toRoot));
}

/** Distance from a point to each bone's rest segment (origin to tip). */
export function nearestRigBone(armature: RigArmature, point: Vector3, worlds = rigRestWorlds(armature)): RigBone | undefined {
    let best: RigBone | undefined, distance = Infinity;
    const start = new Vector3(), end = new Vector3(), closest = new Vector3();
    for (const bone of armature.bones) {
        const world = worlds.get(bone.id)!;
        start.setFromMatrixPosition(world);
        end.set(0, bone.length, 0).applyMatrix4(world);
        const segment = end.clone().sub(start), amount = segment.lengthSq() ? Math.min(1, Math.max(0, point.clone().sub(start).dot(segment) / segment.lengthSq())) : 0;
        const value = closest.copy(start).addScaledVector(segment, amount).distanceTo(point);
        if (value < distance) { distance = value; best = bone; }
    }
    return best;
}

/** Binds displays to one armature (leaving any other) with automatic weights: the nearest bone gets all of it, as Blockbench does when a vertex sits inside one bone. */
export function bindRigObjects(root: Group, armatureId: string, ids: Iterable<string>): number {
    const rig = rigData(root), armature = rig.armatures.find(entry => entry.id === armatureId);
    if (!armature?.bones.length) throw new Error('본이 있는 아마추어를 선택해 주세요.');
    const worlds = rigRestWorlds(armature);
    let count = 0;
    for (const id of ids) {
        const center = objectCenter(root, id), bone = center && nearestRigBone(armature, center, worlds);
        if (!bone) continue;
        for (const other of rig.armatures) delete other.weights[id];
        armature.weights[id] = { [bone.id]: 1 };
        count++;
    }
    return count;
}

/** The joint bone a display is the joint piece of: it is weighted to exactly that bone and the bone across the joint (rigJointPartner). */
export function rigJointBone(armature: RigArmature, weights: Record<string, number>): RigBone | undefined {
    const bound = Object.keys(weights).filter(id => weights[id] > 0);
    return bound.length === 2 ? armature.bones.find(bone => bone.joint && bound.includes(bone.id) && rigJointPartner(armature, bone, weights)) : undefined;
}

/**
 * The bone across a joint from a joint piece: the joint bone's parent, or a sibling pointing away from it (a pelvis below a torso, both
 * under one bone or both top-level), so either side can move alone and the piece still fills between them. Siblings pointing alike (two thighs) only blend.
 */
export function rigJointPartner(armature: RigArmature, bone: RigBone, weights: Record<string, number>): string | undefined {
    const other = Object.keys(weights).find(id => weights[id] > 0 && id !== bone.id);
    if (!other) return undefined;
    if (other === bone.parent) return other;
    const sibling = armature.bones.find(entry => entry.id === other && entry.parent === bone.parent), up = (node: RigBone) => new Vector3().setFromMatrixColumn(rigRestLocal(armature, node), 1);
    return sibling && up(sibling).dot(up(bone)) < 0 ? other : undefined;
}

/** A copy of a display keeps its bone binding: its weights in every armature. */
export function copyRigBinding(root: Group, source: string, target: string): void {
    for (const armature of (root.userData.rig as RigData | undefined)?.armatures ?? []) {
        if (armature.weights[source]) armature.weights[target] = { ...armature.weights[source] };
    }
}

/** Tests for a neighboring tile in the plate's own plane, including when the section is tilted relative to the bone. */
function besideJointPlate(corners: Vector3[], center: Vector3, axis: Vector3): (point: Vector3) => boolean {
    const edges = [1, 2, 4].map(index => corners[index].clone().sub(corners[0]));
    const normals = edges.map((_, i) => new Vector3().crossVectors(edges[(i + 1) % 3], edges[(i + 2) % 3]));
    // The face covering the most area across the bone is the plate face.
    const face = normals.reduce((best, normal, i) => Math.abs(normal.dot(axis)) > Math.abs(normals[best].dot(axis)) ? i : best, 0);
    const normal = normals[face].normalize();
    if (!normal.lengthSq()) return () => false;
    const halfThickness = Math.abs(normal.dot(edges[face])) / 2;
    const toPlate = new Matrix4().makeBasis(edges[(face + 1) % 3], edges[(face + 2) % 3], normal).setPosition(center).invert();
    return point => {
        const { x, y, z } = point.clone().applyMatrix4(toPlate);
        return Math.abs(z) <= halfThickness + 1e-6 && (Math.abs(x) > 0.5 || Math.abs(y) > 0.5);
    };
}

/**
 * Automatic weights, redone for the given displays (binding them to this armature): each follows its nearest bone, except thin
 * plates lying across a joint (the origin of a bone with its joint on), which are shared between that bone and its parent. Plates
 * side by side (a joint section built from several displays) are one layer; copies stacked on one spot are the layers, spread evenly
 * from the parent's side ((k+1)/(n+1) to the bone for the k-th of n), the order in which they share the joint.
 */
export function autoRigWeights(root: Group, armatureId: string, ids: Iterable<string>): number {
    const rig = rigData(root), armature = rig.armatures.find(entry => entry.id === armatureId);
    if (!armature?.bones.length) throw new Error('본이 있는 아마추어를 선택해 주세요.');
    const worlds = rigRestWorlds(armature), order = [...(root.userData.objectUuidToInstance as Map<string, unknown> | undefined)?.keys() ?? []];
    const joints = armature.bones.filter(bone => bone.joint && bone.parent && worlds.has(bone.parent));
    const plates = new Map<RigBone, { id: string; along: number; rank: number; center: Vector3; beside: (point: Vector3) => boolean }[]>();
    let count = 0;
    for (const id of ids) {
        const corners = objectCorners(root, id);
        if (!corners) continue;
        const center = corners.reduce((sum, point) => sum.add(point), new Vector3()).multiplyScalar(1 / 8);
        let along = 0, wide = 0;
        const side = new Vector3(), axis = new Vector3();
        // Thin along the bone, across it within the bones' width (or its own), with the joint inside or near its thickness.
        const joint = joints.find(bone => {
            const at = new Vector3().setFromMatrixPosition(worlds.get(bone.id)!);
            axis.setFromMatrixColumn(worlds.get(bone.parent!)!, 1).normalize();
            const depths = corners.map(point => point.clone().sub(at).dot(axis)), thick = Math.max(...depths) - Math.min(...depths);
            const flat = (point: Vector3) => point.clone().sub(at).projectOnPlane(axis);
            wide = 2 * Math.max(...corners.map(point => point.clone().sub(center).projectOnPlane(axis).length()));
            const reach = Math.max(wide / 4, bone.width / 2, armature.bones.find(entry => entry.id === bone.parent)!.width / 2);
            along = center.dot(axis);
            side.copy(flat(center));
            return thick < wide / 2 && Math.min(...depths) <= wide / 4 && Math.max(...depths) >= -wide / 4 && side.length() <= reach;
        });
        for (const other of rig.armatures) delete other.weights[id];
        count++;
        if (joint) {
            const plate = { id, along, rank: order.indexOf(id), center, beside: besideJointPlate(corners, center, axis) }, list = plates.get(joint);
            if (list) list.push(plate); else plates.set(joint, [plate]);
            continue;
        }
        armature.weights[id] = { [nearestRigBone(armature, center, worlds)!.id]: 1 };
    }
    const round = (value: number) => Math.round(value * 1e4) / 1e4;
    for (const [joint, list] of plates) {
        list.sort((a, b) => Math.abs(a.along - b.along) > 1e-6 ? a.along - b.along : a.rank - b.rank);
        const layers: (typeof list)[] = [];
        for (const plate of list) {
            const layer = layers.find(tiles => tiles.every(tile => tile.beside(plate.center) && plate.beside(tile.center)));
            if (layer) layer.push(plate); else layers.push([plate]);
        }
        layers.forEach((tiles, index) => {
            const share = (index + 1) / (layers.length + 1);
            for (const tile of tiles) armature.weights[tile.id] = { [joint.parent!]: round(1 - share), [joint.id]: round(share) };
        });
    }
    return count;
}

/**
 * The bone each group moves with: the deepest bone above (or at) every bone its displays are weighted to, when all of them are bound
 * to this armature. A bone move carries the group along, so its frame, pivot and gizmo follow its displays.
 */
export function rigGroupBones(armature: RigArmature, members: Map<string, string[]>): Map<string, string> {
    const parents = new Map(armature.bones.map(bone => [bone.id, bone.parent]));
    const chain = (id: string) => {
        const list: string[] = [];
        for (let at: string | null | undefined = id; at && parents.has(at) && !list.includes(at); at = parents.get(at)) list.push(at);
        return list;
    };
    const result = new Map<string, string>();
    for (const [group, ids] of members) {
        let common: string[] | undefined;
        for (const id of ids) {
            const weights = armature.weights[id], bones = weights ? Object.keys(weights).filter(bone => weights[bone] > 0 && parents.has(bone)) : [];
            if (!bones.length) { common = undefined; break; }
            for (const bone of bones) { const up = chain(bone); common = common ? common.filter(entry => up.includes(entry)) : up; }
            if (!common.length) break;
        }
        if (common?.length) result.set(group, common[0]);
    }
    return result;
}

export function unbindRigObjects(root: Group, ids: Iterable<string>): void {
    for (const id of ids) for (const armature of rigData(root).armatures) delete armature.weights[id];
}

/** Sets one bone's weight on bound displays (0 removes it); like Blockbench, weights are normalized only when they are used. */
export function setRigWeight(root: Group, boneId: string, ids: Iterable<string>, weight: number): number {
    const found = findRigNode(root, boneId);
    if (!found?.bone) throw new Error('가중치를 줄 본을 선택해 주세요.');
    if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw new Error('가중치는 0~1 사이여야 합니다.');
    let count = 0;
    for (const id of ids) {
        const weights = found.armature.weights[id];
        if (!weights) continue;
        if (weight > 0) weights[boneId] = weight; else delete weights[boneId];
        count++;
    }
    return count;
}

const vector = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(entry => typeof entry === 'number' && Number.isFinite(entry));
const hiddenFlag = (value: unknown) => value === undefined || value === true;
const text = (value: unknown, limit = 120): value is string => typeof value === 'string' && value.length > 0 && value.length <= limit;

/** Validates a saved rig; drops weights of displays that are not in the project. */
export function validateRig(value: any, objects: Set<string>): asserts value is RigData {
    if (!value || typeof value !== 'object' || !Array.isArray(value.armatures)) throw new Error('잘못된 본 데이터입니다.');
    const ids = new Set<string>();
    const unique = (id: unknown) => { if (!text(id, 128) || ids.has(id)) throw new Error('잘못된 본 ID입니다.'); ids.add(id); };
    for (const armature of value.armatures) {
        if (!armature || !Array.isArray(armature.bones) || !Array.isArray(armature.nulls) || !armature.weights || typeof armature.weights !== 'object' || Array.isArray(armature.weights)
            || !text(armature.name) || !hiddenFlag(armature.hidden)) throw new Error('잘못된 아마추어입니다.');
        unique(armature.id);
        const bones = new Set<string>(), nulls = new Set<string>();
        for (const bone of armature.bones) {
            if (!bone || !text(bone.name) || !vector(bone.origin) || !vector(bone.rotation) || !(bone.length >= 0 && bone.length < 1e6) || !(bone.width >= 0 && bone.width < 1e6)
                || !Number.isSafeInteger(bone.color) || !hiddenFlag(bone.hidden) || !hiddenFlag(bone.piecesOnly)) throw new Error('잘못된 본입니다.');
            if (bone.joint !== undefined && !(bone.joint && typeof bone.joint.start === 'number' && typeof bone.joint.end === 'number'
                && bone.joint.start >= 0 && bone.joint.end > bone.joint.start && bone.joint.end <= 180)) throw new Error('잘못된 관절 설정입니다.');
            unique(bone.id); bones.add(bone.id);
        }
        for (const point of armature.nulls) {
            if (!point || !text(point.name) || !vector(point.position) || point.rotation !== undefined && !vector(point.rotation)
                || point.size !== undefined && !(typeof point.size === 'number' && point.size >= 0 && point.size < 1e6) || !hiddenFlag(point.hidden) || !hiddenFlag(point.ikOff)) throw new Error('잘못된 Null 오브젝트입니다.');
            unique(point.id); nulls.add(point.id);
        }
        const parents = new Map<string, string | null>(armature.bones.map((bone: RigBone) => [bone.id, bone.parent]));
        for (const node of [...armature.bones, ...armature.nulls]) {
            if (node.parent !== null && !bones.has(node.parent)) throw new Error('잘못된 본 부모입니다.');
            const seen = new Set<string>();
            for (let id: string | null | undefined = node.parent; id; id = parents.get(id)) {
                if (seen.has(id) || id === node.id) throw new Error('본 계층이 순환합니다.');
                seen.add(id);
            }
        }
        for (const point of armature.nulls) if (point.ikTarget !== undefined && !bones.has(point.ikTarget) || point.ikSource !== undefined && !bones.has(point.ikSource)
            || point.ikPole !== undefined && !nulls.has(point.ikPole)) throw new Error('잘못된 IK 설정입니다.');
        for (const [id, weights] of Object.entries(armature.weights as Record<string, unknown>)) {
            if (!objects.has(id)) { delete armature.weights[id]; continue; }
            if (!weights || typeof weights !== 'object' || Object.entries(weights).some(([bone, weight]) => !bones.has(bone) || typeof weight !== 'number' || !(weight >= 0 && weight <= 1))) {
                throw new Error('잘못된 본 가중치입니다.');
            }
        }
    }
}
