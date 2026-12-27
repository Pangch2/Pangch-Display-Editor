import { Box3, Matrix4, Quaternion, Vector3, type Group } from 'three/webgpu';
import { armContact, boxCorners, fitJointLayer, jointPrismEnd, type RigJointDisplay } from './rig-joint-fill';
import type { AnimationPose } from '../animation/animation-state';
import { isNullIkOn, rigGroupBones, rigJointBone, rigJointPartner, rigPoseParent, rigRestWorlds, type RigArmature, type RigData, type RigNull } from './rig-data';

/** Bones and nulls as animation pose nodes: their shown pose while the preview poses them, else their rest pose. */
export function rigPoseNodes(root: Group): Array<[string, { type: 'bone' | 'null'; parent: string | null; matrix: number[] }]> {
    const rig = root.userData.rig as RigData | undefined, posed = root.userData.rigPose as Map<string, number[]> | undefined;
    return rig?.armatures.flatMap(armature => {
        const rest = rigRestWorlds(armature);
        return [...armature.bones.map(node => [node, 'bone'] as const), ...armature.nulls.map(node => [node, 'null'] as const)]
            .map(([node, type]): [string, { type: 'bone' | 'null'; parent: string | null; matrix: number[] }] =>
                [node.id, { type, parent: rigPoseParent(armature, node), matrix: posed?.get(node.id) ?? rest.get(node.id)!.toArray() }]);
    }) ?? [];
}

/** An armature's bones and nulls at rest as pose nodes. */
export function rigRestPose(armature: RigArmature, rest = rigRestWorlds(armature)): AnimationPose {
    return new Map([...armature.bones.map(node => [node, 'bone'] as const), ...armature.nulls.map(node => [node, 'null'] as const)]
        .map(([node, type]) => [node.id, { type, parent: rigPoseParent(armature, node), matrix: rest.get(node.id)!.toArray() }]));
}

export const hasNullIk = (armature: RigArmature): boolean => armature.nulls.some(point => isNullIkOn(point));

/** Bones and nulls in root space with null IK solved on the rest pose (the edit-mode IK preview); the rest pose where nothing has IK. */
export function rigIkWorlds(armature: RigArmature): Map<string, Matrix4> {
    const rest = rigRestWorlds(armature);
    if (!hasNullIk(armature)) return rest;
    const pose = rigRestPose(armature, rest);
    applyRigPose(pose, { armatures: [{ ...armature, weights: {} }] });
    return new Map([...pose].map(([id, node]) => [id, new Matrix4().fromArray(node.matrix)]));
}

/** True when bound displays follow bones, so the preview must write every display rather than whole batches. */
export function hasRigSkin(root: Group): boolean {
    return !!(root.userData.rig as RigData | undefined)?.armatures.some(armature => Object.keys(armature.weights).length);
}

const position = (pose: AnimationPose, id: string | undefined, out = new Vector3()) => {
    const node = id ? pose.get(id) : undefined;
    return node && out.set(node.matrix[12], node.matrix[13], node.matrix[14]);
};

/** FABRIK as in Blockbench (fabrik.ts): lengths hold, the first joint stays, an optional pole picks the bend plane. */
export function fabrik(points: Vector3[], goal: Vector3, pole?: Vector3, passes = 100, reach = 1e-4): void {
    const lengths = points.slice(1).map((point, index) => point.distanceTo(points[index])), start = points[0].clone();
    const total = lengths.reduce((sum, length) => sum + length, 0), last = points.length - 1;
    const step = (from: Vector3, toward: Vector3, length: number) => {
        const direction = toward.clone().sub(from);
        return direction.lengthSq() > 1e-18 ? from.clone().addScaledVector(direction.normalize(), length) : toward;
    };
    if (start.distanceTo(goal) >= total) {
        for (let index = 0; index < last; index++) points[index + 1].copy(step(points[index], goal, lengths[index]));
        return;
    }
    const bend = () => {
        for (let index = 1; index < last; index++) {
            const axis = points[index + 1].clone().sub(points[index - 1]);
            if (axis.lengthSq() < 1e-18) continue;
            axis.normalize();
            const center = points[index - 1].clone().addScaledVector(axis, points[index].clone().sub(points[index - 1]).dot(axis));
            const joint = points[index].clone().sub(center), radius = joint.length();
            const toward = pole ? pole.clone().sub(center) : joint.clone();
            toward.addScaledVector(axis, -toward.dot(axis));
            // A straight chain has no bend direction; nudge it off the line so it can fold.
            if (toward.lengthSq() < 1e-18) toward.copy(Math.abs(axis.x) < .9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1)).addScaledVector(axis, -(Math.abs(axis.x) < .9 ? axis.x : axis.z));
            points[index].copy(center).addScaledVector(toward.normalize(), Math.max(radius, 1e-3));
        }
    };
    if (pole) bend();
    else if (points.slice(1, last).every((point, index) => {
        const a = points[index], b = points[index + 2];
        return point.clone().sub(a).cross(b.clone().sub(a)).lengthSq() < 1e-18;
    })) bend();
    for (let pass = 0; pass < passes && points[last].distanceTo(goal) > reach; pass++) {
        points[last].copy(goal);
        for (let index = last - 1; index >= 0; index--) points[index].copy(step(points[index + 1], points[index], lengths[index]));
        points[0].copy(start);
        for (let index = 0; index < last; index++) points[index + 1].copy(step(points[index], points[index + 1], lengths[index]));
        if (pole) bend();
    }
}

/** An IK null's chain, source first, when its target bone sits under its source bone. */
export function nullIkChain(pose: AnimationPose, point: RigNull): string[] | undefined {
    const chain: string[] = [];
    for (let id: string | null | undefined = point.ikTarget; id; id = pose.get(id)?.parent) {
        chain.unshift(id);
        if (id === point.ikSource) break;
    }
    return chain[0] === point.ikSource && chain.length >= 2 ? chain : undefined;
}

/**
 * Where an IK null and its pole go so that solving the chain keeps its pose in `pose` (solved without that IK): the null on the end bone's
 * joint, the pole half the chain's length out from the middle joint on the side it bends to (as addRigIk places it); a straight chain keeps its pole.
 */
export function rigIkSyncPositions(pose: AnimationPose, point: RigNull): Map<string, Vector3> {
    const chain = nullIkChain(pose, point), places = new Map<string, Vector3>();
    if (!chain) return places;
    const points = chain.map(id => position(pose, id)!), start = points[0], end = points[points.length - 1];
    places.set(point.id, end);
    // shortcut: one pole bends every middle joint alike, so a chain of three or more bones keeps only its middle joint exactly; key the bones if that matters.
    const middle = points[Math.floor(points.length / 2)], side = middle.clone().sub(start).projectOnPlane(end.clone().sub(start));
    if (point.ikPole && points.length > 2 && side.lengthSq() > 1e-12) {
        const length = points.slice(1).reduce((sum, at, index) => sum + at.distanceTo(points[index]), 0);
        places.set(point.ikPole, middle.clone().addScaledVector(side.normalize(), length / 2));
    }
    return places;
}

/** How far a null is turned by itself (its own rotation or keys), without what its parent's turn adds. */
function nullTurn(pose: AnimationPose, rest: Map<string, Matrix4>, point: RigNull): Quaternion {
    const turnOf = (value: Matrix4) => { const turn = new Quaternion(); value.decompose(new Vector3(), turn, new Vector3()); return turn; };
    // Unturned it faces as its parent bone does.
    const { matrix, parent } = pose.get(point.id)!, still = turnOf(point.parent && rest.get(point.parent) || new Matrix4()), above = parent && pose.get(parent), base = parent && rest.get(parent);
    if (above && base) still.premultiply(turnOf(base).invert()).premultiply(turnOf(new Matrix4().fromArray(above.matrix)));
    return turnOf(new Matrix4().fromArray(matrix)).multiply(still.invert());
}

function solveNullIk(pose: AnimationPose, children: Map<string, string[]>, point: RigNull, rest: Map<string, Matrix4>): void {
    const chain = nullIkChain(pose, point), goal = position(pose, point.id);
    if (!chain || !goal) return;
    const weight = pose.get(point.id)?.ikWeight ?? 1, still = new Quaternion();
    const before = chain.map(id => position(pose, id)!), solved = before.map(entry => entry.clone());
    fabrik(solved, goal, position(pose, point.ikPole));
    // turns[i]: the world turn applied to chain[i] and everything under it.
    const turns: Matrix4[] = [];
    const turn = new Quaternion(), step = new Matrix4(), rotation = new Matrix4(), back = new Matrix4();
    for (let index = 0; index < chain.length; index++) {
        const above = turns[index - 1] ?? new Matrix4(), joint = before[index].clone().applyMatrix4(above);
        // The end bone rides the chain and takes the null's own turn on top, so a null that is not turned leaves it as keyed.
        if (index === chain.length - 1) turn.copy(nullTurn(pose, rest, point));
        else turn.setFromUnitVectors(before[index + 1].clone().applyMatrix4(above).sub(joint).normalize(), solved[index + 1].clone().sub(solved[index]).normalize());
        if (weight < 1) turn.slerp(still, 1 - weight);
        step.makeTranslation(joint.x, joint.y, joint.z).multiply(rotation.makeRotationFromQuaternion(turn)).multiply(back.makeTranslation(-joint.x, -joint.y, -joint.z));
        turns.push(step.clone().multiply(above));
    }
    const move = (id: string, index: number): void => {
        const node = pose.get(id)!, at = chain.indexOf(id), value = turns[at < 0 ? index : at];
        pose.set(id, { ...node, matrix: new Matrix4().fromArray(node.matrix).premultiply(value).toArray() });
        for (const child of children.get(id) ?? []) move(child, at < 0 ? index : at);
    };
    move(chain[0], 0);
}

export type { RigJointDisplay } from './rig-joint-fill';

/** The root-space joint fill, using the same straight reference for both a bent rest pose and an animated bend. */
export function rigJointMatrix(armature: RigArmature, id: string, display: (id: string) => RigJointDisplay | undefined,
    current: (id: string) => Matrix4 | undefined, rest: Map<string, Matrix4>): Matrix4 | undefined {
    const weights = armature.weights[id], child = weights && rigJointBone(armature, weights), own = child?.joint && display(id);
    const partner = child ? rigJointPartner(armature, child, weights)! : '', childRest = child && rest.get(child.id);
    // A sibling across the joint points away from the child (a pelvis below a torso): turned over about its x it points at it as a parent does.
    const flip = !!child && partner !== child.parent;
    const turnedOver = (matrix: Matrix4 | undefined) => flip && matrix ? matrix.clone().multiply(new Matrix4().makeRotationX(Math.PI)) : matrix;
    const parentRest = turnedOver(child && rest.get(partner)), parentNow = turnedOver(child ? current(partner) : undefined), childNow = child && current(child.id);
    if (!child?.joint || !own || own.box.isEmpty() || !parentRest || !childRest || !parentNow || !childNow || parentRest.determinant() === 0) return undefined;
    // Joint pieces weighted differently share the bend evenly in weight order; pieces weighted alike are one layer.
    const share = (entry: Record<string, number>) => Math.round(entry[child.id] / Object.values(entry).reduce((sum, value) => sum + value, 0) * 1e6);
    const pieces = Object.entries(armature.weights).flatMap(([other, entry]) => {
        const shape = rigJointBone(armature, entry) === child && display(other);
        return shape && !shape.box.isEmpty() ? [{ shape, share: share(entry) }] : [];
    });
    const shares = [...new Set(pieces.map(piece => piece.share))].sort((a, b) => a - b);
    const rank = Math.max(0, shares.indexOf(share(weights))), first = rank / shares.length, last = (rank + 1) / shares.length;
    const layer = pieces.filter(piece => piece.share === shares[rank]).map(piece => piece.shape);
    // Both turns are measured from the parent's rest frame, where the straight child points.
    const back = parentRest.clone().invert(), qa = new Quaternion(), qb = new Quaternion(), position = new Vector3(), scale = new Vector3();
    parentNow.clone().multiply(back).decompose(position, qa, scale);
    childNow.clone().multiply(back).decompose(position, qb, scale);
    const pivot = new Vector3().setFromMatrixPosition(childRest), at = new Vector3().setFromMatrixPosition(childNow);
    const axis = new Vector3().setFromMatrixColumn(parentRest, 1).normalize();
    const along = axis.clone().applyQuaternion(qa), bent = axis.clone().applyQuaternion(qb), angle = along.angleTo(bent);
    const hinge = new Vector3().crossVectors(along, bent);
    const move = new Matrix4().makeTranslation(at.x, at.y, at.z), fromPivot = new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z);
    // The child's rest turn from the parent is a swing (a child modeled bent) and a twist about the bone; that twist is only how the bone's
    // frame was set up (the arms meet as modeled), so twist is measured from it.
    const restTurn = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(childRest).multiply(new Matrix4().extractRotation(parentRest).transpose()));
    const restTwist = new Quaternion(0, 0, 0, restTurn.w);
    restTwist.set(...axis.clone().multiplyScalar(axis.dot(new Vector3(restTurn.x, restTurn.y, restTurn.z))).toArray(), restTurn.w).normalize();
    // qb = bend·qa·twist·restTwist, the twist about the bone (none when unbent).
    const bend = new Quaternion().setFromUnitVectors(along, bent), twist = bend.clone().multiply(qa).invert().multiply(qb).multiply(restTwist.clone().invert());
    const columns = [0, 1, 2].map(index => new Vector3().setFromMatrixColumn(layer[0].matrix, index));
    const thinIndex = [0, 1, 2].reduce((best, index) => Math.abs(columns[index].clone().normalize().dot(axis)) > Math.abs(columns[best].clone().normalize().dot(axis)) ? index : best);
    // The pieces do not twist among themselves (a twisted stack of plates shows a step at every plate): they all keep to one arm and
    // the other swivels on them, so the joint shows one clean seam. They keep to the parent unless the child's faces line up with the
    // bend clearly better (a box bent across a corner leaves a ragged ridge), moving over smoothly as the bend grows.
    const sideways = [0, 1, 2].filter(index => index !== thinIndex).map(index => columns[index].clone().addScaledVector(axis, -columns[index].dot(axis)).normalize());
    const hingeRest = hinge.clone().normalize().applyQuaternion(qa.clone().invert());
    const skew = (turn: Quaternion) => {
        const off = Math.abs(Math.atan2(hingeRest.dot(sideways[1].clone().applyQuaternion(turn)), hingeRest.dot(sideways[0].clone().applyQuaternion(turn)))) % (Math.PI / 2);
        return Math.min(off, Math.PI / 2 - off);
    };
    const smooth = (value: number, from: number, to: number) => { const t = Math.min(1, Math.max(0, (value - from) / (to - from))); return t * t * (3 - 2 * t); };
    const degree = Math.PI / 180;
    const follow = hinge.lengthSq() < 1e-12 ? 0 : smooth(skew(new Quaternion()) - skew(twist), 5 * degree, 45 * degree) * smooth(angle, 0, 20 * degree);
    const swivel = new Quaternion().slerp(twist, follow), base = qa.clone().multiply(swivel);
    const thin = columns[thinIndex].clone().normalize();
    const pieceAxis = thin.clone().multiplyScalar(Math.sign(thin.dot(axis)) || 1);
    const layerCorners = (place: Matrix4) => layer.flatMap(shape => boxCorners(shape, place));
    // The child's displays are modeled on its rest pose; turned back to the straight pose (keeping its rest twist) they line up with the piece.
    const straighten = new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(new Matrix4().makeRotationFromQuaternion(restTwist))
        .multiply(new Matrix4().extractRotation(parentRest)).multiply(new Matrix4().extractRotation(childRest).transpose()).multiply(fromPivot);
    const arms = new Map<string, RigJointDisplay[]>([[partner, []], [child.id, []]]);
    for (const [other, entry] of Object.entries(armature.weights)) {
        const bound = Object.keys(entry).filter(key => entry[key] > 0), shapes = bound.length === 1 && arms.get(bound[0]);
        const shape = shapes && display(other);
        if (shape && !shape.box.isEmpty()) shapes.push(shape);
    }
    // Between two arms, any number of pieces fill one prism from the parent's end face to the child's start face as bent (see
    // jointPrismEnd), the layers taking their share of it in weight order with their sides flush. A twist is not shared either: the
    // child's face is lined up with the parent's about the bone, so the pieces keep to the parent and the child, however it is turned
    // (modeled or posed), swivels on the last one.
    {
        const [u, v] = columns.filter((_, i) => i !== thinIndex).map(column => column.clone().normalize());
        if (u.clone().cross(pieceAxis).dot(v) < 0) v.negate();
        const sectionFrame = new Matrix4().makeBasis(u, pieceAxis, v);
        const toSection = sectionFrame.clone().invert().multiply(fromPivot);
        const section = new Box3().setFromPoints(layerCorners(toSection)), size = section.getSize(new Vector3());
        const upper = armContact(arms.get(partner)!, toSection, section, true);
        const lower = armContact(arms.get(child.id)!, toSection.clone().multiply(straighten), section, false);
        if (upper && lower && Math.min(size.x, size.y, size.z) > 1e-9) {
            const edgeAngle = (quad: Vector3[]) => Math.atan2(quad[1].z - quad[0].z, quad[1].x - quad[0].x);
            const middle = lower.reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(0.25), untwist = edgeAngle(lower) - edgeAngle(upper);
            const lined = lower.map(p => p.clone().sub(middle).applyAxisAngle(new Vector3(0, 1, 0), untwist).add(middle));
            const posedFace = (quad: Vector3[], turn: Quaternion) => quad.map(p => p.clone().applyMatrix4(sectionFrame).applyQuaternion(turn));
            const parentFace = posedFace(upper, qa), childFace = posedFace(lined, bend.clone().multiply(qa));
            const prismEnd = jointPrismEnd(parentFace, childFace, along);
            const crossSection = (t: number) => parentFace.map((p, i) => p.clone().lerp(prismEnd[i], t));
            // Unbent there is no bend axis: the narrowing goes across the piece's side instead.
            const bendAxis = along.clone().cross(bent);
            if (bendAxis.lengthSq() < 1e-12) bendAxis.copy(u).applyQuaternion(qa);
            // Each display of a layer fits its own part of the opening (the layer splits across as well as along the bone); one where
            // nothing opens keeps the whole layer's fit.
            const fit = (tile?: Box3) => fitJointLayer(section, first, last, crossSection, bendAxis.normalize(), rank % 2 ? 5e-4 : 2.5e-4, tile);
            const fitted = fit(new Box3().setFromPoints(boxCorners(own, toSection))) ?? fit();
            if (fitted) return move.multiply(fitted).multiply(toSection);
        }
    }
    // Without arms to fill between (or where nothing opens), unbent or a pure twist: the pieces keep to the parent.
    if (hinge.lengthSq() < 1e-12) return move.multiply(new Matrix4().makeRotationFromQuaternion(base)).multiply(fromPivot);
    hinge.normalize().applyQuaternion(base.clone().invert());
    // The piece's frame (its axis nearest the bone, the bend's outer side, the hinge), so a piece a little off the bone still fills the gap.
    const side = hinge.clone().addScaledVector(pieceAxis, -hinge.dot(pieceAxis)).normalize(), outer = new Vector3().crossVectors(pieceAxis, side);
    const frame = new Matrix4().makeBasis(outer, pieceAxis, side), toFrame = frame.clone().transpose().multiply(fromPivot);
    const plateCorners = layerCorners(toFrame), extent = new Box3().setFromPoints(plateCorners);
    const thick = Math.max(extent.max.y - extent.min.y, 1e-9), width = extent.max.x - extent.min.x;
    // Where a bone's own displays end at the joint on the outer side, each arm seen in its own turn (the parent's rest, the child's
    // twist) next to the piece turned the same way, so a twist does not shift the fill: the outermost corners near the piece's face
    // (within half its width of it, of boxes overlapping its depth), how much farther out than the piece they reach, and where they end.
    const toSwing = new Matrix4().makeRotationFromQuaternion(swivel).multiply(frame).transpose();
    const armEnd = (bone: string, turned: Matrix4, place: Matrix4, near: (y: number) => boolean, end: (ys: number[]) => number, sign: number) => {
        const plate = layerCorners(toSwing.clone().multiply(turned).multiply(fromPivot)), zs = plate.map(point => point.z);
        const corners: Vector3[] = [];
        for (const shape of arms.get(bone)!) {
            const points = boxCorners(shape, toSwing.clone().multiply(turned).multiply(fromPivot).multiply(place));
            if (Math.max(...points.map(point => point.z)) > Math.min(...zs) && Math.min(...points.map(point => point.z)) < Math.max(...zs)) corners.push(...points.filter(point => near(point.y)));
        }
        // sign 1: the outer side (largest x), -1: the inner side.
        const extreme = Math.max(...corners.map(corner => sign * corner.x)), edge = corners.filter(corner => sign * corner.x >= extreme - width * 0.05);
        return edge.length ? [(sign > 0 ? extent.max.x : extent.min.x) + sign * (extreme - Math.max(...plate.map(point => sign * point.x))), end(edge.map(corner => corner.y))]
            : undefined;
    };
    // The fill starts where the first of the parent's edge corners ends and stops where the last of the child's begins, so no gap
    // opens beside an arm whose end is tilted; without arms it spans the faces of the whole stack of pieces, so each layer's share of
    // it starts where the layer is modeled (its own faces would shrink it to its share the moment the bend starts).
    const stack = new Box3().setFromPoints(pieces.flatMap(piece => boxCorners(piece.shape, toFrame)));
    const parentArm = (sign: number) => armEnd(partner, new Matrix4(), new Matrix4(), y => y >= extent.min.y - width / 2, ys => Math.min(...ys), sign)
        ?? [sign > 0 ? extent.max.x : extent.min.x, stack.min.y];
    const childArm = (sign: number) => armEnd(child.id, new Matrix4().makeRotationFromQuaternion(twist), straighten, y => y <= extent.max.y + width / 2, ys => Math.max(...ys), sign)
        ?? [sign > 0 ? extent.max.x : extent.min.x, stack.max.y];
    // An edge at a fraction of the bend: from the parent's arm end to the child's, turned by that much of the bend.
    const turn = (amount: number) => new Matrix4().makeRotationAxis(hinge, angle * amount);
    // The piece's outermost corner (the middle of its outer face when that faces straight out) is what meets the edges.
    const tips = plateCorners.filter(point => point.x >= extent.max.x - width * 0.01).map(point => point.z);
    const tipZ = (Math.min(...tips) + Math.max(...tips)) / 2;
    const edgeAt = (parentEnd: number[], childEnd: number[]) => (amount: number) => new Vector3(parentEnd[0] + (childEnd[0] - parentEnd[0]) * amount,
        parentEnd[1] + (childEnd[1] - parentEnd[1]) * amount, tipZ).applyMatrix4(frame).applyMatrix4(turn(amount));
    const edge = edgeAt(parentArm(1), childArm(1)), inner = edgeAt(parentArm(-1), childArm(-1));
    const from = edge(first), to = edge(last), turnFrom = turn(first), turnTo = turn(last);
    // Arms overlapping past the joint cross over at a slight bend: the piece lies flat between them, hidden, rather than turning inside
    // out. Each end slides along its own arm's face, never out of it.
    const across = pieceAxis.clone().applyMatrix4(turn((first + last) / 2));
    const slide = Math.min(0, to.clone().sub(from).dot(across)) / (2 * Math.cos(angle * (last - first) / 2));
    from.addScaledVector(pieceAxis.clone().applyMatrix4(turnFrom), slide); to.addScaledVector(pieceAxis.clone().applyMatrix4(turnTo), -slide);
    // Parallel cross-sections let consecutive layers meet over their entire face, even across a twisted bend.
    const halfStep = 0.5 / shares.length, beforeMiddle = turn(0.5 - halfStep), afterMiddle = turn(0.5 + halfStep);
    const mean = (direction: Vector3) => direction.clone().applyMatrix4(beforeMiddle).add(direction.clone().applyMatrix4(afterMiddle)).multiplyScalar(0.5);
    // Trim only material wholly inside the crease. On a diagonal bend the open half of the section can reach both side faces.
    // The run across the bend changes linearly from the inner side to the outer one, so the piece keeps from where it closes (at the
    // inner side as the inner corners meet, toward the bone as the bend grows): the trim grows from nothing instead of jumping.
    const midAxis = pieceAxis.clone().applyMatrix4(turn(0.5));
    const innerRun = inner(1).sub(inner(0)).dot(midAxis), outerRun = edge(1).sub(edge(0)).dot(midAxis), trim = innerRun <= 0;
    const keepFrom = trim && outerRun > 0 ? Math.min(0, extent.min.x + width * innerRun / (innerRun - outerRun)) : 0;
    const inFrame = frame.clone().transpose();
    const faces = [0, 1, 2].filter(index => index !== thinIndex).map(index => {
        const normal = columns[index].clone().applyMatrix4(inFrame).setY(0).normalize();
        return normal.multiplyScalar(Math.sign(normal.x) || 1);
    });
    const squash = new Matrix4();
    if (trim) for (const normal of faces) {
        const offsets = plateCorners.map(point => point.x * normal.x + point.z * normal.z), far = Math.max(...offsets);
        const span = (far - Math.min(...offsets)) * normal.x;
        if (span <= 0 || span <= extent.max.x - keepFrom) continue;
        const cut = 1 - Math.max(0, extent.max.x - keepFrom) / span;
        squash.premultiply(new Matrix4().set(1 - cut * normal.x * normal.x, 0, -cut * normal.x * normal.z, cut * far * normal.x, 0, 1, 0, 0,
            -cut * normal.z * normal.x, 0, 1 - cut * normal.z * normal.z, cut * far * normal.z, 0, 0, 0, 1));
    }
    // A hair narrower across the hinge than modeled, so where the piece overlaps an arm the arm's side face shows, not the piece's.
    const fill = new Matrix4().makeBasis(mean(outer), to.clone().sub(from).divideScalar(thick), mean(side).multiplyScalar(0.99))
        .multiply(squash).multiply(inFrame);
    const miss = from.clone().sub(new Vector3(extent.max.x, extent.min.y, tipZ).applyMatrix4(frame).applyMatrix4(fill));
    fill.premultiply(new Matrix4().makeTranslation(miss.x, miss.y, miss.z));
    return move.multiply(new Matrix4().makeRotationFromQuaternion(base)).multiply(fill).multiply(fromPivot);
}

/**
 * Null IK, then skinning, on an evaluated pose; bones/nulls posed by keys and IK move their bound displays, and groups with the bone all
 * their displays share (as in edit mode), so a group's frame and pivot follow. `box` gives displays' model boxes (for joints).
 */
export function applyRigPose(pose: AnimationPose, rig: RigData | undefined, box?: (id: string) => Box3 | undefined): void {
    if (!rig?.armatures.length) return;
    let members: Map<string, string[]> | undefined;
    const groupMembers = () => {
        if (members) return members;
        members = new Map();
        for (const [id, node] of pose) if (node.type === 'object') {
            for (let group = node.parent, depth = 0; group && depth < 256; group = pose.get(group)?.parent ?? null, depth++) {
                const list = members.get(group);
                if (list) list.push(id); else members.set(group, [id]);
            }
        }
        return members;
    };
    for (const armature of rig.armatures) {
        const solving = armature.nulls.filter(point => isNullIkOn(point, pose.get(point.id)?.ik)), rest = rigRestWorlds(armature);
        if (solving.length) {
            const children = new Map<string, string[]>();
            for (const node of [...armature.bones, ...armature.nulls]) {
                const parent = rigPoseParent(armature, node);
                if (!parent) continue;
                const list = children.get(parent);
                if (list) list.push(node.id); else children.set(parent, [node.id]);
            }
            for (const point of solving) solveNullIk(pose, children, point, rest);
        }
        const entries = Object.entries(armature.weights);
        if (!entries.length) continue;
        const skins = new Map<string, number[] | null>(), bones = new Map(armature.bones.map(bone => [bone.id, bone]));
        // A bone's move from its rest pose; none without a pose or with a flat rest.
        const move = (id: string | null) => {
            const node = id ? pose.get(id) : undefined, base = id ? rest.get(id) : undefined;
            return node && base && base.determinant() !== 0 ? new Matrix4().fromArray(node.matrix).multiply(base.clone().invert()) : new Matrix4();
        };
        // A bone as shown: under a piecesOnly bone it poses without that bone's own move (rigPoseParent), which its displays still take.
        const now = (id: string) => {
            const found = pose.get(id), above = bones.get(bones.get(id)?.parent ?? '');
            if (!found || !above?.piecesOnly) return found && new Matrix4().fromArray(found.matrix);
            const back = move(rigPoseParent(armature, above));
            return move(above.id).multiply(back.determinant() ? back.invert() : back.identity()).multiply(new Matrix4().fromArray(found.matrix));
        };
        // A bone's skin matrix carries its rest pose to its pose as shown.
        const skin = (id: string) => {
            if (!skins.has(id)) {
                const shown = now(id), base = rest.get(id);
                skins.set(id, shown && base && base.determinant() !== 0 ? shown.multiply(base.clone().invert()).elements : null);
            }
            return skins.get(id)!;
        };
        // Displays as modeled, before this skinning moves them: joint pieces and the arms they meet.
        const modeled = new Map(entries.map(([id]) => [id, pose.get(id)])), shapes = new Map<string, RigJointDisplay | undefined>();
        const display = (id: string) => {
            if (!shapes.has(id)) {
                const node = modeled.get(id), found = node?.type === 'object' ? box?.(id) : undefined;
                shapes.set(id, node && found ? { matrix: new Matrix4().fromArray(node.matrix), box: found } : undefined);
            }
            return shapes.get(id);
        };
        const blend = new Array<number>(16);
        for (const [id, weights] of entries) {
            const node = pose.get(id);
            if (node?.type !== 'object') continue;
            const joint = rigJointMatrix(armature, id, display, now, rest);
            if (joint) { pose.set(id, { ...node, matrix: joint.multiply(new Matrix4().fromArray(node.matrix)).toArray() }); continue; }
            blend.fill(0);
            let sum = 0;
            for (const [bone, weight] of Object.entries(weights)) {
                const value = weight > 0 ? skin(bone) : null;
                if (!value) continue;
                for (let index = 0; index < 16; index++) blend[index] += value[index] * weight;
                sum += weight;
            }
            if (!sum || blend.every((value, index) => Math.abs(value / sum - (index % 5 === 0 ? 1 : 0)) < 1e-12)) continue;
            pose.set(id, { ...node, matrix: new Matrix4().fromArray(blend.map(value => value / sum)).multiply(new Matrix4().fromArray(node.matrix)).toArray() });
        }
        for (const [id, bone] of rigGroupBones(armature, groupMembers())) {
            const node = pose.get(id), value = skin(bone);
            if (node?.type !== 'group' || !value || value.every((entry, index) => Math.abs(entry - (index % 5 === 0 ? 1 : 0)) < 1e-12)) continue;
            const move = new Matrix4().fromArray(value);
            pose.set(id, { ...node, matrix: move.clone().multiply(new Matrix4().fromArray(node.matrix)).toArray(),
                ...node.pivot && (node.isCustomPivot || node.animatePivot) && { pivot: new Vector3().fromArray(node.pivot).applyMatrix4(move).toArray() } });
        }
    }
}
