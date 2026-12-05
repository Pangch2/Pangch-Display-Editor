import { Box3, Matrix4, Plane, Quaternion, Ray, Vector3 } from 'three/webgpu';

/** A face of a selection box in that box's frame: the frame axis it faces and which end. */
export interface BoxFace {
    axis: number;
    max: boolean;
}

// The dragged face may approach the fixed opposite face but never reach or cross it.
const minFaceDistanceRatio = 1e-3;

function getFaceCenterLocal(face: BoxFace, box: Box3, out: Vector3): Vector3 {
    return box.getCenter(out).setComponent(face.axis, (face.max ? box.max : box.min).getComponent(face.axis));
}

export function pickBoxFace(ray: Ray, box: Box3, frame: Matrix4): BoxFace | null {
    if (box.isEmpty() || Math.abs(frame.determinant()) < 1e-12) return null;
    const hit = ray.clone().applyMatrix4(frame.clone().invert()).intersectBox(box, new Vector3());
    if (!hit) return null;
    let face: BoxFace | null = null;
    let closest = Infinity;
    for (let axis = 0; axis < 3; axis++) {
        // A flat axis has no opposite face to hold still.
        if (box.max.getComponent(axis) - box.min.getComponent(axis) <= 1e-9) continue;
        for (const max of [false, true]) {
            const distance = Math.abs(hit.getComponent(axis) - (max ? box.max : box.min).getComponent(axis));
            if (distance < closest) {
                closest = distance;
                face = { axis, max };
            }
        }
    }
    return face;
}

/** The face's world center and its local gizmo rotation: the face's axis is its normal, the next axis runs along a face edge. */
export function getFacePose(face: BoxFace, box: Box3, frame: Matrix4, position: Vector3, quaternion: Quaternion): void {
    position.copy(getFaceCenterLocal(face, box, new Vector3())).applyMatrix4(frame);
    const normal = new Plane(new Vector3().setComponent(face.axis, 1), 0).applyMatrix4(frame).normal;
    const edge = new Vector3().setFromMatrixColumn(frame, (face.axis + 1) % 3);
    edge.addScaledVector(normal, -edge.dot(normal)).normalize();
    const columns: Vector3[] = [];
    columns[face.axis] = normal;
    columns[(face.axis + 1) % 3] = edge;
    columns[(face.axis + 2) % 3] = new Vector3().crossVectors(normal, edge);
    quaternion.setFromRotationMatrix(new Matrix4().makeBasis(columns[0], columns[1], columns[2]));
}

/** Flattens the selection overlay's unit box onto the face. */
export function getFaceMatrix(face: BoxFace, box: Box3, frame: Matrix4, out: Matrix4): Matrix4 {
    const size = box.getSize(new Vector3()).setComponent(face.axis, 0);
    return out.makeTranslation(getFaceCenterLocal(face, box, new Vector3())).scale(size).premultiply(frame);
}

/**
 * The affine world delta that moves the face by `displacement` while the opposite face stays put:
 * each point moves by its fraction of the way from the fixed face to the dragged one.
 * Clamps `displacement` in place so the face cannot reach the fixed face.
 */
export function getFaceDragDelta(face: BoxFace, box: Box3, frame: Matrix4, displacement: Vector3, out = new Matrix4()): Matrix4 {
    out.identity();
    const fixedValue = (face.max ? box.min : box.max).getComponent(face.axis);
    const fixed = new Plane(new Vector3().setComponent(face.axis, 1), -fixedValue).applyMatrix4(frame);
    const height = fixed.distanceToPoint(getFaceCenterLocal(face, box, new Vector3()).applyMatrix4(frame));
    if (Math.abs(height) < 1e-9) return out;
    const along = displacement.dot(fixed.normal) / height;
    if (1 + along < minFaceDistanceRatio) displacement.addScaledVector(fixed.normal, (minFaceDistanceRatio - 1 - along) * height);
    const perHeight = displacement.clone().divideScalar(height);
    const e = out.elements;
    for (let column = 0; column < 3; column++) {
        for (let row = 0; row < 3; row++) e[column * 4 + row] += perHeight.getComponent(row) * fixed.normal.getComponent(column);
    }
    return out.setPosition(perHeight.multiplyScalar(fixed.constant));
}

if (import.meta.env.DEV) {
    const box = new Box3(new Vector3(0, 0, 0), new Vector3(1, 1, 1));
    const frame = new Matrix4().makeRotationZ(0.3).scale(new Vector3(2, 1, 1)).setPosition(5, 0, 0);
    const top = { axis: 1, max: true };
    const topPoint = new Vector3(0, 1, 0).applyMatrix4(frame);
    const bottomPoint = new Vector3(1, 0, 1).applyMatrix4(frame);
    const shear = getFaceDragDelta(top, box, frame, new Vector3(0.5, 0, 0.25));
    console.assert(topPoint.clone().applyMatrix4(shear).sub(topPoint).distanceTo(new Vector3(0.5, 0, 0.25)) < 1e-9,
        'Face drag must move the dragged face by the gizmo displacement.');
    console.assert(bottomPoint.clone().applyMatrix4(shear).distanceTo(bottomPoint) < 1e-9, 'Face drag must keep the opposite face fixed.');
    const collapse = getFaceDragDelta(top, box, frame, new Vector3(0, -50, 0));
    console.assert(Math.abs(collapse.determinant() - minFaceDistanceRatio) < 1e-9, 'Face drag must stop before the faces meet.');
    const outline = getFaceMatrix(top, box, frame, new Matrix4());
    console.assert(new Vector3(0.5, -0.5, 0.5).applyMatrix4(outline).distanceTo(new Vector3(1, 1, 1).applyMatrix4(frame)) < 1e-9,
        'The face outline must put the overlay box corners on the face.');
    const picked = pickBoxFace(new Ray(new Vector3(0.5, 9, 0.5).applyMatrix4(frame), new Vector3(0, -1, 0).transformDirection(frame)), box, frame);
    console.assert(picked?.axis === 1 && picked.max, 'Face picking must return the face the ray enters.');
}
