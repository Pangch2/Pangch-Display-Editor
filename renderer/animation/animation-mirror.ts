import { Matrix4, Vector3 } from 'three/webgpu';
import { channelValue, keyTransform, sampleTrack, type AnimationChannel, type AnimationKey, type AnimationVector } from './animation-data';
import type { AnimationPose } from './animation-state';

const sides: Record<string, string> = { left: 'right', Left: 'Right', LEFT: 'RIGHT', 왼쪽: '오른쪽', 왼: '오른', 좌측: '우측' };
for (const [a, b] of Object.entries(sides)) sides[b] = a;
const words = new RegExp(Object.keys(sides).sort((a, b) => b.length - a.length).join('|'), 'g');
// L or R as a token of its own: arm.L, arm_L, L_arm, "arm L".
const letters = /(^|[\s._-])([LlRr])(?=$|[\s._-])/g;
const letterSides: Record<string, string> = { L: 'R', R: 'L', l: 'r', r: 'l' };

/** The name with left and right swapped, or undefined when it names no side. */
export function mirrorName(name: string): string | undefined {
    const swapped = name.replace(words, word => sides[word]);
    if (swapped !== name) return swapped;
    const letter = name.replace(letters, (_, before: string, side: string) => before + letterSides[side]);
    return letter === name ? undefined : letter;
}

export type MirrorAxis = 'x' | 'y' | 'z';

// Euler angles: the equivalent branch and turn count nearest `reference`, as key recording keeps them continuous.
function nearestAngles(angles: number[], reference: number[]): number[] {
    const candidates = [angles, [angles[0] + 180, 180 - angles[1], angles[2] + 180]]
        .map(entry => entry.map((angle, axis) => angle + Math.round((reference[axis] - angle) / 360) * 360));
    const distance = (entry: number[]) => entry.reduce((sum, angle, axis) => sum + (angle - reference[axis]) ** 2, 0);
    return distance(candidates[1]) < distance(candidates[0]) ? candidates[1] : candidates[0];
}

/**
 * Left/right sides of the parts to flip together: `named` gives a part's known side (twin or name, itself when none); parts still
 * on themselves pair with the part of the same kind nearest their mirror image across x = 0, when the two are nearer to each other's
 * image than either is to its own (a centered part stays on itself).
 */
export function pairMirrorParts(parts: Array<{ id: string; kind: string; position: Vector3 }>, named: (id: string) => string): Map<string, string> {
    const pairs = new Map(parts.map(part => [part.id, named(part.id)]));
    const open = parts.filter(part => pairs.get(part.id) === part.id);
    for (const part of open) {
        if (pairs.get(part.id) !== part.id) continue;
        const image = part.position.clone().setX(-part.position.x);
        let best = part, distance = 2 * Math.abs(part.position.x);
        for (const other of open) {
            const gap = other.position.distanceTo(image);
            if (other !== part && other.kind === part.kind && pairs.get(other.id) === other.id && gap < distance && gap < 2 * Math.abs(other.position.x)) {
                best = other; distance = gap;
            }
        }
        pairs.set(part.id, best.id); pairs.set(best.id, part.id);
    }
    return pairs;
}

/**
 * `key` of part `from` mirrored across the model plane normal to `axis` (x: left/right) onto part `to`, like Blender's paste flipped: the change from `from`'s rest
 * pose, taken in model space, is mirrored and applied to `to`'s rest pose. local: rest poses relative to parents; base: in model space.
 * Key K of A becomes P_B⁻¹ · S · P_A · K · W_A⁻¹ · S · W_B (P: parent rest, W: part rest, S: the mirror).
 */
export function mirrorAnimationKey(key: AnimationKey, local: AnimationPose, base: AnimationPose, from: string, to: string, rate?: number,
    axis: MirrorAxis = 'x'): AnimationKey {
    // What the mirror does to each channel's axes: positions flip the mirrored axis; turns keep it and flip the other two.
    const flipped = [0, 1, 2].map(index => 'xyz'[index] === axis);
    const mirror = new Matrix4().makeScale(flipped[0] ? -1 : 1, flipped[1] ? -1 : 1, flipped[2] ? -1 : 1);
    const signs: Record<AnimationChannel, number[]> = { translation: flipped.map(on => on ? -1 : 1), rotation: flipped.map(on => on ? 1 : -1), scale: [1, 1, 1] };
    const node = (pose: AnimationPose, id: string) => {
        const found = pose.get(id);
        if (!found) throw new Error('반전할 파츠를 찾을 수 없습니다.');
        return found;
    };
    const matrix = (id: string, pose = base) => new Matrix4().fromArray(node(pose, id).matrix);
    const parent = (id: string) => node(base, id).parent && base.has(node(base, id).parent!) ? matrix(node(base, id).parent!) : new Matrix4();
    const worldA = matrix(from), worldB = matrix(to), parentB = parent(to);
    if (!worldA.determinant() || !parentB.determinant()) throw new Error('크기가 0인 파츠의 키는 반전할 수 없습니다.');
    const before = parentB.invert().multiply(mirror).multiply(parent(from)), after = worldA.clone().invert().multiply(mirror).multiply(worldB);
    const restA = keyTransform(matrix(from, local)), restB = keyTransform(matrix(to, local));
    const flip = (values?: AnimationKey['values']) =>
        keyTransform(before.clone().multiply(sampleTrack([{ ...key, values, pre: undefined }], key.tick, rate, restA)).multiply(after));
    const result: AnimationKey = { ...structuredClone(key), transform: flip(key.values) };
    for (const field of ['values', 'pre'] as const) {
        const vectors = key[field];
        if (!vectors) continue;
        const mirrored = field === 'values' ? result.transform : flip({ ...key.values, ...key.pre });
        for (const [channel, vector] of Object.entries(vectors) as [AnimationChannel, AnimationVector][]) {
            // Plain sign flips map channel values exactly when both rest poses mirror each other and no parent turns;
            // numbers take the exact mirrored pose instead, expressions keep this form.
            const offsets = [0, 1, 2].map(axis => channelValue(restB, channel, axis) - signs[channel][axis] * channelValue(restA, channel, axis));
            const exact = [0, 1, 2].map(axis => channelValue(mirrored, channel, axis));
            const approximate = vector.map((value, axis) => typeof value === 'number' ? offsets[axis] + signs[channel][axis] * value : exact[axis]);
            const numbers = channel === 'rotation' ? nearestAngles(exact, approximate) : exact;
            result[field]![channel] = vector.map((value, axis) => {
                if (typeof value === 'number') return numbers[axis];
                const sign = signs[channel][axis], offset = offsets[axis];
                const source = `(${offset})+(${sign})*(${value.replace(/\bvalue\b/g, `((${sign})*(value-(${offset})))`)})`;
                if (source.length > 1024) throw new Error('수식이 너무 길어 반전할 수 없습니다.');
                return source;
            }) as AnimationVector;
        }
    }
    for (const [channel, handles] of Object.entries(result.handles ?? {}) as [AnimationChannel, NonNullable<AnimationKey['handles']>[AnimationChannel]][]) {
        for (const side of [handles!.left, handles!.right]) side?.forEach((handle, axis) => { handle[1] *= signs[channel][axis]; });
    }
    // A pivot sits in its part's own frame: p' = W_B⁻¹ · S · W_A · p.
    if (key.pivot) result.pivot = new Vector3().fromArray(key.pivot).applyMatrix4(matrix(from)).applyMatrix4(mirror).applyMatrix4(worldB.clone().invert()).toArray();
    return result;
}
