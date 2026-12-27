import { Box3, BufferGeometry, Float32BufferAttribute, LineBasicNodeMaterial, Matrix4, Object3D, Quaternion, Raycaster, StorageBufferAttribute, Vector3, type Camera, type Group, type OrthographicCamera, type Renderer,
    type Scene } from 'three/webgpu';
import type { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { setupGizmo } from '../controls/gizmo/gizmo-setup';
import { readGizmoDragValues } from '../controls/gizmo/drag-values';
import { isShortcutPressed, matchesPointerShortcut } from '../controls/input/shortcuts';
import { currentSelection, isInstanceRendered } from '../controls/selection/select';
import { Break, Fn, If, Loop, all, attribute, bool, float, int, mat4, max, min, mix, positionGeometry, select, storage, uniform, varying, vec2, vec3, vec4 } from 'three/tsl';
import { batchRayCandidates } from '../controls/selection/instance-raycast';
import { getBatchMatrixVersion, getInstanceCount, getInstanceLocalBox, getInstanceValueVersion, getInstanceWorldMatrix, objectBatches, objectUuidAt } from '../scene-store/object-access';
import { entityVisibleAttributeName } from '../entity-material';
import { OverlayBatch } from '../gpu-draw/overlay-batch';
import { recordStateChange, refreshHistory } from '../controls/undo-redo/scene-history';
import { animationSession, captureAnimationSnapshot, previewAnimation, recordAnimationTransform, restoreAnimationSnapshot, type AnimationSnapshot } from '../animation/animation-state';
import { copyRigNodes, findRigNode, isRigNodeHidden, pasteRigNodes, removeRigNode, rigBoneColors, rigDescendants, rigNullTurn, rigPoseParent, rigRestWorlds, setRigNullTurn, setRigRestWorld,
    type RigArmature, type RigBone, type RigClip, type RigData, type RigNull } from './rig-data';
import { beginRigEdit, editRig, type RigEdit } from './rig-edit';
import { rigIkWorlds } from './rig-pose';

let boneMode = false;
/** Selected bones, nulls or armatures in click order; the first (the primary, as the editor's) anchors the gizmo and fills the panel. */
let selection: string[] = [];
/** Box select and select all put the gizmo at the middle of a multiple selection, as the editor's 'center' anchor mode. */
let anchorCenter = false;
let objectsSelected = false;
/** A temporary pivot set by dragging the gizmo with editPivot (Alt), in the primary's own space so it rides along with it; a new selection drops it. */
let pivot: Vector3 | undefined;
let clipboard: RigClip | undefined;
let view: { root: Group; renderer: Renderer; getCamera: () => Camera; controls: TransformControls; editor: TransformControls; proxy: Object3D; lines: OverlayBatch; signature: string; covers: string } | undefined;

export const isBoneMode = () => boneMode;
/** What a viewport click or box select in bone mode may pick: both (the default), only displays, or only bones and nulls. */
export type RigPickFilter = 'all' | 'displays' | 'bones';
let pickFilter: RigPickFilter = 'all';
export const rigPickFilter = () => pickFilter;
export function setRigPickFilter(filter: RigPickFilter): void { pickFilter = filter; }
/** How bone mode draws bones and nulls: over everything (the default), hidden where a display covers them as with a depth test, or not at all. */
export type RigOverlayMode = 'all' | 'occlusion' | 'off';
let overlayMode: RigOverlayMode = 'all';
export const rigOverlayMode = () => overlayMode;
export function setRigOverlayMode(mode: RigOverlayMode): void { overlayMode = mode; }
/** Edit mode shows the null IK pose (bones here, displays in rig-joint-preview) while the rig keeps its rest pose. */
let ikPreview = false;
export const rigIkPreview = () => ikPreview;
export function setRigIkPreview(on: boolean): void {
    ikPreview = on;
    window.dispatchEvent(new Event('pde:rig-ik-preview-changed'));
}
/** Drawn at this root-space point (selected ones draw over the displays), so a viewport click or box select can pick it there. */
const isShownAt = (armature: RigArmature, node: RigBone | RigNull, point: Vector3) => overlayMode !== 'off' && !isRigNodeHidden(armature, node)
    && (selection.includes(node.id) || !occluded(point, node.id));
export const selectedRigNode = (): string | null => selection[0] ?? null;
export const selectedRigNodes = (): readonly string[] => selection;

export function setBoneMode(enabled: boolean): void {
    if (boneMode === enabled) return;
    boneMode = enabled;
    if (!enabled) selectRigNode(null);
    syncGizmo();
    window.dispatchEvent(new Event('pde:bone-mode-changed'));
}

const rigOf = (root: Group) => (root.userData.rig as RigData | undefined)?.armatures ?? [];
const isNode = (id: string) => { const found = view && findRigNode(view.root, id); return !!(found?.bone || found?.null); };
const anchorId = (): string | undefined => selection.find(isNode);

/** Picking bones or nulls clears the display selection, as a Blockbench selection holds one kind; toggling one in or out keeps it. */
export function selectRigNodes(ids: readonly string[], { toggle = false, keepDisplays = toggle, center = false } = {}): void {
    if (!view) return;
    const valid = ids.filter(id => findRigNode(view!.root, id));
    const next = toggle ? [...selection.filter(id => !valid.includes(id)), ...valid.filter(id => !selection.includes(id))] : [...new Set(valid)];
    if (next.join() !== selection.join()) pivot = undefined;
    selection = next;
    anchorCenter = center || (toggle && anchorCenter);
    if (!keepDisplays && valid.some(isNode)) {
        (view.root.userData.resetSelection as (() => void) | undefined)?.();
        objectsSelected = false;
    }
    window.dispatchEvent(new CustomEvent('pde:selection-changed', { detail: { ...currentSelection, rig: [...selection] } }));
    syncGizmo();
    window.dispatchEvent(new Event('pde:rig-selection-changed'));
}

export function selectRigNode(id: string | null, toggle = false): void { selectRigNodes(id ? [id] : [], { toggle }); }

/** Select all with bones selected: every bone and null not hidden. */
export function rigSelectAll(): boolean {
    if (!view || !boneMode || !selection.some(isNode)) return false;
    selectRigNodes(rigOf(view.root).flatMap(armature => [...armature.bones, ...armature.nulls].filter(node => !isRigNodeHidden(armature, node)).map(node => node.id)),
        { center: true });
    return true;
}

/** Selected bones and nulls under no other selected node, by armature: moving, copying or duplicating them carries the rest. */
function selectedTops(posed = false): Map<RigArmature, string[]> {
    const result = new Map<RigArmature, string[]>(), chosen = new Set(selection);
    for (const id of selection) {
        const found = findRigNode(view!.root, id), node = found?.bone ?? found?.null;
        if (!found || !node) continue;
        // posed: under the bones they pose under, as keys move them (rigPoseParent).
        const parentOf = (entry: RigBone | RigNull) => posed ? rigPoseParent(found.armature, entry) : entry.parent;
        let parent = parentOf(node), covered = false;
        while (parent && !covered) {
            covered = chosen.has(parent);
            const bone = found.armature.bones.find(entry => entry.id === parent);
            parent = bone ? parentOf(bone) : null;
        }
        if (!covered) result.set(found.armature, [...result.get(found.armature) ?? [], id]);
    }
    return result;
}

/** The selected bones and nulls under no other selected node: what a drag in the bone panel moves. */
export const selectedRigTops = (): string[] => view ? [...selectedTops().values()].flat() : [];

/** Drops the temporary pivot (resetPivot); false when there is none. */
export function resetRigPivot(): boolean {
    if (!pivot || !boneMode) return false;
    pivot = undefined;
    syncGizmo();
    return true;
}

/** Forgets copied bones once displays are copied, so paste brings back whatever was copied last. */
export function clearRigClipboard(): void { clipboard = undefined; }

/**
 * Delete, duplicate, copy and paste for the bone mode selection; false leaves the action to the editor. Structure edits belong to
 * edit mode: in animation mode a paste of copied bones is refused rather than falling back to pasting displays.
 */
export function rigEditAction(action: string): boolean {
    if (!view || !boneMode) return false;
    const root = view.root;
    if (action === 'copySelection') {
        const anchor = anchorId(), armature = anchor && findRigNode(root, anchor)?.armature, tops = armature && selectedTops().get(armature);
        if (!armature || !tops) return false;
        clipboard = copyRigNodes(armature, tops);
        return true;
    }
    if (action === 'pasteSelection') {
        if (!clipboard) return false;
        if (animating()) return true;
        const primary = selectedRigNode(), found = primary ? findRigNode(root, primary) : undefined, armature = found?.armature ?? rigOf(root)[0];
        if (!armature) return false;
        let pasted: string[] = [];
        editRig(root, () => { pasted = pasteRigNodes(armature, clipboard!, found?.bone?.id ?? found?.null?.parent ?? null); });
        selectRigNodes(pasted);
        return true;
    }
    if (!selection.length || animating()) return false;
    if (action === 'deleteSelection') {
        const ids = [...selection];
        editRig(root, () => { for (const id of ids) removeRigNode(root, id); });
        selectRigNode(null);
        return true;
    }
    if (action !== 'duplicate') return false;
    const copies: string[] = [];
    editRig(root, () => { for (const [armature, ids] of selectedTops()) copies.push(...pasteRigNodes(armature, copyRigNodes(armature, ids))); });
    if (copies.length) selectRigNodes(copies);
    return !!copies.length;
}

/** World bounds of the selected bones and nulls (every node of a selected armature), for focusing the camera. */
export function rigSelectionBox(): Box3 | undefined {
    if (!view || !boneMode || !selection.length) return undefined;
    const root = view.root, worlds = posedWorlds(root), box = new Box3();
    root.updateWorldMatrix(true, false);
    for (const id of selection) {
        const found = findRigNode(root, id), node = found?.bone ?? found?.null;
        if (!found) continue;
        for (const entry of node ? [node] : [...found.armature.bones, ...found.armature.nulls]) {
            const world = new Matrix4().multiplyMatrices(root.matrixWorld, worlds.get(entry.id)!);
            const length = 'length' in entry ? entry.length : 0;
            box.union(new Box3().setFromPoints([new Vector3().applyMatrix4(world), new Vector3(0, length, 0).applyMatrix4(world)])
                .expandByScalar('length' in entry ? entry.width / 2 : nullSize * (entry.size ?? 1)));
        }
    }
    return box.isEmpty() ? undefined : box;
}

function posedWorlds(root: Group): Map<string, Matrix4> {
    const posed = root.userData.rigPose as Map<string, number[]> | undefined, worlds = new Map<string, Matrix4>();
    // The IK preview draws, picks and anchors bones where it shows them.
    const ik = ikPreview && !animationSession(root).enabled;
    for (const armature of rigOf(root)) {
        for (const [id, world] of ik ? rigIkWorlds(armature) : rigRestWorlds(armature)) worlds.set(id, posed?.has(id) ? new Matrix4().fromArray(posed.get(id)!) : world);
    }
    return worlds;
}

const animating = () => !!view && animationSession(view.root).enabled;
// Not pde:rig-changed: that resyncs the gizmo, which would reset the proxy mid-drag.
const rigDragged = () => window.dispatchEvent(new Event('pde:rig-dragged'));

const anchorWorld = (id: string): Matrix4 => {
    view!.root.updateWorldMatrix(true, false);
    return new Matrix4().multiplyMatrices(view!.root.matrixWorld, posedWorlds(view!.root).get(id)!);
};

function syncGizmo(): void {
    if (!view) return;
    const anchor = anchorId();
    if (!boneMode || objectsSelected || !anchor) { view.controls.detach(); return; }
    const world = anchorWorld(anchor);
    world.decompose(view.proxy.position, view.proxy.quaternion, view.proxy.scale);
    if (pivot) view.proxy.position.copy(pivot).applyMatrix4(world);
    // shortcut: the middle is measured again on each sync, so it can shift after a turn about it; keep it through drags if that shows.
    else if (anchorCenter && selection.filter(isNode).length > 1) rigSelectionBox()?.getCenter(view.proxy.position);
    view.proxy.updateMatrixWorld(true);
    // The editor's gizmo (toolbar, shortcuts) owns the tool and space; the bone gizmo follows it.
    // In edit mode the scale tool sizes bones (length and width) and null handles.
    if (view.controls.mode !== view.editor.mode) view.controls.setMode(view.editor.mode);
    if (view.controls.space !== view.editor.space) view.controls.setSpace(view.editor.space);
    if (view.controls.object !== view.proxy) view.controls.attach(view.proxy);
}

/** Blockbench draws a bone as an octahedron, widest near its origin: the four corners of that widest ring. */
const boneRing = (bone: RigBone, world: Matrix4) => [[1, 0], [0, 1], [-1, 0], [0, -1]]
    .map(([x, z]) => new Vector3(x * bone.width / 2, bone.length * .15, z * bone.width / 2).applyMatrix4(world));

const nullSize = .08, nullColor = 0xb0b0b0, ikColor = 0xff5c5c;
/**
 * A null's handle, turned with it: a box for an IK null, an octahedron for a pole, a cross for any other. Its corners, and whether two of them
 * (by index) are joined; the cross and the octahedron share their corners, ± along each axis in pairs.
 */
function nullHandle(armature: RigArmature, point: RigNull, world: Matrix4): { corners: Vector3[]; joined: (a: number, b: number) => boolean; color: number } {
    const isIk = !!point.ikTarget && !!point.ikSource, isPole = armature.nulls.some(entry => entry.ikPole === point.id);
    const corners = isIk ? [0, 1, 2, 3, 4, 5, 6, 7].map(index => new Vector3(index & 1 ? 1 : -1, index & 2 ? 1 : -1, index & 4 ? 1 : -1))
        : [0, 1, 2, 3, 4, 5].map(index => new Vector3().setComponent(index >> 1, index & 1 ? 1 : -1));
    return { corners: corners.map(corner => corner.multiplyScalar(nullSize * (point.size ?? 1)).applyMatrix4(world)), color: isIk || isPole ? ikColor : nullColor,
        joined: (a, b) => isIk ? [1, 2, 4].includes(a ^ b) : ((a ^ b) === 1) !== isPole };
}

const raycaster = new Raycaster(), eye = new Vector3(), forward = new Vector3(), inverse = new Matrix4(), box = new Box3(), from = new Vector3(), way = new Vector3();
const candidates: number[] = [];
/**
 * Occlusion, a depth test against the displays' boxes: a bone's root-space point is covered when the way to it enters a box before it
 * (beyond float error, as on a face the point lies on), unless that display is weighted to the bone (its own part, which it shows
 * through). A box holding the bone's origin or tip is its joint, where parts overlap: it does not cover the bone while the bone comes
 * out of it into view (a spot on its part outside the box is behind no display but its own part or a child's, as a control bone inside
 * its children's parts), so a chain stays whole across its joints; a bone heading off behind it or behind other displays, as a strand
 * behind its parent's plate or a sibling's, hides entirely, leaving no stub. shortcut: 8 spots along that part; a bone showing for less
 * than an eighth of it may lose its joint stretch. A null has no part: it hides only behind a box, so one inside a hand or foot still shows. The line shader
 * (lineShown) does the same per pixel.
 */
function occluded(local: Vector3, node?: string): boolean {
    if (overlayMode !== 'occlusion') return false;
    const { root, getCamera } = view!, camera = getCamera(), point = local.clone().applyMatrix4(root.matrixWorld);
    camera.getWorldPosition(eye); camera.getWorldDirection(forward);
    // An orthographic view looks along one direction from its plane, a perspective one from the eye.
    const ortho = (camera as OrthographicCamera).isOrthographicCamera, start = (target: Vector3) => ortho ? target.clone().addScaledVector(forward, forward.dot(eye) - forward.dot(target)) : eye;
    const parents = boneParents(root), bone = node !== undefined && parents.has(node) ? node : undefined;
    const found = bone === undefined ? undefined : findRigNode(root, bone)?.bone, world = found && posedWorlds(root).get(found.id)!;
    const ends = found && world ? [new Vector3(), new Vector3(0, found.length, 0)].map(end => end.applyMatrix4(world).applyMatrix4(root.matrixWorld)) : [];
    /** Where the way to a world point starts and ends in the current box, and the way's length. */
    const span = (target: Vector3): [number, number, number] => {
        const begin = start(target), length = begin.distanceTo(target);
        from.copy(begin).applyMatrix4(inverse); way.copy(target).applyMatrix4(inverse).sub(from);
        let enter = 0, exit = 1;
        for (const axis of ['x', 'y', 'z'] as const) {
            if (!way[axis]) { if (from[axis] < box.min[axis] || from[axis] > box.max[axis]) exit = -1; continue; }
            const a = (box.min[axis] - from[axis]) / way[axis], b = (box.max[axis] - from[axis]) / way[axis];
            enter = Math.max(enter, Math.min(a, b)); exit = Math.min(exit, Math.max(a, b));
        }
        return [enter * length, exit * length, length];
    };
    // Entered before the point, beyond float error (as on a face the point lies on).
    const entered = (target: Vector3) => { const [enter, exit, length] = span(target); return enter <= exit && enter < length - 1e-3; };
    const holds = (end: Vector3) => box.distanceToPoint(end.clone().applyMatrix4(inverse)) <= 1e-4;
    /** Visits, loaded into box and inverse, each box entered before a world point (beyond float error) that is not the bone's own part, with its bones; true stops with true. */
    const before = (target: Vector3, visit: (bound: string[]) => boolean): boolean => {
        const begin = start(target);
        raycaster.set(begin, ortho ? forward : target.clone().sub(eye).normalize());
        raycaster.far = begin.distanceTo(target);
        for (const batch of objectBatches(root)) for (const id of batchRayCandidates(batch, raycaster, candidates)) {
            if (!isInstanceRendered(batch, id) || !getInstanceLocalBox(batch, id, box) || !getInstanceWorldMatrix(batch, id, inverse).determinant()) continue;
            inverse.invert();
            const bound = bone === undefined ? [] : boundBones(root, objectUuidAt(root, batch, id));
            if (entered(target) && !(bone !== undefined && bound.includes(bone)) && visit(bound)) return true;
        }
        return false;
    };
    // Joints are settled after this pass: their test walks the boxes again.
    const leaves: [Vector3, Vector3, number][] = [];
    if (before(point, () => {
        if (bone === undefined) { const [, exit, length] = span(point); return exit < length - 1e-3; }
        const held = ends.findIndex(holds), other = ends[1 - held];
        if (held < 0) return true;
        // Where the bone leaves it: the end of its stretch inside the box, by the slab test along held→other.
        from.copy(ends[held]).applyMatrix4(inverse); way.copy(other).applyMatrix4(inverse).sub(from);
        let exit = 1;
        for (const axis of ['x', 'y', 'z'] as const) if (way[axis]) exit = Math.min(exit, Math.max((box.min[axis] - from[axis]) / way[axis], (box.max[axis] - from[axis]) / way[axis]));
        leaves.push([ends[held], other, Math.max(0, exit)]);
        return false;
    })) return true;
    return leaves.some(([held, other, exit]) => [1, 2, 3, 4, 5, 6, 7, 8].every(step =>
        before(held.clone().lerp(other, exit + (1 - exit) * step / 8), bound => !bound.some(id => parents.get(id) === bone))));
}

const boneParents = (root: Group) => new Map(rigOf(root).flatMap(armature => armature.bones.map(bone => [bone.id, bone.parent] as const)));
/** The bones a display is weighted to, heaviest first. shortcut: occlusion reads the first two; give the boxes more slots if three-bone displays show. */
function boundBones(root: Group, uuid: string | undefined): string[] {
    for (const armature of rigOf(root)) {
        const weights = uuid === undefined ? undefined : armature.weights[uuid];
        if (weights) return Object.keys(weights).filter(id => weights[id] > 0).sort((a, b) => weights[b] - weights[a]).slice(0, 2);
    }
    return [];
}
/** Bones by 1-based slot for the line shader, which matches the bones of a line against those of a box. */
const boneSlots = (root: Group) => new Map(rigOf(root).flatMap(armature => armature.bones).map((bone, index) => [bone.id, index + 1]));

/**
 * Occlusion per pixel on the GPU: each line fragment runs occluded()'s test against every shown display's box, stored as its
 * world-to-box matrix (4 columns), min, max and its bones (slots of its two bones and of their parents, 0 for none): 7 vec4s a box. shortcut: every box is tested per pixel; cull to boxes near the bones if big scenes lag.
 */
let boxes = new StorageBufferAttribute(new Float32Array(28), 4);
const boxElements = storage(boxes, 'vec4').toReadOnly().onObjectUpdate(() => boxes);
const boxCount = uniform(0, 'int'), eyeNode = uniform(new Vector3()), forwardNode = uniform(new Vector3()), orthoNode = uniform(0), rootNode = uniform(new Matrix4());
// lineBone: slot of the line's bone, -1 for none, so it never meets a box's 0. Interpolation leaves it a hair off a whole
// number, which fails an exact match on some pixels and dashes the line: rounded back.
const linePoint = varying(positionGeometry), lineWhole = varying(attribute('whole', 'float')), lineBone = varying(attribute('bone', 'float')).round();
// The line's bone's origin and tip in root space, the same at each of its vertices.
const lineOrigin = varying(attribute('origin', 'vec3')), lineTip = varying(attribute('tip', 'vec3'));
/** Distances along origin→point where box `index` starts and ends; a start past the end misses it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const boxSpan = (index: any, origin: any, point: any, far: any) => {
    const base = index.mul(7), column = (offset: number) => boxElements.element(base.add(offset));
    const matrix = mat4(column(0), column(1), column(2), column(3)), from = matrix.mul(vec4(origin, 1)).xyz;
    // A way along a face's plane: a tiny step instead of zero keeps that slab all or nothing, as on the CPU.
    const way = matrix.mul(vec4(point, 1)).xyz.sub(from), step = select(way.abs().lessThan(vec3(1e-9)), vec3(1e-9), way);
    const a = column(4).xyz.sub(from).div(step), b = column(5).xyz.sub(from).div(step), near = min(a, b), farther = max(a, b);
    return vec2(max(max(near.x, near.y), max(near.z, 0)), min(min(farther.x, farther.y), min(farther.z, 1))).mul(far);
};
/** Where the way to a world point starts: an orthographic view looks along one direction from its plane, a perspective one from the eye. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rayStart = (point: any) => select(orthoNode.greaterThan(.5), point.add(forwardNode.mul(forwardNode.dot(eyeNode).sub(forwardNode.dot(point)))), eyeNode);
/** Whether box `index` holds a world-space point, with float slack. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const boxHolds = (index: any, point: any) => {
    const base = index.mul(7), column = (offset: number) => boxElements.element(base.add(offset));
    const local = mat4(column(0), column(1), column(2), column(3)).mul(vec4(point, 1)).xyz;
    return all(local.greaterThanEqual(column(4).xyz.sub(1e-4))).and(all(local.lessThanEqual(column(5).xyz.add(1e-4))));
};
const lineShown = Fn(() => {
    const point = rootNode.mul(vec4(linePoint, 1)).xyz;
    const origin = rayStart(point);
    const far = point.sub(origin).length(), covered = bool(false).toVar();
    const boneOrigin = rootNode.mul(vec4(lineOrigin, 1)).xyz.toVar(), boneTip = rootNode.mul(vec4(lineTip, 1)).xyz.toVar();
    /** A box's `span` along a way `length` long: entered before the way's end (beyond float error). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entered = (span: any, length: any) => span.x.lessThanEqual(span.y).and(span.x.lessThan(length.sub(1e-3)));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const own = (slot: any) => { const bones = boxElements.element(slot.mul(7).add(6)); return bones.x.equal(lineBone).or(bones.y.equal(lineBone)); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const childPart = (slot: any) => { const bones = boxElements.element(slot.mul(7).add(6)); return bones.z.equal(lineBone).or(bones.w.equal(lineBone)); };
    Loop({ start: int(0), end: boxCount, type: 'int', name: 'slot' }, ({ slot }: { slot: unknown }) => {
        const span = boxSpan(slot, origin, point, far);
        // occluded(): for a null a box left before the point; for a bone a box holding neither end, or a joint it does not come out of into view.
        If(entered(span, far).and(own(slot).not()), () => {
            const holdsOrigin = boxHolds(slot, boneOrigin), held = select(holdsOrigin, boneOrigin, boneTip).toVar(), other = select(holdsOrigin, boneTip, boneOrigin).toVar();
            If(lineBone.lessThan(0), () => {
                If(span.y.lessThan(far.sub(1e-3)), () => { covered.assign(true); Break(); });
            }).ElseIf(holdsOrigin.or(boxHolds(slot, boneTip)).not(), () => { covered.assign(true); Break(); }).Else(() => {
                const exit = boxSpan(slot, held, other, float(1)).y.toVar(), seen = bool(false).toVar();
                Loop({ start: int(1), end: int(9), type: 'int', name: 'step' }, ({ step }: { step: unknown }) => {
                    const spot = mix(held, other, mix(exit, float(1), float(step).div(8))).toVar(), begin = rayStart(spot).toVar(), length = spot.sub(begin).length().toVar();
                    const hidden = bool(false).toVar();
                    Loop({ start: int(0), end: boxCount, type: 'int', name: 'cover' }, ({ cover }: { cover: unknown }) => {
                        If(entered(boxSpan(cover, begin, spot, length), length).and(own(cover).or(childPart(cover)).not()), () => { hidden.assign(true); Break(); });
                    });
                    If(hidden.not(), () => { seen.assign(true); Break(); });
                });
                If(seen.not(), () => { covered.assign(true); Break(); });
            });
        });
    });
    return lineWhole.greaterThan(.5).or(covered.not());
})();

/** The shown displays' boxes for the line shader; none outside the occlusion mode. */
function uploadBoxes(root: Group): void {
    const values: number[] = [], slots = boneSlots(root), slot = (id?: string) => (id && slots.get(id)) || 0, parents = boneParents(root);
    const parentSlot = (id?: string) => slot(id && parents.get(id) || undefined);
    if (overlayMode === 'occlusion') for (const batch of objectBatches(root)) for (let id = 0; id < getInstanceCount(batch); id++) {
        if (!isInstanceRendered(batch, id) || !getInstanceLocalBox(batch, id, box) || !getInstanceWorldMatrix(batch, id, inverse).determinant()) continue;
        const [first, second] = boundBones(root, objectUuidAt(root, batch, id));
        values.push(...inverse.invert().elements, box.min.x, box.min.y, box.min.z, 0, box.max.x, box.max.y, box.max.z, 0,
            slot(first), slot(second), parentSlot(first), parentSlot(second));
    }
    if (values.length > boxes.array.length) boxes = new StorageBufferAttribute(new Float32Array(values.length * 2), 4);
    (boxes.array as Float32Array).set(values);
    boxes.needsUpdate = true;
    boxCount.value = values.length / 28;
}

function rebuildLines(): void {
    const { root, lines, getCamera } = view!;
    const armatures = rigOf(root);
    lines.visible = boneMode && overlayMode !== 'off' && armatures.some(armature => armature.bones.length || armature.nulls.length);
    if (!lines.visible) return;
    // The controls move the camera between frames; its world matrix is otherwise refreshed only by the render after this.
    const camera = getCamera();
    camera.updateMatrixWorld();
    camera.getWorldPosition(eyeNode.value); camera.getWorldDirection(forwardNode.value);
    orthoNode.value = (camera as OrthographicCamera).isOrthographicCamera ? 1 : 0;
    rootNode.value.copy(root.matrixWorld);
    // Moving, hiding, showing or binding a display changes what covers the bones.
    const covers = overlayMode === 'occlusion' ? JSON.stringify([root.matrixWorld.elements, armatures,
        objectBatches(root).map(batch => [batch.id, batch.count, getBatchMatrixVersion(batch), getInstanceValueVersion(batch, entityVisibleAttributeName)])]) : '';
    if (covers !== view!.covers) { view!.covers = covers; uploadBoxes(root); }
    const signature = JSON.stringify([armatures, selection, ikPreview && !animationSession(root).enabled, [...(root.userData.rigPose as Map<string, number[]> | undefined) ?? []]]);
    if (signature === view!.signature) return;
    view!.signature = signature;
    const worlds = posedWorlds(root), chosen = new Set(selection), slots = boneSlots(root), positions: number[] = [], colors: number[] = [], wholes: number[] = [], owners: number[] = [], origins: number[] = [], tips: number[] = [];
    // Selected ones draw whole over the displays: the line shader skips its occlusion for them. Nulls have no part of their own.
    const segment = (a: Vector3, b: Vector3, color: number, whole: boolean, bone?: RigBone, [origin, tip] = [a, a]) => {
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
        for (let index = 0; index < 2; index++) {
            origins.push(origin.x, origin.y, origin.z); tips.push(tip.x, tip.y, tip.z);
            colors.push((color >> 16 & 255) / 255, (color >> 8 & 255) / 255, (color & 255) / 255); wholes.push(+whole);
            owners.push(bone ? slots.get(bone.id)! : -1);
        }
    };
    for (const armature of armatures) {
        for (const bone of armature.bones) {
            if (isRigNodeHidden(armature, bone)) continue;
            const world = worlds.get(bone.id)!, whole = chosen.has(bone.id), color = whole ? 0xffffff : rigBoneColors[bone.color % rigBoneColors.length];
            const origin = new Vector3().applyMatrix4(world), tip = new Vector3(0, bone.length, 0).applyMatrix4(world), ring = boneRing(bone, world);
            const both: [Vector3, Vector3] = [origin, tip];
            ring.forEach((point, index) => {
                segment(origin, point, color, whole, bone, both); segment(point, tip, color, whole, bone, both); segment(point, ring[(index + 1) % 4], color, whole, bone, both);
            });
        }
        for (const point of armature.nulls) {
            if (isRigNodeHidden(armature, point)) continue;
            const world = worlds.get(point.id)!, center = new Vector3().applyMatrix4(world), whole = chosen.has(point.id), { corners, joined, color } = nullHandle(armature, point, world);
            corners.forEach((a, index) => corners.slice(0, index).forEach((b, other) => { if (joined(index, other)) segment(b, a, whole ? 0xffffff : color, whole); }));
            const target = point.ikTarget && worlds.get(point.ikTarget);
            if (target) segment(center, new Vector3().applyMatrix4(target), 0x707070, whole);
        }
    }
    // Nothing to draw (all eye-hidden): an empty draw is skipped.
    lines.count = positions.length ? 1 : 0;
    const geometry = lines.draw.geometry;
    for (const [name, values, size] of [['position', positions, 3], ['color', colors, 3], ['whole', wholes, 1], ['bone', owners, 1], ['origin', origins, 3], ['tip', tips, 3]] as const) {
        const attribute = geometry.getAttribute(name) as Float32BufferAttribute | undefined;
        if (attribute?.array.length === values.length) { (attribute.array as Float32Array).set(values); attribute.needsUpdate = true; }
        else geometry.setAttribute(name, new Float32BufferAttribute(values, size));
    }
}

type Point = { x: number; y: number };
/** Root-space points to client pixels; undefined behind the camera. */
function projector(): (point: Vector3) => Point | undefined {
    const { root, renderer, getCamera } = view!, rect = renderer.domElement.getBoundingClientRect(), camera = getCamera();
    return point => {
        const value = point.clone().applyMatrix4(root.matrixWorld).project(camera);
        return value.z > 1 ? undefined : { x: (value.x + 1) / 2 * rect.width + rect.left, y: (1 - value.y) / 2 * rect.height + rect.top };
    };
}

const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
/** Inside or on a non-degenerate triangle. */
const inTriangle = (p: Point, a: Point, b: Point, c: Point) => {
    if (!cross(a, b, c)) return false;
    const signs = [cross(a, b, p), cross(b, c, p), cross(c, a, p)];
    return !(signs.some(value => value < 0) && signs.some(value => value > 0));
};

/** The null, else the bone, drawn nearest the pointer, within a few pixels or anywhere on its drawn body. */
function pick(event: PointerEvent): string | undefined {
    const screen = projector(), worlds = posedWorlds(view!.root), pointer = { x: event.clientX, y: event.clientY };
    let best: string | undefined, distance = Infinity;
    // A part a display covers is not picked. shortcut: the pointer's place along the drawn axis stands in for the 3D one, a little off in perspective.
    const consider = (armature: RigArmature, node: RigBone | RigNull, from: Vector3, to = from, body = false) => {
        const a = screen(from), b = screen(to);
        if (!a || !b) return;
        const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
        const amount = length ? Math.min(1, Math.max(0, ((pointer.x - a.x) * dx + (pointer.y - a.y) * dy) / length)) : 0;
        const value = Math.hypot(pointer.x - a.x - dx * amount, pointer.y - a.y - dy * amount);
        // Overlapping bodies go to the bone whose axis is nearest. A null, a point, gets a wider reach than a bone's line.
        if (value < distance && (value < (to === from ? 12 : 8) || body) && isShownAt(armature, node, from.clone().lerp(to, amount))) { distance = value; best = node.id; }
    };
    // An IK null sits on its chain's joint, where a bone's axis is always nearer: a null under the pointer wins over the bones.
    for (const armature of rigOf(view!.root)) for (const point of armature.nulls) {
        const world = worlds.get(point.id)!, corners = nullHandle(armature, point, world).corners.map(screen);
        // The handle's outline on screen: a point inside it is in a triangle of some three corners.
        const body = corners.every(Boolean) && corners.some((a, i) => corners.slice(0, i).some((b, j) => corners.slice(0, j).some(c => inTriangle(pointer, a!, b!, c!))));
        consider(armature, point, new Vector3().applyMatrix4(world), undefined, body);
    }
    if (best) return best;
    for (const armature of rigOf(view!.root)) {
        for (const bone of armature.bones) {
            const world = worlds.get(bone.id)!, from = new Vector3().applyMatrix4(world), to = new Vector3(0, bone.length, 0).applyMatrix4(world);
            const origin = screen(from), end = screen(to), ring = boneRing(bone, world).map(screen);
            // The octahedron's faces: each ring edge to the origin and to the tip.
            const body = !!origin && !!end && ring.length > 0 && ring.every(Boolean)
                && ring.some((point, index) => [origin, end].some(apex => inTriangle(pointer, apex, point!, ring[(index + 1) % 4]!)));
            consider(armature, bone, from, to, body);
        }
    }
    return best;
}

/** Box select in bone mode: bones (by their middle) and nulls inside and shown there win over displays, as a click on a bone does; none leaves the displays. */
function boxSelect(a: Point, b: Point): void {
    const screen = projector(), worlds = posedWorlds(view!.root), ids: string[] = [];
    const inside = (point?: Point) => !!point && point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x) && point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y);
    for (const armature of rigOf(view!.root)) {
        for (const bone of armature.bones) {
            const middle = new Vector3(0, bone.length / 2, 0).applyMatrix4(worlds.get(bone.id)!);
            if (inside(screen(middle)) && isShownAt(armature, bone, middle)) ids.push(bone.id);
        }
        for (const point of armature.nulls) {
            const center = new Vector3().applyMatrix4(worlds.get(point.id)!);
            if (inside(screen(center)) && isShownAt(armature, point, center)) ids.push(point.id);
        }
    }
    if (ids.length) selectRigNodes(ids, { center: true });
}

/** Steps counted from the drag's start, or from zero (the grid) with align, as the editor's gizmo snaps. */
const snap = (value: number, start: number, step: number | null, align: boolean) => {
    const from = align ? 0 : start;
    return step ? from + Math.round((value - from) / step) * step : value;
};

export function initRigView({ scene, renderer, getCamera, getControls, root, editor, isVertexMode }: { scene: Scene; renderer: Renderer; getCamera: () => Camera;
    getControls: () => { enabled: boolean }; root: Group; editor: TransformControls; isVertexMode: () => boolean }): void {
    const { transformControls: controls } = setupGizmo(getCamera(), renderer, scene);
    const proxy = new Object3D();
    scene.add(proxy);
    // One non-instanced draw of the whole skeleton, like the hover line overlay.
    const material = new LineBasicNodeMaterial({ vertexColors: true, depthTest: false, depthWrite: false, transparent: true });
    material.maskNode = lineShown;
    const lines = new OverlayBatch('lines', new BufferGeometry(), material);
    lines.count = 1; lines.renderOrder = 998; lines.matrixAutoUpdate = false;
    scene.add(lines);
    view = { root, renderer, getCamera, controls, editor, proxy, lines, signature: '', covers: '' };

    let drag: { pivotEdit: boolean; edit?: RigEdit; animation?: AnimationSnapshot; moved: boolean; position: Vector3; quaternion: Quaternion; scale: Vector3;
        sizes: Map<string, { length: number; width: number }>; values: ReturnType<typeof readGizmoDragValues>;
        start: Matrix4; rests: (readonly [RigArmature, string, Matrix4])[]; nullSizes: [RigNull, number][]; turns: [RigArmature, RigNull, Matrix4, boolean][] } | undefined;
    controls.addEventListener('dragging-changed', event => { getControls().enabled = !(event as unknown as { value: boolean }).value; });
    controls.addEventListener('mouseDown', () => {
        if (!anchorId()) return;
        // As the editor's gizmo: a move with editPivot held places the pivot and leaves the bones.
        const pivotEdit = controls.mode === 'translate' && isShortcutPressed('editPivot');
        if (!pivotEdit) window.dispatchEvent(new Event('pde:transform-start'));
        const sizes = new Map(selection.flatMap(id => { const bone = findRigNode(root, id)?.bone; return bone ? [[id, { length: bone.length, width: bone.width }] as const] : []; }));
        // Moves are measured from where the gizmo starts (the primary or the selection's middle), each top node from its own rest.
        const rests = [...selectedTops()].flatMap(([owner, ids]) => { const worlds = rigRestWorlds(owner); return ids.map(id => [owner, id, worlds.get(id)!.clone()] as const); });
        const nullSizes = selection.flatMap((id): [RigNull, number][] => { const point = findRigNode(root, id)?.null; return point ? [[point, point.size ?? 1]] : []; });
        // Each with whether its chain's end bone moves along in this drag.
        const turns = [...selectedTops()].flatMap(([owner, ids]) => {
            const moved = new Set(ids.flatMap(id => [id, ...rigDescendants(owner, id).map(node => node.id)]));
            return owner.nulls.filter(point => ids.includes(point.id)).map((point): [RigArmature, RigNull, Matrix4, boolean] => [owner, point, rigNullTurn(owner, point), moved.has(point.ikTarget ?? '')]);
        });
        proxy.updateMatrixWorld(true);
        drag = { pivotEdit, edit: pivotEdit || animating() ? undefined : beginRigEdit(root),
            animation: !pivotEdit && animating() ? captureAnimationSnapshot(root) : undefined, moved: false,
            position: proxy.position.clone(), quaternion: proxy.quaternion.clone(), scale: proxy.scale.clone(), sizes, values: readGizmoDragValues(),
            start: root.matrixWorld.clone().invert().multiply(proxy.matrixWorld), rests, nullSizes, turns };
    });
    controls.addEventListener('objectChange', () => {
        if (!drag || !anchorId()) return;
        const { values } = drag, fine = isShortcutPressed('fineAdjust'), scaleStep = fine ? values.fineScale : values.scale;
        if (controls.mode === 'translate') {
            const step = fine ? values.finePosition : values.position, local = controls.space === 'local', axis = controls.axis ?? '';
            const origin = values.align ? new Vector3() : drag.position, delta = proxy.position.clone().sub(origin);
            if (local) delta.applyQuaternion(drag.quaternion.clone().invert());
            // Undragged axes keep their off-grid value with align.
            if (step) for (const key of ['x', 'y', 'z'] as const) if (!values.align || axis.includes(key.toUpperCase())) delta[key] = Math.round(delta[key] / step) * step;
            if (local) delta.applyQuaternion(drag.quaternion);
            proxy.position.copy(origin).add(delta);
            if (drag.pivotEdit) return;
        }
        if (controls.mode === 'scale' && !animating()) {
            // The gizmo scales in the bone's own axes: Y is its length, X or Z (whichever moved more) its width; steps are of length and width.
            const factor = proxy.scale.clone().divide(drag.scale), across = Math.abs(Math.abs(factor.x - 1) >= Math.abs(factor.z - 1) ? factor.x : factor.z);
            for (const [id, size] of drag.sizes) {
                const bone = findRigNode(root, id)?.bone;
                if (!bone) continue;
                bone.length = Math.max(0, snap(size.length * Math.abs(factor.y), size.length, scaleStep, values.align));
                bone.width = Math.max(0, snap(size.width * across, size.width, scaleStep, values.align));
            }
            // A null's handle keeps its shape: the axis that moved most sizes all of it.
            const most = Math.abs(factor.toArray().reduce((a, b) => Math.abs(b - 1) > Math.abs(a - 1) ? b : a));
            for (const [point, size] of drag.nullSizes) point.size = Math.max(0, snap(size * most, size, scaleStep, values.align));
            rigDragged();
            return;
        }
        if (controls.mode === 'scale') for (const key of ['x', 'y', 'z'] as const) proxy.scale[key] = snap(proxy.scale[key], drag.scale[key], scaleStep, values.align);
        proxy.updateMatrixWorld(true);
        const delta = root.matrixWorld.clone().invert().multiply(proxy.matrixWorld).multiply(drag.start.clone().invert());
        if (drag.edit) {
            // One move for every selected subtree; bound displays ride along.
            for (const [owner, id, rest] of drag.rests) setRigRestWorld(owner, id, delta.clone().multiply(rest));
            // A null turned together with its chain keeps its turn relative to it, or the end bone would turn twice.
            if (controls.mode === 'rotate') for (const [owner, point, turn, carried] of drag.turns) {
                const spin = new Matrix4().extractRotation(delta);
                setRigNullTurn(owner, point, carried ? spin.clone().multiply(turn).multiply(spin.invert()) : spin.multiply(turn));
            }
            drag.edit.follow();
            rigDragged();
            return;
        }
        // Each move keys again from the drag's start, so bound displays follow live and the skin is never keyed into them; like a
        // display drag, only the channels that changed get keys.
        restoreAnimationSnapshot(root, drag.animation);
        const posed: Map<string, number[]> = root.userData.rigPose ??= new Map(), worlds = posedWorlds(root), tops = [...selectedTops(true)];
        for (const [armature, ids] of tops) for (const id of ids) {
            for (const node of [{ id }, ...rigDescendants(armature, id, entry => rigPoseParent(armature, entry))]) posed.set(node.id, delta.clone().multiply(worlds.get(node.id)!).toArray());
        }
        recordAnimationTransform(root, drag.animation);
        previewAnimation(root);
        drag.moved = true;
    });
    controls.addEventListener('mouseUp', () => {
        const ended = drag;
        drag = undefined;
        if (!ended) return;
        const anchor = anchorId();
        if (ended.pivotEdit && anchor) {
            const world = anchorWorld(anchor);
            if (world.determinant()) pivot = proxy.position.clone().applyMatrix4(world.invert());
            syncGizmo();
            return;
        }
        if (ended.edit) { ended.edit.commit(); syncGizmo(); return; }
        if (!ended.moved) return;
        const after = captureAnimationSnapshot(root);
        recordStateChange({ before: ended.animation, after, apply: state => restoreAnimationSnapshot(root, state),
            refresh: () => { refreshHistory(root); window.dispatchEvent(new Event('pde:animation-changed')); } });
        syncGizmo();
    });

    // Capture on the canvas parent runs before the editor's own pointer handlers on the canvas.
    let press: (Point & { hit?: string; box: boolean; free: boolean; toggle: boolean; gizmo?: Matrix4 }) | undefined;
    const pose = (object: Object3D) => new Matrix4().compose(object.position, object.quaternion, object.scale);
    renderer.domElement.parentElement!.addEventListener('pointerdown', event => {
        delete renderer.domElement.dataset.rigPointer;
        press = undefined;
        if (!boneMode || event.button !== 0 || event.target !== renderer.domElement) return;
        // Gizmo hover only updates on pointer moves; refresh it so a press without one (a second click, pen, touch) still finds a handle.
        const rect = renderer.domElement.getBoundingClientRect();
        const pointer = { x: (event.clientX - rect.left) / rect.width * 2 - 1, y: -(event.clientY - rect.top) / rect.height * 2 + 1, button: 0 };
        controls.pointerHover(pointer); editor.pointerHover(pointer);
        // A click on either gizmo picks what is behind it; a press that moves the gizmo is a drag (objectChange below).
        const gizmo = [controls, editor].find(gizmo => gizmo.object && gizmo.axis)?.object;
        const box = matchesPointerShortcut(event, 'boxSelect');
        // Box select and vertex mode keep their presses, though bones are drawn over them.
        const free = !isVertexMode() && !box;
        const hit = free && pickFilter !== 'displays' ? pick(event) : undefined;
        // A press on a bone (or, with bones only, anywhere) is not the editor's selection click, but dragging from it still orbits the camera.
        if (hit || (free && pickFilter === 'bones')) renderer.domElement.dataset.rigPointer = 'bone';
        press = { x: event.clientX, y: event.clientY, hit, box, free, toggle: matchesPointerShortcut(event, 'multiSelect'), gizmo: gizmo && pose(gizmo) };
    }, { capture: true });
    for (const gizmo of [controls, editor]) gizmo.addEventListener('objectChange', () => {
        if (!press?.gizmo || press.gizmo.equals(pose(gizmo.object!))) return;
        press = undefined;
        // Also read by the editor's click (controls/gizmo/gizmo.ts) on this pointerup.
        renderer.domElement.dataset.rigPointer = 'gizmo';
    });
    // Runs after the editor's own click and box selection on the canvas.
    window.addEventListener('pointerup', event => {
        const started = press;
        delete renderer.domElement.dataset.rigPointer;
        press = undefined;
        if (!started) return;
        if (Math.hypot(event.clientX - started.x, event.clientY - started.y) > 5) {
            if (started.box && !isVertexMode() && pickFilter !== 'displays') {
                boxSelect(started, event);
                // Bones only: the editor's marquee (kept for its rectangle) picked displays too; drop them.
                if (pickFilter === 'bones') { (root.userData.resetSelection as (() => void) | undefined)?.(); objectsSelected = false; syncGizmo(); }
            }
            return;
        }
        if (started.hit) selectRigNode(started.hit, started.toggle);
        else if (!started.toggle && started.free && pickFilter === 'bones') {
            // Bones only kept this click from the editor, so its deselect of displays happens here.
            (root.userData.resetSelection as (() => void) | undefined)?.();
            objectsSelected = false;
            selectRigNode(null);
        }
        // A click that left nothing selected releases the bones too.
        else if (!started.toggle && selection.length && !objectsSelected) selectRigNode(null);
    });
    for (const name of ['mode-changed', 'space-changed']) editor.addEventListener(name, () => { if (!controls.dragging) syncGizmo(); });
    window.addEventListener('pde:selection-changed', event => {
        const detail = (event as CustomEvent).detail;
        if (detail?.rig) return;
        // The editor's selection holds Sets; a display selection hides the bone gizmo so one drag moves one thing.
        objectsSelected = !!(detail?.groups?.size || detail?.objects?.size);
        syncGizmo();
    });
    for (const name of ['pde:rig-changed', 'pde:animation-preview', 'pde:history-restored', 'pde:animation-mode-changed', 'pde:rig-ik-preview-changed']) window.addEventListener(name, syncGizmo);
    window.addEventListener('pde:active-project-changed', () => selectRigNode(null));
}

/** Per frame: follows camera swaps, the root's transform, pose changes and the editor's rotation step. */
export function updateRigView(): void {
    if (!view) return;
    view.controls.camera = view.getCamera();
    view.root.updateWorldMatrix(true, false);
    view.lines.matrix.copy(view.root.matrixWorld);
    view.lines.matrixWorldNeedsUpdate = true;
    if (selection.some(id => !findRigNode(view!.root, id))) selectRigNodes(selection.filter(id => findRigNode(view!.root, id)), { keepDisplays: true, center: anchorCenter });
    // The editor's gizmo carries the rotation step (settings, fine adjust); translation and scale steps are applied on each move.
    if (view.controls.rotationSnap !== view.editor.rotationSnap) view.controls.setRotationSnap(view.editor.rotationSnap);
    rebuildLines();
    if (boneMode && view.controls.object && !view.controls.dragging && animating()) syncGizmo();
}
