import { BoxGeometry, EdgesGeometry, LineBasicNodeMaterial, Matrix4, StorageBufferAttribute, Vector3, type Group } from 'three/webgpu';
import { positionLocal, vec4 } from 'three/tsl';
import { OverlayBatch, overlayInstance } from '../gpu-draw/overlay-batch';
import { entityVisibleAttributeName } from '../entity-material';
import { getInstanceLocalBox, getInstanceValue, getInstanceWorldMatrix, objectRef } from '../scene-store/object-access';
import { animationPoseAt, animationSession, renderModelTransform } from './animation-state';

// PDE's accent sky blue (#70c7ff in the UI CSS).
const material = new LineBasicNodeMaterial({ color: 0x70c7ff, transparent: true, opacity: 0.9, depthWrite: false });
material.positionNode = overlayInstance('mat4').mul(vec4(positionLocal, 1)).xyz;
let ghost: OverlayBatch | undefined;

/**
 * Onion skin: each part that has moved since `tick` is drawn as a box outline where it stood then; undefined hides it.
 * Unmoved parts are skipped, so no outline sits on the part's own edges.
 * shortcut: a part shows as its model's bounding box, not its shape; draw the batch geometry if the exact silhouette is needed.
 */
export function showAnimationGhost(root: Group, tick: number | undefined): void {
    const boxes: Matrix4[] = [];
    if (tick !== undefined && animationSession(root).enabled) {
        root.updateWorldMatrix(true, true);
        const current = new Matrix4(), center = new Vector3(), size = new Vector3();
        for (const [id, node] of animationPoseAt(root, tick)) {
            const ref = node.type === 'object' ? objectRef(root, id) : undefined, box = ref && getInstanceLocalBox(ref.mesh, ref.instanceId);
            if (!box || getInstanceValue(ref.mesh, ref.instanceId, entityVisibleAttributeName) === 0) continue;
            const world = root.matrixWorld.clone().multiply(new Matrix4().fromArray(node.matrix)).multiply(renderModelTransform(root, id, ref.mesh, ref.instanceId));
            getInstanceWorldMatrix(ref.mesh, ref.instanceId, current);
            if (world.elements.every((value, index) => Math.abs(value - current.elements[index]) < 1e-5)) continue;
            boxes.push(world.multiply(new Matrix4().makeTranslation(box.getCenter(center)).scale(box.getSize(size))));
        }
    }
    if (!ghost) {
        if (!boxes.length || !root.parent) return;
        ghost = new OverlayBatch('lines', new EdgesGeometry(new BoxGeometry()), material, new StorageBufferAttribute(new Float32Array(16 * 16), 16));
        ghost.matrixAutoUpdate = false;
        root.parent.add(ghost);
    }
    if (ghost.count === 0 && !boxes.length) return;
    if (ghost.instances!.count < boxes.length) {
        ghost.instances!.dispose();
        ghost.instances = new StorageBufferAttribute(new Float32Array(boxes.length * 2 * 16), 16);
    }
    boxes.forEach((box, index) => box.toArray(ghost!.instances!.array, index * 16));
    ghost.instances!.needsUpdate = true;
    ghost.count = boxes.length;
}
