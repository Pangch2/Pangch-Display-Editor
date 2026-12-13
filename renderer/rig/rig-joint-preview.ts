import { Matrix4, type Group } from 'three/webgpu';
import { animationSession, renderModelTransform } from '../animation/animation-state';
import { updateSelectionOverlayObject } from '../controls/selection/overlay';
import { getInstanceCount, getInstanceLocalBox, markInstanceRows, objectRef, type ObjectBatch } from '../scene-store/object-access';
import { isNullIkOn, rigDescendants, rigJointBone, rigRestWorlds, type RigData } from './rig-data';
import { isBoneMode, rigIkPreview } from './rig-view';
import { applyRigPose, hasNullIk, rigJointMatrix, rigRestPose, type RigJointDisplay } from './rig-pose';

/**
 * Edit-mode joint preview: the GPU shows each joint piece filled for the bones' current bend while the scene keeps the modeled
 * piece, so saving, undo and editing never see the preview (summon export asks for it: rigJointPreviewMatrices). Before a render a piece's row holds its preview and is marked
 * for upload only when it changed; after the render the modeled matrix goes back without a mark, so the GPU keeps the preview.
 * The IK preview (rigIkPreview) goes the same way: an armature with null IK shows its displays as the animation preview poses them.
 */
let enabled = true;
type Slot = { mesh: ObjectBatch; instanceId: number; matrix: Matrix4 };
const shown = new Map<string, Slot & { version: number }>();
const restores: Array<[ObjectBatch, number, Matrix4]> = [];

// A drawn batch's values are views of one row buffer: a write to any of them (the selection mask, say) sends the whole row again.
const rowsVersion = (mesh: ObjectBatch): number => (mesh.instanceMatrix.data ?? mesh.instanceMatrix).version;

export function rigJointPreviewEnabled(): boolean { return enabled; }
export function setRigJointPreview(on: boolean): void {
    enabled = on;
    window.dispatchEvent(new Event('pde:rig-joint-preview-changed'));
}

/** In bone mode, while the preview reshapes joint pieces (edit mode), hand moves of a piece are refused: the scene holds a shape not drawn. */
export function isRigJointLocked(root: Group, ids: Iterable<string>): boolean {
    const rig = root.userData.rig as RigData | undefined, ik = rigIkPreview();
    if (!(enabled || ik) || !isBoneMode() || !rig || animationSession(root).enabled) return false;
    const list = [...ids];
    for (const armature of rig.armatures) {
        const solved = ik && hasNullIk(armature);
        // IK turns a chain's first bone and everything under it; the IK preview fills that armature's joints too.
        const moved = solved && new Set(armature.nulls.flatMap(point => isNullIkOn(point)
            ? [point.ikSource!, ...rigDescendants(armature, point.ikSource).map(node => node.id)] : []));
        for (const id of list) {
            const weights = armature.weights[id];
            if (weights && ((enabled || solved) && rigJointBone(armature, weights) || moved && Object.keys(weights).some(bone => moved.has(bone)))) return true;
        }
    }
    return false;
}
/** Events after which isRigJointLocked may answer differently. */
export const rigJointLockEvents = ['pde:rig-joint-preview-changed', 'pde:rig-ik-preview-changed', 'pde:bone-mode-changed', 'pde:rig-changed', 'pde:animation-mode-changed', 'pde:history-restored'];

function previews(root: Group): Map<string, Slot> {
    const wanted = new Map<string, Slot>(), rig = root.userData.rig as RigData | undefined, ik = rigIkPreview();
    // Outside bone mode displays move freely: the pieces stay as modeled rather than refit to each move.
    if (!(enabled || ik) || !isBoneMode() || animationSession(root).enabled || !rig) return wanted;
    const fromRoot = root.matrixWorld.clone().invert();
    // A display as modeled: its root-space matrix and model box (for joint pieces and the arms they meet), and its row.
    const shapes = new Map<string, (RigJointDisplay & { mesh: ObjectBatch; instanceId: number; toRoot: Matrix4; instance: Matrix4; model: Matrix4 }) | undefined>();
    const display = (id: string) => {
        if (shapes.has(id)) return shapes.get(id);
        const ref = objectRef(root, id), valid = ref && ref.instanceId < getInstanceCount(ref.mesh);
        const model = valid ? renderModelTransform(root, id, ref.mesh, ref.instanceId) : undefined, box = valid ? getInstanceLocalBox(ref.mesh, ref.instanceId)?.applyMatrix4(model!) : undefined;
        if (!ref || !box) { shapes.set(id, undefined); return undefined; }
        const instance = ref.mesh.getMatrixAt(ref.instanceId, new Matrix4()), toRoot = fromRoot.clone().multiply(ref.mesh.matrixWorld);
        const shape = { mesh: ref.mesh, instanceId: ref.instanceId, toRoot, instance, box, model: model!, matrix: toRoot.clone().multiply(instance).multiply(model!.clone().invert()) };
        shapes.set(id, shape);
        return shape;
    };
    for (const armature of rig.armatures) {
        if (ik && hasNullIk(armature)) {
            // The chains reach their nulls and the displays follow, skinned and joint-filled as in the animation preview.
            const pose = rigRestPose(armature), ids = Object.keys(armature.weights).filter(id => display(id));
            for (const id of ids) pose.set(id, { type: 'object', parent: null, matrix: display(id)!.matrix.toArray() });
            applyRigPose(pose, { armatures: [armature] }, id => display(id)?.box);
            for (const id of ids) {
                const shape = display(id)!, posed = pose.get(id)!.matrix;
                if (posed.every((value, index) => value === shape.matrix.elements[index])) continue;
                wanted.set(id, { mesh: shape.mesh, instanceId: shape.instanceId, matrix: shape.toRoot.clone().invert().multiply(new Matrix4().fromArray(posed)).multiply(shape.model) });
            }
            continue;
        }
        if (!enabled || !armature.bones.some(bone => bone.joint)) continue;
        let rest: Map<string, Matrix4> | undefined;
        for (const [id, weights] of Object.entries(armature.weights)) {
            const shape = rigJointBone(armature, weights) && display(id);
            if (!shape) continue;
            rest ??= rigRestWorlds(armature);
            const move = rigJointMatrix(armature, id, display, bone => rest!.get(bone), rest);
            if (!move || move.elements.every((value, index) => Math.abs(value - (index % 5 === 0 ? 1 : 0)) < 1e-9)) continue;
            // In batch space: batch ← root, the move, root ← batch, then the modeled instance.
            wanted.set(id, { mesh: shape.mesh, instanceId: shape.instanceId, matrix: shape.toRoot.clone().invert().multiply(move).multiply(shape.toRoot).multiply(shape.instance) });
        }
    }
    return wanted;
}

/** What the preview shows: each reshaped joint piece's instance matrix (in its batch); empty while the preview is off or outside bone mode. */
export function rigJointPreviewMatrices(root: Group): Map<string, Matrix4> {
    root.updateWorldMatrix(true, true);
    return new Map([...previews(root)].map(([id, slot]) => [id, slot.matrix]));
}

/** Right before a render: puts the previews in the rows that need an upload. Pair with endRigJointPreview. */
export function beginRigJointPreview(root: Group): void {
    const wanted = previews(root);
    for (const [id, last] of shown) {
        const next = wanted.get(id);
        if (next && next.mesh === last.mesh && next.instanceId === last.instanceId) continue;
        shown.delete(id);
        // The GPU still holds the preview: send the modeled row again, and the selection box back to it.
        if (last.instanceId < getInstanceCount(last.mesh)) {
            markInstanceRows(last.mesh.instanceMatrix, last.instanceId);
            updateSelectionOverlayObject(last.mesh, last.instanceId);
        }
    }
    for (const [id, next] of wanted) {
        const last = shown.get(id);
        restores.push([next.mesh, next.instanceId, next.mesh.getMatrixAt(next.instanceId, new Matrix4())]);
        next.mesh.setMatrixAt(next.instanceId, next.matrix);
        // A selection rebuild boxes the modeled matrix; put the box back on what is drawn (it uploads only when it moved).
        updateSelectionOverlayObject(next.mesh, next.instanceId);
        if (last && last.version === rowsVersion(next.mesh) && last.matrix.equals(next.matrix)) continue;
        markInstanceRows(next.mesh.instanceMatrix, next.instanceId);
        shown.set(id, { ...next, version: rowsVersion(next.mesh) });
    }
}

/** Right after the render: the scene gets its modeled matrices back. */
export function endRigJointPreview(): void {
    for (const [mesh, instanceId, modeled] of restores) mesh.setMatrixAt(instanceId, modeled);
    restores.length = 0;
}
