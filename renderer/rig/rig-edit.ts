import { Matrix4, Quaternion, Vector3, type Group } from 'three/webgpu';
import { getAllGroupChildren, getGroups, getGroupWorldMatrix, normalizePivotToVector3, shouldUseGroupPivot } from '../controls/grouping/group';
import { applyTransformHistoryState, captureTransformState, recordStateChange, refreshHistory } from '../controls/undo-redo/scene-history';
import { getInstanceMatrix, invalidateBatchBounds, objectRef, objectSlots, setInstanceMatrix, type ObjectBatch } from '../scene-store/object-access';
import { removeAnimationTargets } from '../animation/animation-state';
import type { AnimationData } from '../animation/animation-data';
import { captureRig, restoreRig, rigData, rigGroupBones, rigJointBone, rigJointPartner, rigNodeIds, rigRestWorlds } from './rig-data';

export function rigChanged(): void { window.dispatchEvent(new Event('pde:rig-changed')); }

const nearIdentity = (matrix: Matrix4) => matrix.elements.every((value, index) => Math.abs(value - (index % 5 === 0 ? 1 : 0)) < 1e-6);

/**
 * Starts an edit-mode rig change. follow() carries bound displays along their bones' rest moves, blended by weight like the skin
 * (in Blockbench a bone moved in edit mode carries its mesh), and groups with the bone all their displays share (rigGroupBones);
 * commit() records the rig, those displays and groups as one undo step, with the keys of deleted bones and nulls (as a deleted group's).
 */
export function beginRigEdit(root: Group) {
    const before = captureRig(root);
    const bound = [...new Set(before.armatures.flatMap(armature => Object.keys(armature.weights)))];
    const groups = getGroups(root), members = new Map([...groups.keys()].map(id => [id, getAllGroupChildren(root, id).map(child => child.id)]));
    const followers = new Map(before.armatures.map(armature => [armature.id, rigGroupBones(armature, members)]));
    const groupIds = [...followers.values()].flatMap(entry => [...entry.keys()]);
    const groupStarts = new Map(groupIds.map(id => { const group = groups.get(id)!;
        return [id, { matrix: getGroupWorldMatrix(group), pivot: shouldUseGroupPivot(group) ? normalizePivotToVector3(group.pivot) : null }]; }));
    const transform = bound.length ? captureTransformState(root, objectSlots(root, bound), groupIds) : undefined;
    const rests = new Map(before.armatures.map(armature => [armature.id, rigRestWorlds(armature)]));
    const starts = new Map<string, Matrix4>(), moved = new Set<string>(), movedGroups = new Set<string>();
    for (const id of bound) {
        const ref = objectRef(root, id);
        if (ref) starts.set(id, getInstanceMatrix(ref.mesh, ref.instanceId, new Matrix4()));
    }
    const follow = (): void => {
        const batches = new Set<ObjectBatch>(), blend = new Matrix4();
        root.updateWorldMatrix(true, true);
        for (const armature of rigData(root).armatures) {
            const was = rests.get(armature.id), moves = new Map<string, Matrix4>();
            if (!was) continue;
            for (const [id, world] of rigRestWorlds(armature)) {
                const old = was.get(id);
                if (old && old.determinant() !== 0) moves.set(id, world.clone().multiply(old.clone().invert()));
            }
            for (const [id, weights] of Object.entries(armature.weights)) {
                const start = starts.get(id), ref = objectRef(root, id);
                if (!start || !ref) continue;
                blend.elements.fill(0);
                let sum = 0;
                // A joint piece rides with the bone across the joint only: blending two rest turns would shrink it a little on every edit.
                const joint = rigJointBone(armature, weights);
                for (const [bone, weight] of joint ? [[rigJointPartner(armature, joint, weights)!, 1] as const] : Object.entries(weights)) {
                    const move = weight > 0 ? moves.get(bone) : undefined;
                    if (!move) continue;
                    for (let index = 0; index < 16; index++) blend.elements[index] += move.elements[index] * weight;
                    sum += weight;
                }
                if (sum) blend.multiplyScalar(1 / sum); else blend.identity();
                if (nearIdentity(blend) && !moved.has(id)) continue;
                moved.add(id);
                // Instance matrices are relative to their batch, bones to the project root.
                const toBatch = ref.mesh.matrixWorld.clone().invert().multiply(root.matrixWorld);
                setInstanceMatrix(ref.mesh, ref.instanceId, toBatch.clone().multiply(blend).multiply(toBatch.invert()).multiply(start));
                batches.add(ref.mesh);
            }
            for (const [id, bone] of followers.get(armature.id) ?? []) {
                const start = groupStarts.get(id), group = groups.get(id), move = moves.get(bone);
                if (!start || !group || !move || nearIdentity(move) && !movedGroups.has(id)) continue;
                movedGroups.add(id);
                group.matrix = move.clone().multiply(start.matrix);
                group.matrix.decompose(group.position ??= new Vector3(), group.quaternion ??= new Quaternion(), group.scale ??= new Vector3());
                if (start.pivot) group.pivot = start.pivot.clone().applyMatrix4(move);
            }
        }
        batches.forEach(invalidateBatchBounds);
    };
    const commit = (): void => {
        const after = captureRig(root);
        if (JSON.stringify(after) === JSON.stringify(before)) return;
        const kept = rigNodeIds(root), removed = new Set(before.armatures.flatMap(armature => [...armature.bones, ...armature.nulls]).map(node => node.id).filter(id => !kept.has(id)));
        let animation: { before: AnimationData; after: AnimationData } | undefined;
        if (removed.size && root.userData.animation) {
            const was = structuredClone(root.userData.animation as AnimationData);
            removeAnimationTargets(root, removed);
            animation = { before: was, after: structuredClone(root.userData.animation as AnimationData) };
        }
        const afterTransform = moved.size || movedGroups.size ? captureTransformState(root, objectSlots(root, bound), groupIds) : undefined;
        recordStateChange({
            before: { rig: before, transform: afterTransform && transform, animation: animation?.before },
            after: { rig: after, transform: afterTransform, animation: animation?.after },
            apply: state => {
                restoreRig(root, state.rig);
                if (state.transform) applyTransformHistoryState(root, state.transform);
                if (state.animation) root.userData.animation = structuredClone(state.animation);
            },
            refresh: () => { if (afterTransform) refreshHistory(root); rigChanged(); }
        });
        if (afterTransform) window.dispatchEvent(new CustomEvent('pde:scene-updated'));
        rigChanged();
    };
    return { before, follow, commit };
}
export type RigEdit = ReturnType<typeof beginRigEdit>;

/** Applies a rig edit as one undo step; a failed edit is rolled back and rethrown. */
export function editRig(root: Group, action: () => void): void {
    const edit = beginRigEdit(root);
    try { action(); } catch (error) { restoreRig(root, edit.before); throw error; }
    edit.follow();
    edit.commit();
}
