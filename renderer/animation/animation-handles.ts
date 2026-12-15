import { segmentAmount } from './animation-curve';

export const handleTypes = ['auto-clamped', 'auto', 'catmull-rom', 'vector', 'aligned', 'free'] as const;
export type HandleType = typeof handleTypes[number];
/**
 * Value-space Bezier handles of one key on one channel, as in Blender's graph editor. Aligned and free handles store their
 * [ticks, value] offsets from the key per axis (left ticks ≤ 0, right ticks ≥ 0); the other types are rebuilt from the neighbors.
 */
export type KeyHandles = { type: HandleType; left?: [number, number][]; right?: [number, number][] };
/** One axis of a key: `in` is the value arriving (a split entry value), `out` the value leaving. */
export type HandlePoint = { tick: number; in: number; out: number };
export type AxisHandles = { left: [number, number]; right: [number, number] };

const stores = (type: HandleType) => type === 'aligned' || type === 'free';

/** Absolute [tick, value] handles of points[index] on one axis; a missing neighbor is undefined. */
export function axisHandles(points: readonly (HandlePoint | undefined)[], index: number, handles: KeyHandles | undefined, axis: number): AxisHandles {
    const p = points[index]!, previous = points[index - 1], next = points[index + 1];
    const type = handles?.type ?? 'auto-clamped', left = handles?.left?.[axis], right = handles?.right?.[axis];
    if (stores(type) && left && right) return { left: [p.tick + left[0], p.in + left[1]], right: [p.tick + right[0], p.out + right[1]] };
    const before = previous ? p.tick - previous.tick : 0, after = next ? next.tick - p.tick : 0;
    if (type === 'vector') return {
        left: [p.tick - before / 3, p.in + (previous ? (previous.out - p.in) / 3 : 0)],
        right: [p.tick + after / 3, p.out + (next ? (next.in - p.out) / 3 : 0)] };
    if (type === 'catmull-rom') {
        // Blockbench's uniform Catmull-Rom: half the neighbors' difference per segment, whatever their spacing.
        // A missing neighbor, or either side of a split key, repeats the key itself (THREE.SplineCurve's clamped ends).
        const whole = p.in === p.out;
        const into = ((next && whole ? next.in : p.in) - (previous?.out ?? p.in)) / 2, out = ((next?.in ?? p.out) - (previous && whole ? previous.out : p.out)) / 2;
        return { left: [p.tick - before / 3, p.in - into / 3], right: [p.tick + after / 3, p.out + out / 3] };
    }
    // Auto: the slope through both neighbors, flat where one is missing (the ends of a clip that does not loop). Clamped: also flat at extremes and never past a neighbor's value.
    let slope = previous && next ? (next.in - previous.out) / (next.tick - previous.tick) : 0;
    if (type === 'auto-clamped' && previous && next) {
        const a = (p.in - previous.out) / before, b = (next.in - p.out) / after;
        slope = a * b <= 0 ? 0 : Math.sign(slope) * Math.min(Math.abs(slope), 3 * Math.abs(a), 3 * Math.abs(b));
    }
    return { left: [p.tick - before / 3, p.in - slope * before / 3], right: [p.tick + after / 3, p.out + slope * after / 3] };
}

/** The value at `tick` between a and b; handles reaching past the other key shorten together, as Blender's correct_bezpart. */
export function bezierSegmentValue(a: HandlePoint, aRight: [number, number], bLeft: [number, number], b: HandlePoint, tick: number): number {
    const d1 = [Math.max(0, aRight[0] - a.tick), aRight[1] - a.out], d2 = [Math.max(0, b.tick - bLeft[0]), b.in - bLeft[1]];
    const scale = Math.min(1, (b.tick - a.tick) / (d1[0] + d2[0] || 1));
    return segmentAmount(tick, a.tick, a.out, a.tick + d1[0] * scale, a.out + d1[1] * scale,
        b.tick - d2[0] * scale, b.in - d2[1] * scale, b.tick, b.in);
}

/** The handle on the other side of an aligned key: same slope as `moved`, its own length in ticks. */
export function alignHandle(moved: [number, number], other: [number, number]): [number, number] {
    return moved[0] ? [other[0], other[0] * moved[1] / moved[0]] : other;
}

export function validKeyHandles(value: unknown): value is KeyHandles {
    const handles = value as KeyHandles | null;
    if (!handles || typeof handles !== 'object' || !handleTypes.includes(handles.type)
        || Object.keys(handles).some(name => !['type', 'left', 'right'].includes(name))) return false;
    const side = (entry: unknown, sign: number) => Array.isArray(entry) && entry.length === 3 && entry.every(pair => Array.isArray(pair)
        && pair.length === 2 && pair.every(n => typeof n === 'number' && Number.isFinite(n) && Number.isFinite(Math.fround(n))) && pair[0] * sign >= 0);
    return stores(handles.type) ? side(handles.left, -1) && side(handles.right, 1) : handles.left === undefined && handles.right === undefined;
}
