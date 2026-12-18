import type { Vector3 } from 'three/webgpu';
import { curveAmount } from './animation-curve';
import { axisHandles, bezierSegmentValue, type HandlePoint, type KeyHandles } from './animation-handles';
import { keyCurve, type AnimationKey } from './animation-data';

/** [yaw, pitch] in radians, as gameViewAngles gives them: yaw 0 faces +Z, pitch is positive looking down. */
export type ViewAngles = [number, number];

const turn = 2 * Math.PI;
const clampPitch = (pitch: number) => Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch));

/**
 * The view at `tick` between `keys` (sorted, each looking along angleOf(index)), like a camera on a tripod: pan and tilt move on their own,
 * so a pan neither dips the pitch nor rolls on the way as a rotation slerp does. The yaw turns the short way between neighbors.
 * Keys follow their rotation curve; a Bezier key uses its rotation handle type on both angles (stored handles hold Euler values, so those use auto).
 */
export function cameraViewAngles(keys: readonly AnimationKey[], angleOf: (index: number) => ViewAngles, tick: number): ViewAngles {
    const next = keys.findIndex(key => key.tick >= tick);
    if (next < 0) return angleOf(keys.length - 1);
    if (next === 0 || keys[next].tick === tick) return angleOf(next);
    // Only the segment and one neighbor on each side shape it; yaw is unwrapped along that window.
    const first = Math.max(0, next - 2), window: ViewAngles[] = [];
    for (let index = first; index <= Math.min(keys.length - 1, next + 1); index++) {
        const [yaw, pitch] = angleOf(index), previous = window[window.length - 1];
        window.push([previous ? yaw + turn * Math.round((previous[0] - yaw) / turn) : yaw, pitch]);
    }
    const at = (index: number) => window[index - first];
    const previous = keys[next - 1], target = keys[next], curve = keyCurve(target, 'rotation');
    if (curve === 'step') return at(next - 1);
    if (curve === 'bezier') {
        const handles = (key: AnimationKey): KeyHandles | undefined => {
            const type = key.handles?.rotation?.type;
            return type === 'aligned' || type === 'free' ? { type: 'auto' } : key.handles?.rotation;
        };
        const [yaw, pitch] = [0, 1].map(axis => {
            const line = [next - 2, next - 1, next, next + 1].map((index): HandlePoint | undefined =>
                keys[index] && at(index) && { tick: keys[index].tick, in: at(index)[axis], out: at(index)[axis] });
            return bezierSegmentValue(line[1]!, axisHandles(line, 1, handles(previous), 0).right, axisHandles(line, 2, handles(target), 0).left, line[2]!, tick);
        });
        return [yaw, clampPitch(pitch)];
    }
    const amount = curveAmount(curve, (tick - previous.tick) / (target.tick - previous.tick)), from = at(next - 1), to = at(next);
    return [from[0] + (to[0] - from[0]) * amount, clampPitch(from[1] + (to[1] - from[1]) * amount)];
}

/** The view from `from` toward `to`; undefined where they meet. */
export function lookAtAngles(from: Vector3, to: Vector3): ViewAngles | undefined {
    const x = to.x - from.x, y = to.y - from.y, z = to.z - from.z, length = Math.hypot(x, y, z);
    return length < 1e-6 ? undefined : [Math.atan2(-x, z), -Math.asin(Math.max(-1, Math.min(1, y / length)))];
}

/** Handheld drift (blocks) at `seconds`: per axis, three smooth waves at unrelated rates around `frequency` Hz, never past `amount`. */
export function handheldOffset(seconds: number, amount: number, frequency: number): [number, number, number] {
    const phase = turn * frequency * seconds;
    return [0, 1, 2].map(axis => amount * (Math.sin(phase + axis * 2.1) + Math.sin(phase * 2.17 + axis * 4.3 + 1) / 2
        + Math.sin(phase * 3.71 + axis * 1.7 + 2) / 4) / 1.75) as [number, number, number];
}

/**
 * Key ticks that move the camera at one speed: the segments that move share the ticks they took in proportion to their length
 * (`lengths[i]` from key i to i + 1), segments that stand still keep theirs, and the first and last key stay. Each segment keeps a tick at least.
 * shortcut: lengths are straight lines between keys, so a strongly curved segment still runs a little fast; sample the path if that shows.
 */
export function constantSpeedTicks(ticks: readonly number[], lengths: readonly number[]): number[] {
    const moving = lengths.map(length => length > 1e-4);
    const time = lengths.reduce((sum, _, index) => sum + (moving[index] ? ticks[index + 1] - ticks[index] : 0), 0);
    const distance = lengths.reduce((sum, length, index) => sum + (moving[index] ? length : 0), 0);
    if (!distance) return [...ticks];
    const result = [ticks[0]];
    let exact = ticks[0];
    lengths.forEach((length, index) => {
        exact += moving[index] ? time * length / distance : ticks[index + 1] - ticks[index];
        result.push(Math.max(result[index] + 1, Math.round(exact)));
    });
    result[result.length - 1] = ticks[ticks.length - 1];
    for (let index = result.length - 2; index > 0; index--) result[index] = Math.min(result[index], result[index + 1] - 1);
    return result;
}
