import { Euler, Matrix3, Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import { decomposeDisplayMatrix, needsDecomposedTransformation, type DisplayTransformParts } from './display-transformation';
import type { TextDisplayOptions } from '../load-project/display/text-display';
import { compileMathExpression } from '../math-expression';
import { curveAmount, validAnimationCurve, type AnimationCurve } from './animation-curve';
import { alignHandle, axisHandles, bezierSegmentValue, validKeyHandles, type HandlePoint, type HandleType, type KeyHandles } from './animation-handles';
export { animationEasings, curveAmount, type AnimationCurve } from './animation-curve';

export type AnimationTransform = number[] | DisplayTransformParts;
export type AnimationProperties = {
    nbt: string;
    brightness?: { sky: number; block: number } | null;
    name?: string;
    displayType?: 'block_display' | 'item_display' | 'text_display';
    options?: TextDisplayOptions;
};
export type AnimationChannel = 'translation' | 'rotation' | 'scale';
export const animationChannels: AnimationChannel[] = ['translation', 'rotation', 'scale'];
export type AnimationVector = [number | string, number | string, number | string];
export type AnimationKey = { tick: number; transform: AnimationTransform; curve?: AnimationCurve; texture?: string; properties?: AnimationProperties; pivot?: number[] | null;
    channels?: AnimationChannel[]; curves?: Partial<Record<AnimationChannel, AnimationCurve>>;
    values?: Partial<Record<AnimationChannel, AnimationVector>>; pre?: Partial<Record<AnimationChannel, AnimationVector>>;
    handles?: Partial<Record<AnimationChannel, KeyHandles>>;
    /** Null tracks: IK on or off from this key until the next key that sets it; switching off fades out until the chain bones' next key; before the first, the null's own setting. */
    ik?: boolean;
    /** Switched off in the timeline: kept in the clip but left out of what plays (preview, export) until switched back on. */
    disabled?: boolean };
// Item name of the camera object's default model, drawn from the lucide camera glyph (pbde/camera-item-assets.ts).
export const animationCameraItem = 'pde:camera';
/** bone and null tracks move armature bones and null objects (renderer/rig). */
export type AnimationTrack = { type: 'group' | 'object' | 'bone' | 'null'; id: string; keys: AnimationKey[] };
// With `interval`, each start opens a repeat range; `ends[i]` (inclusive) bounds it, a missing last end repeats forever.
export type AnimationLayerTiming = { id: string; starts: number[]; interval?: number; ends?: number[] };
export type AnimationLayerRange = [start: number, end: number | undefined];
export function layerRanges(timing: AnimationLayerTiming): AnimationLayerRange[] { return timing.starts.map((start, index) => [start, timing.ends?.[index]]); }
// Sorts and dedupes ranges by start and clips each end before the next start so the stored form stays valid.
export function setLayerRanges(timing: AnimationLayerTiming, ranges: AnimationLayerRange[]): void {
    const sorted = [...new Map(ranges.map(range => [range[0], range])).values()].sort((a, b) => a[0] - b[0]);
    timing.starts = sorted.map(([start]) => start);
    const ends = timing.interval === undefined ? [] : sorted.map(([, end], index) => index < sorted.length - 1 ? Math.min(end ?? Infinity, sorted[index + 1][0] - 1) : end);
    if (ends.length && ends[ends.length - 1] === undefined) ends.pop();
    if (ends.length) timing.ends = ends as number[]; else delete timing.ends;
}
function lastLayerStart(timing: AnimationLayerTiming, index = timing.starts.length - 1): number {
    const start = timing.starts[index], end = timing.ends?.[index];
    return timing.interval === undefined || end === undefined ? start : start + Math.floor((end - start) / timing.interval) * timing.interval;
}
/** A /particle command run at `tick` from the model root: `particle` is the command's particle argument, pos is relative to the root (~x ~y ~z),
 * or with `attach` (a group, object, bone or null id) in that part's frame at the tick it plays. duration: it plays again every game tick for this many clip ticks.
 * localDelta: delta runs along the attached part's axes instead of the root's. */
export type AnimationParticle = { tick: number; particle: string; pos: [number, number, number]; delta: [number, number, number]; speed: number; count: number; attach?: string; duration?: number; localDelta?: boolean };
/** The categories of /playsound (net.minecraft.sounds.SoundSource). */
export const soundSources = ['master', 'music', 'record', 'weather', 'block', 'hostile', 'neutral', 'player', 'ambient', 'voice', 'ui'] as const;
export type SoundSourceName = typeof soundSources[number];
/** A /playsound key: `sound` is a sound event id, pos is relative to the root (~x ~y ~z), or to `attach` as on particles; volume, pitch and minVolume are the command's. */
export type AnimationSound = { tick: number; sound: string; source: SoundSourceName; pos: [number, number, number]; volume: number; pitch: number; minVolume: number; attach?: string };
export type AnimationClip = { id?: string; name?: string; duration: number; tickRate?: number; tracks: AnimationTrack[]; particles?: AnimationParticle[]; sounds?: AnimationSound[];
    loopMode?: 'once' | 'hold' | 'loop'; loopDelay?: number; endTick?: number; transitionTicks?: number; excludedNodes?: string[];
    layers?: string[]; layerTimings?: AnimationLayerTiming[]; globalInterpolation?: boolean;
    /** The camera object looks at this object's middle instead of turning by its keys (camera-motion.ts). */
    cameraTarget?: string;
    /** The camera's position drifts like a handheld camera: at most `amount` blocks, about `frequency` Hz. */
    handheld?: { amount: number; frequency: number } };
// The original timeline remains the first clip so old projects retain their data. `camera` is the object the view follows.
export type AnimationData = AnimationClip & { clips?: AnimationClip[]; activeClip?: string; camera?: string; ik?: AnimationIk[] };
/** Groups are bones and a group's custom pivot (else its origin) its joint: the `chain` groups above `bone` turn to put its joint on `target`'s. */
export type AnimationIk = { bone: string; target: string; chain: number };
export const ticksPerSecond = 20;

export function animationClips(data: AnimationData): AnimationClip[] { return [data, ...(data.clips ?? [])]; }
export function activeAnimation(data: AnimationData): AnimationClip {
    return animationClips(data).find(clip => (clip.id ?? 'default') === data.activeClip) ?? data;
}
export function animationLayers(data: AnimationData, primary = activeAnimation(data)): AnimationClip[] {
    // Each clip plays only the clips it lists itself; nothing is inherited from the first clip.
    return animationClips(data).filter(clip => clip !== primary && primary.layers?.includes(clip.id ?? 'default'));
}
export function animationEndTick(clip: AnimationClip): number {
    return clip.endTick ?? clip.tracks.reduce((last, track) => Math.max(last, track.keys[track.keys.length - 1]?.tick ?? 0),
        Math.max(0, ...(clip.particles ?? []).map(particle => particle.tick + (particle.duration ?? 0)), ...(clip.sounds ?? []).map(sound => sound.tick)));
}
export function animationPlayback(clip: AnimationClip, elapsed: number): { tick: number; finished: boolean } {
    const end = animationEndTick(clip), tick = Math.max(0, elapsed), finished = tick >= end + 1;
    if (clip.loopMode === 'loop') return { tick: Math.min(end, tick % (end + 1 + (clip.loopDelay ?? 0))), finished: false };
    return { tick: finished && clip.loopMode === 'once' ? 0 : Math.min(end, tick), finished };
}
// A run that restarts a layer before or as the previous run ends keeps that run's change at `tick`, fading by `weight` to 0
// by the next restart or its own end, so restarts never snap and repeats never accumulate.
export type AnimationLayerCarry = { tick: number; weight: number };
export function animationLayerPlayback(primary: AnimationClip, layer: AnimationClip, elapsed: number, seconds = elapsed / (primary.tickRate ?? ticksPerSecond)):
    { tick: number | undefined; finished: boolean; carry?: AnimationLayerCarry } {
    const timing = primary.layerTimings?.find(timing => timing.id === (layer.id ?? 'default'));
    if (!timing) return animationPlayback(layer, seconds * (layer.tickRate ?? ticksPerSecond));
    const rate = (layer.tickRate ?? ticksPerSecond) / (primary.tickRate ?? ticksPerSecond), end = animationEndTick(layer);
    const finished = (timing.interval === undefined || timing.ends?.length === timing.starts.length)
        && (!timing.starts.length || elapsed >= lastLayerStart(timing) + (end + 1) / rate);
    let index = -1;
    while (index + 1 < timing.starts.length && timing.starts[index + 1] <= elapsed) index++;
    if (index < 0) return { tick: undefined, finished };
    const start = timing.starts[index], until = Math.min(elapsed, timing.ends?.[index] ?? Infinity);
    const trigger = timing.interval === undefined ? start : start + Math.floor((until - start) / timing.interval) * timing.interval;
    const tick = (elapsed - trigger) * rate;
    if (tick >= end + 1) return { tick: undefined, finished };
    const prior = trigger > start ? trigger - timing.interval! : index > 0 ? lastLayerStart(timing, index - 1) : undefined;
    const next = timing.interval !== undefined && trigger + timing.interval <= (timing.ends?.[index] ?? Infinity) ? trigger + timing.interval : timing.starts[index + 1];
    // A previous run still showing up to this restart (its tick < end + 1) hands over its change.
    const gap = prior === undefined ? Infinity : (trigger - prior) * rate, fade = Math.min(end, next === undefined ? Infinity : (next - trigger) * rate);
    const weight = gap <= end + 1 && fade > 0 ? Math.max(0, 1 - tick / fade) : 0;
    return { tick: Math.min(end, tick), finished, ...weight > 0 ? { carry: { tick: Math.min(end, gap), weight } } : {} };
}
export function animationTimelineEnd(data: AnimationData, primary = activeAnimation(data)): number {
    return animationLayers(data, primary).reduce((end, layer) => {
        const timing = primary.layerTimings?.find(timing => timing.id === (layer.id ?? 'default'));
        if (!timing?.starts.length) return end;
        return Math.max(end, lastLayerStart(timing) + Math.ceil((animationEndTick(layer) + 1)
            * (primary.tickRate ?? ticksPerSecond) / (layer.tickRate ?? ticksPerSecond)) - 1);
    }, animationEndTick(primary));
}

/** The game tick a clip tick plays at, as the bake maps it. */
export const animationGameTick = (tick: number, rate: number) => Math.round(tick * ticksPerSecond / rate);
/** [game tick, clip tick] of each time a particle key plays: every game tick from its tick through its duration. */
export function animationParticleTicks(particle: AnimationParticle, rate: number): [number, number][] {
    const end = particle.tick + (particle.duration ?? 0), ticks: [number, number][] = [];
    for (let tick = animationGameTick(particle.tick, rate); tick <= animationGameTick(end, rate); tick++) {
        ticks.push([tick, Math.min(end, Math.max(particle.tick, Math.round(tick * rate / ticksPerSecond)))]);
    }
    return ticks;
}
/**
 * A loop restarts every period game ticks, in the data pack as in the preview: one clip tick after its last tick and loop delay.
 * shortcut: a clip faster than 20 ticks per second may loop up to a tick late, as its last tick keeps a game tick of its own.
 */
export function animationLoopPeriod(data: AnimationData, clip: AnimationClip): number | undefined {
    const rate = clip.tickRate ?? ticksPerSecond, end = animationTimelineEnd(data, clip);
    return clip.loopMode === 'loop' ? Math.max(animationGameTick(end, rate) + 1, animationGameTick(end + 1 + (clip.loopDelay ?? 0), rate)) : undefined;
}
/**
 * The clip ticks after which `clip` plays its keys again while `primary` plays, as the preview repeats it (and the bake samples it);
 * undefined unless it loops by itself. A layer placed on the timeline restarts at its starts instead.
 */
export function clipLoopTicks(data: AnimationData, clip: AnimationClip, primary = clip): number | undefined {
    if (clip.loopMode !== 'loop' || clip !== primary && primary.layerTimings?.some(timing => timing.id === (clip.id ?? 'default'))) return undefined;
    return (clip === primary ? animationTimelineEnd(data, clip) : animationEndTick(clip)) + 1 + (clip.loopDelay ?? 0);
}

const expressionCache = new Map<string, NonNullable<ReturnType<typeof compileMathExpression>>>();
export function animationExpression(source: string, tick: number, rate = ticksPerSecond, t = 0, value = 0): number {
    let expression = expressionCache.get(source);
    if (!expression) {
        expression = compileMathExpression(source, ['time', 'tick', 't', 'value']);
        if (!expression) throw new Error(`잘못된 애니메이션 수식: ${source}`);
        if (expressionCache.size >= 256) expressionCache.clear();
        expressionCache.set(source, expression);
    }
    const result = expression({ time: tick / rate, tick, t, value });
    if (!Number.isFinite(result) || !Number.isFinite(Math.fround(result))) throw new Error(`유한한 값이 아닌 애니메이션 수식: ${source}`);
    return result;
}

export function keyHasChannel(key: AnimationKey, channel: AnimationChannel): boolean { return !key.channels || key.channels.includes(channel); }
/** Keys sampled per channel and axis: channel keys, set values, channel curves and value-handle Bezier segments. */
export function keyUsesChannels(key: AnimationKey): boolean { return !!(key.channels || key.values || key.pre || key.curves) || key.curve === 'bezier'; }
export function channelKeys(keys: AnimationKey[], channel: AnimationChannel | 'all'): AnimationKey[] {
    return channel === 'all' ? keys : keys.filter(key => keyHasChannel(key, channel));
}
export function keyCurve(key: AnimationKey, channel: AnimationChannel | 'all'): AnimationCurve | undefined {
    return channel === 'all' ? key.curve : key.curves?.[channel] ?? key.curve;
}
export function setKeyCurve(key: AnimationKey, channel: AnimationChannel | 'all', curve?: AnimationCurve): void {
    if (channel === 'all') { key.curve = curve; delete key.curves; }
    else {
        if (curve === undefined && key.curve === undefined) {
            if (key.curves) delete key.curves[channel];
            if (key.curves && !Object.keys(key.curves).length) delete key.curves;
        } else (key.curves ??= {})[channel] = curve ?? [1 / 3, 1 / 3, 2 / 3, 2 / 3];
    }
}

export function copyKeyChannels(key: AnimationKey, channel: AnimationChannel | 'all'): AnimationKey {
    const copy = structuredClone(key);
    if (channel === 'all') return copy;
    copy.channels = [channel];
    for (const field of ['values', 'pre', 'curves', 'handles'] as const) {
        if (copy[field]) for (const other of animationChannels) if (other !== channel) delete copy[field][other];
    }
    delete copy.texture; delete copy.properties; delete copy.pivot;
    return copy;
}

export function removeKeyChannels(track: AnimationTrack, ticks: Set<number>, channel: AnimationChannel | 'all'): void {
    track.keys = track.keys.filter(key => {
        if (!ticks.has(key.tick)) return true;
        if (channel === 'all') return false;
        key.channels = (key.channels ?? animationChannels).filter(value => value !== channel);
        for (const field of ['values', 'pre', 'curves', 'handles'] as const) if (key[field]) delete key[field][channel];
        return key.channels.length > 0 || key.texture !== undefined || !!key.properties || key.pivot !== undefined;
    });
}

export function mergeAnimationKey(track: AnimationTrack, key: AnimationKey): void {
    const existing = track.keys.find(entry => entry.tick === key.tick);
    if (!existing) track.keys.push(key);
    else if (!key.channels) {
        for (const field of Object.keys(existing)) delete existing[field];
        Object.assign(existing, key);
    }
    else {
        const matrix = sampleTrack([key], key.tick, ticksPerSecond, existing.transform);
        existing.transform = keyTransform(matrix);
        if (existing.channels) existing.channels = [...new Set([...existing.channels, ...key.channels])];
        for (const channel of key.channels) {
            for (const field of ['values', 'pre'] as const) {
                if (key[field]?.[channel]) (existing[field] ??= {})[channel] = key[field][channel];
                else if (existing[field]) delete existing[field][channel];
            }
            if (key.handles?.[channel]) (existing.handles ??= {})[channel] = key.handles[channel];
            else if (existing.handles) delete existing.handles[channel];
            setKeyCurve(existing, channel, keyCurve(key, channel));
        }
    }
    track.keys.sort((a, b) => a.tick - b.tick);
}

export function keyTransform(matrix: Matrix4): AnimationTransform {
    const m = matrix.clone().transpose().toArray();
    return needsDecomposedTransformation(m) ? decomposeDisplayMatrix(m) : m;
}

export function transformMatrix(value: AnimationTransform): Matrix4 {
    if (Array.isArray(value)) return new Matrix4().fromArray(value).transpose();
    return new Matrix4().compose(new Vector3().fromArray(value.translation),
        new Quaternion().fromArray(value.left_rotation), new Vector3().fromArray(value.scale))
        .multiply(new Matrix4().makeRotationFromQuaternion(new Quaternion().fromArray(value.right_rotation)));
}

const transformPartsCache = new WeakMap<number[], { matrix: number[]; parts: DisplayTransformParts }>();
const basisIndices = [0, 1, 2, 4, 5, 6, 8, 9, 10];
let lastBasis: { value: number[]; parts: DisplayTransformParts } | undefined;

// MatrixUtil.svdDecompose in resources/client: five Jacobi sweeps followed by QR.
// The lossless parts form bypasses Minecraft's absolute cutoffs for tiny axes/shear.
export function minecraftTransformParts(value: AnimationTransform): DisplayTransformParts {
    if (!Array.isArray(value)) return value;
    const cached = transformPartsCache.get(value);
    if (cached && cached.matrix.every((component, index) => component === value[index])) return cached.parts;
    // Only the 3×3 basis is decomposed, so a value moved from the last one (zero signs included) shares its rotations and scale.
    if (lastBasis && basisIndices.every(index => Object.is(lastBasis!.value[index], value[index]))) {
        const { left_rotation, scale, right_rotation } = lastBasis.parts;
        const moved = { translation: [value[3], value[7], value[11]], left_rotation: left_rotation.slice(), scale: scale.slice(), right_rotation: right_rotation.slice() };
        transformPartsCache.set(value, { matrix: value.slice(), parts: moved });
        return moved;
    }
    const matrix = transformMatrix(value);
    const a = new Matrix3().setFromMatrix4(matrix);
    const symmetric = a.clone().transpose().multiply(a);
    const right = new Quaternion();
    const rotation = (axis: number, sine: number, cosine: number) => {
        const length = Math.hypot(sine, cosine);
        return new Quaternion(axis === 0 ? sine / length : 0, axis === 1 ? sine / length : 0,
            axis === 2 ? sine / length : 0, cosine / length);
    };
    const rotateMatrix = (q: Quaternion) => new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(q));
    for (let sweep = 0; sweep < 5; sweep++) {
        for (const [p, q, axis, sign] of [[0, 1, 2, 1], [0, 2, 1, -1], [1, 2, 0, 1]]) {
            const e = symmetric.elements;
            if (e[q * 3 + p] ** 2 + e[p * 3 + q] ** 2 <= 1e-6) continue;
            const sine = (e[q * 3 + p] + e[p * 3 + q]) / 2;
            const cosine = 2 * (e[p * 3 + p] - e[q * 3 + q]);
            const r = (3 + 2 * Math.sqrt(2)) * sine * sine < cosine * cosine
                ? rotation(axis, sign * sine, cosine) : rotation(axis, sign * Math.sin(Math.PI / 8), Math.cos(Math.PI / 8));
            right.multiply(r);
            const basis = rotateMatrix(r);
            symmetric.multiply(basis).premultiply(basis.clone().transpose());
        }
    }
    right.normalize();
    const zeroX = symmetric.elements[0] < 1e-6;
    const zeroY = symmetric.elements[4] < 1e-6;
    a.multiply(rotateMatrix(right));
    const left = new Quaternion();
    const qr = (axis: number, x: number, y: number, sign = 1) => {
        const length = Math.hypot(x, y);
        let sine = length > 1e-6 ? y : 0;
        let cosine = Math.abs(x) + Math.max(length, 1e-6);
        if (x < 0) [sine, cosine] = [cosine, sine];
        const r = rotation(axis, sign * sine, cosine);
        left.multiply(r);
        a.premultiply(rotateMatrix(r).transpose());
    };
    qr(2, zeroX ? a.elements[4] : a.elements[0], zeroX ? -a.elements[3] : a.elements[1]);
    qr(1, zeroX ? a.elements[8] : a.elements[0], zeroX ? -a.elements[6] : a.elements[2], -1);
    qr(0, zeroY ? a.elements[8] : a.elements[4], zeroY ? -a.elements[7] : a.elements[5]);
    const parts = { translation: [value[3], value[7], value[11]], left_rotation: left.normalize().toArray(),
        scale: [a.elements[0], a.elements[4], a.elements[8]], right_rotation: right.conjugate().toArray() };
    transformPartsCache.set(value, { matrix: value.slice(), parts });
    lastBasis = { value: value.slice(), parts };
    return parts;
}

export function channelValue(transform: AnimationTransform, channel: AnimationChannel, axis: number): number {
    const parts = minecraftTransformParts(transform);
    if (channel !== 'rotation') return parts[channel][axis];
    const rotation = new Euler().setFromQuaternion(new Quaternion().fromArray(parts.left_rotation));
    return [rotation.x, rotation.y, rotation.z][axis] * 180 / Math.PI;
}

export function isDisplayReplacement(keys: AnimationKey[], index: number): boolean {
    const target = keys[index].properties;
    if (!target) return false;
    for (let i = index - 1; i >= 0; i--) {
        const previous = keys[i].properties;
        if (previous) return previous.displayType !== target.displayType
            || target.displayType !== 'text_display' && previous.name !== target.name;
    }
    return false;
}

function channelSegment(keys: AnimationKey[], channel: AnimationChannel, tick: number) {
    const entries = channelKeys(keys, channel);
    if (!entries.length) return undefined;
    const next = entries.findIndex(key => key.tick >= tick);
    const target = next < 0 ? entries[entries.length - 1] : entries[next];
    const previous = next <= 0 || target.tick === tick ? target : entries[next - 1];
    const amount = target === previous ? 0 : curveAmount(keyCurve(target, channel), (tick - previous.tick) / (target.tick - previous.tick));
    return { previous, target, amount };
}

export function keyChannelValues(key: AnimationKey, channel: AnimationChannel, tick = key.tick, rate = ticksPerSecond,
    t = 0, pre = false): number[] {
    const values = pre ? key.pre?.[channel] ?? key.values?.[channel] : key.values?.[channel];
    return [0, 1, 2].map(axis => {
        const fallback = channelValue(key.transform, channel, axis), value = values?.[axis] ?? fallback;
        return typeof value === 'string' ? animationExpression(value, tick, rate, t, fallback) : value;
    });
}

/** `period`: a looping clip's clipLoopTicks, so the auto handles of its first and last keys lean on the keys across the loop. */
export function sampleChannelValues(keys: AnimationKey[], channel: AnimationChannel, tick: number, rate = ticksPerSecond,
    base: AnimationTransform = keys[0]?.transform, period?: number): number[] {
    const segment = channelSegment(keys, channel, tick);
    if (!segment) return [0, 1, 2].map(axis => base ? channelValue(base, channel, axis) : channel === 'scale' ? 1 : 0);
    const { previous, target, amount } = segment;
    const phase = previous === target ? 0 : (tick - previous.tick) / (target.tick - previous.tick);
    const from = keyChannelValues(previous, channel, tick, rate, phase);
    if (previous === target || keyCurve(target, channel) === 'step'
        || channel !== 'translation' && isDisplayReplacement(keys, keys.indexOf(target))) return from;
    const to = keyChannelValues(target, channel, tick, rate, phase, true);
    if (keyCurve(target, channel) === 'bezier') {
        // Auto handles need a neighbor on each side; every value is read at this tick like the linear segment's.
        const entries = channelKeys(keys, channel), index = entries.indexOf(target);
        const points = [index - 2, index - 1, index, index + 1].map(at => handlePoints(entries, at, channel, rate, period, tick, phase));
        return [0, 1, 2].map(axis => {
            const line = points.map(point => point?.[axis]);
            return bezierSegmentValue(line[1]!, axisHandles(line, 1, previous.handles?.[channel], axis).right,
                axisHandles(line, 2, target.handles?.[channel], axis).left, line[2]!, tick);
        });
    }
    if (channel === 'rotation' && !previous.values?.rotation && !target.values?.rotation && !target.pre?.rotation) {
        const left = new Quaternion().fromArray(minecraftTransformParts(previous.transform).left_rotation)
            .slerp(new Quaternion().fromArray(minecraftTransformParts(target.transform).left_rotation), amount);
        const euler = new Euler().setFromQuaternion(left);
        return [euler.x, euler.y, euler.z].map(value => value * 180 / Math.PI);
    }
    return from.map((value, axis) => value + (to[axis] - value) * amount);
}

function keyHandlePoints(key: AnimationKey, channel: AnimationChannel, tick: number, rate: number, t: number, shift = 0): HandlePoint[] {
    const out = keyChannelValues(key, channel, tick, rate, t), into = keyChannelValues(key, channel, tick, rate, t, true);
    return [0, 1, 2].map(axis => ({ tick: key.tick + shift, in: into[axis], out: out[axis] }));
}

/**
 * The points of entries[index]; past either end, the key a looping clip plays there: before the first key the last one before
 * it comes round again (period ticks earlier), after the last key the first one after it went (period ticks later).
 * Values are read at `tick`, else at each key's own tick.
 */
function handlePoints(entries: AnimationKey[], index: number, channel: AnimationChannel, rate: number, period?: number, tick?: number, t = 0): HandlePoint[] | undefined {
    let key: AnimationKey | undefined = entries[index], shift = 0;
    if (!key && period && entries.length > 1 && (index === -1 || index === entries.length)) {
        const first = entries[0], last = entries[entries.length - 1];
        if (index < 0) for (const entry of entries) { if (entry.tick < first.tick + period) key = entry; }
        else key = entries.find(entry => entry.tick > last.tick - period);
        shift = index < 0 ? -period : period;
        // A period holding just the one key has nothing across the loop to lean on.
        if (key === (index < 0 ? first : last)) key = undefined;
    }
    return key && keyHandlePoints(key, channel, tick ?? key.tick, rate, t, shift);
}

/** Every key's absolute [tick, value] handles on `channel` per axis, at the keys' own values; `period` as in sampleChannelValues. */
export function channelHandles(keys: AnimationKey[], channel: AnimationChannel, rate = ticksPerSecond, period?: number): { left: [number, number][]; right: [number, number][] }[] {
    const entries = channelKeys(keys, channel);
    const points = Array.from({ length: entries.length + 2 }, (_, at) => handlePoints(entries, at - 1, channel, rate, period));
    return entries.map((key, index) => {
        const sides = [0, 1, 2].map(axis => axisHandles(points.map(point => point?.[axis]), index + 1, key.handles?.[channel], axis));
        return { left: sides.map(side => side.left), right: sides.map(side => side.right) };
    });
}

/** Sets `key`'s handle type on `channel`; aligned and free keep the handles shown now, aligned turned onto one slope. */
export function setKeyHandleType(keys: AnimationKey[], key: AnimationKey, channel: AnimationChannel, type: HandleType, rate = ticksPerSecond, period?: number): void {
    if (type === 'aligned' || type === 'free') {
        const index = channelKeys(keys, channel).indexOf(key), shown = channelHandles(keys, channel, rate, period)[index];
        const point = keyHandlePoints(key, channel, key.tick, rate, 0);
        const left = shown.left.map(([tick, value], axis): [number, number] => [tick - key.tick, value - point[axis].in]);
        const right = shown.right.map(([tick, value], axis): [number, number] => [tick - key.tick, value - point[axis].out]);
        if (type === 'aligned') left.forEach((side, axis) => {
            const span = right[axis][0] - side[0], slope = span > 0 ? (right[axis][1] - side[1]) / span : 0;
            side[1] = slope * side[0]; right[axis][1] = slope * right[axis][0];
        });
        (key.handles ??= {})[channel] = { type, left, right };
    } else if (type !== 'auto-clamped') (key.handles ??= {})[channel] = { type };
    else if (key.handles) {
        delete key.handles[channel];
        if (!Object.keys(key.handles).length) delete key.handles;
    }
}

/** Moves one handle of one axis to [tick, value]; an auto (or Catmull-Rom) handle becomes aligned and a vector one free, as dragging does in Blender. */
export function moveKeyHandle(keys: AnimationKey[], key: AnimationKey, channel: AnimationChannel, axis: number, side: 'left' | 'right',
    [tick, value]: [number, number], rate = ticksPerSecond, period?: number): void {
    const type = key.handles?.[channel]?.type ?? 'auto-clamped';
    if (type !== 'aligned' && type !== 'free') setKeyHandleType(keys, key, channel, type === 'vector' ? 'free' : 'aligned', rate, period);
    const handles = key.handles![channel]!, point = keyHandlePoints(key, channel, key.tick, rate, 0)[axis];
    const moved: [number, number] = side === 'left' ? [Math.min(0, tick - key.tick), value - point.in] : [Math.max(0, tick - key.tick), value - point.out];
    handles[side]![axis] = moved;
    const other = side === 'left' ? 'right' : 'left';
    if (handles.type === 'aligned') handles[other]![axis] = alignHandle(moved, handles[other]![axis]);
}

function interpolatePivot(value: Matrix4, pivot: number[] | null | undefined, from: AnimationTransform, to = from, amount = 0): Matrix4 {
    if (!pivot) return value;
    // Stored translations include pivot compensation, which must follow the sampled rotation/scale.
    const point = new Vector3().fromArray(pivot);
    const offset = point.clone().applyMatrix4(transformMatrix(from).setPosition(0, 0, 0))
        .lerp(point.clone().applyMatrix4(transformMatrix(to).setPosition(0, 0, 0)), amount);
    const position = new Vector3().setFromMatrixPosition(value);
    point.applyMatrix4(value).sub(position);
    return value.setPosition(position.add(offset).sub(point));
}

// With global interpolation a part at rest holds its previous key until the clip's last key before its next one, then interpolates.
/** The clip as it plays, without switched-off keys; the same clip when none are off. */
export function playableClip(clip: AnimationClip): AnimationClip {
    if (!clip.tracks.some(track => track.keys.some(key => key.disabled))) return clip;
    return { ...clip, tracks: clip.tracks.map(track => ({ ...track, keys: track.keys.filter(key => !key.disabled) })).filter(track => track.keys.length) };
}
export function clipKeyTicks(clip: AnimationClip | undefined): number[] | undefined {
    if (!clip?.globalInterpolation) return undefined;
    const excluded = new Set(clip.excludedNodes);
    return [...new Set(clip.tracks.flatMap(track => excluded.has(track.id) ? [] : track.keys.map(key => key.tick)))].sort((a, b) => a - b);
}
const keyPose = (key: AnimationKey) => JSON.stringify([key.transform, key.values, key.pre]);
export function interpolationTick(keys: AnimationKey[], tick: number, ticks?: number[]): number {
    const next = ticks ? keys.findIndex(key => key.tick > tick) : -1;
    if (next <= 0) return tick;
    // A part that reached its previous key moving carries on instead of stopping there.
    if (next > 1 && keys[next - 1].curve !== 'step' && keyPose(keys[next - 2]) !== keyPose(keys[next - 1])) return tick;
    const previous = keys[next - 1].tick, target = keys[next].tick;
    let start = previous;
    for (const value of ticks!) if (value > start && value < target) start = value;
    return tick <= start ? previous : previous + (tick - start) / (target - start) * (target - previous);
}

export function sampleTrack(keys: AnimationKey[], tick: number, rate = ticksPerSecond, base?: AnimationTransform, pivot?: number[] | null, period?: number): Matrix4 {
    const keyedPivot = samplePivot(keys, tick);
    if (keyedPivot !== undefined) pivot = keyedPivot;
    if (keys.some(keyUsesChannels)) {
        const transforms = keys.filter(key => !key.channels || key.channels.length);
        const anchor = transforms.length === 1 ? transforms[0] : undefined;
        // Property-only keys retain the exact matrix, including tiny axes that SVD would round away.
        if (!transforms.length && base) return transformMatrix(base);
        if (anchor && (!anchor.channels || anchor.channels.length === animationChannels.length) && !anchor.values && !anchor.pre) {
            return transformMatrix(anchor.transform);
        }
        const rotation = sampleChannelValues(keys, 'rotation', tick, rate, base, period);
        const segment = channelSegment(keys, 'rotation', tick);
        const left = new Quaternion().setFromEuler(new Euler(...rotation.map(value => value * Math.PI / 180) as [number, number, number]));
        const right = new Quaternion().fromArray(minecraftTransformParts(base ?? keys[0].transform).right_rotation);
        if (segment) {
            right.fromArray(minecraftTransformParts(segment.previous.transform).right_rotation);
            if (segment.previous !== segment.target && keyCurve(segment.target, 'rotation') !== 'step' && !isDisplayReplacement(keys, keys.indexOf(segment.target))) {
                const to = new Quaternion().fromArray(minecraftTransformParts(segment.target.transform).right_rotation);
                const scaleAt = (key: AnimationKey) => sampleChannelValues(keys, 'scale', key.tick, rate, base, period);
                const steady = steadyRights(right, scaleAt(segment.previous), to, scaleAt(segment.target));
                right.slerp(to, segment.amount);
                if (steady) steadySplit(left, right, steady, segment.amount);
            }
        }
        const value = transformMatrix({ translation: sampleChannelValues(keys, 'translation', tick, rate, base, period),
            scale: sampleChannelValues(keys, 'scale', tick, rate, base, period), left_rotation: left.toArray(), right_rotation: right.toArray() });
        if (!pivot) return value;
        const translation = channelSegment(keys, 'translation', tick);
        const from = translation?.previous.transform ?? base ?? keys[0].transform;
        const to = translation && !isDisplayReplacement(keys, keys.indexOf(translation.target)) ? translation.target.transform : from;
        return interpolatePivot(value, pivot, from, to, translation?.amount);
    }
    if (tick <= keys[0].tick) return transformMatrix(keys[0].transform);
    const next = keys.findIndex(key => key.tick >= tick);
    if (next < 0) return transformMatrix(keys[keys.length - 1].transform);
    if (keys[next].tick === tick) return transformMatrix(keys[next].transform);
    const previous = keys[next - 1], target = keys[next];
    const curve = target.curve;
    if (curve === 'step') return transformMatrix(previous.transform);
    const amount = curveAmount(curve, (tick - previous.tick) / (target.tick - previous.tick));
    const from = minecraftTransformParts(previous.transform), to = minecraftTransformParts(target.transform);
    const translation = new Vector3().fromArray(from.translation).lerp(new Vector3().fromArray(to.translation), amount);
    // Replacement fitting changes rotation/scale together with the model at its key.
    if (isDisplayReplacement(keys, next)) return transformMatrix(previous.transform).setPosition(translation);
    const left = new Quaternion().fromArray(from.left_rotation).slerp(new Quaternion().fromArray(to.left_rotation), amount);
    const right = new Quaternion().fromArray(from.right_rotation), end = new Quaternion().fromArray(to.right_rotation);
    const steady = steadyRights(right, from.scale, end, to.scale);
    right.slerp(end, amount);
    if (steady) steadySplit(left, right, steady, amount);
    return interpolatePivot(transformMatrix({
        translation: translation.toArray(),
        scale: new Vector3().fromArray(from.scale).lerp(new Vector3().fromArray(to.scale), amount).toArray(),
        left_rotation: left.toArray(), right_rotation: right.toArray()
    }), pivot, previous.transform, target.transform, amount);
}

/**
 * A key whose scale is equal on two or three axes may turn its split about them: L·S·R = (L·Q)·S·(Q⁻¹·R).
 * Each end of a segment turns its right rotation toward the other end's, so a shear key interpolated from a
 * uniformly scaled key does not swing its left and right rotations against each other. Undefined: nothing to turn.
 */
function steadyRights(from: Quaternion, fromScale: number[], to: Quaternion, toScale: number[]): [Quaternion, Quaternion] | undefined {
    const turn = (scale: number[], right: Quaternion, toward: Quaternion): Quaternion | undefined => {
        // equal[k]: the two axes other than k have the same scale, so the split may turn about axis k.
        // Minecraft's five-sweep SVD leaves equal scales ~1e-4 apart; the seam this allows just before a key stays below that gap.
        const equal = [[1, 2], [0, 2], [0, 1]].map(([a, b]) => Math.abs(scale[a] - scale[b]) <= 1e-3 * Math.max(1, Math.abs(scale[a]), Math.abs(scale[b])));
        const free = equal.filter(Boolean).length;
        if (!free) return undefined;
        const q = right.clone().multiply(toward.clone().invert());
        if (free === 1) {
            // Only the twist of q about the free axis keeps S unchanged.
            const axis = equal.indexOf(true), component = [q.x, q.y, q.z][axis];
            q.set(axis === 0 ? component : 0, axis === 1 ? component : 0, axis === 2 ? component : 0, q.w);
            if (q.length() < 1e-9) return undefined;
            q.normalize();
        }
        return Math.abs(q.w) >= 1 - 1e-12 ? undefined : q.invert().multiply(right);
    };
    const start = turn(fromScale, from, to), end = turn(toScale, to, start ?? from);
    return start || end ? [start ?? from.clone(), end ?? to.clone()] : undefined;
}

/** Moves the interpolated split onto the steadied right rotations; left·right stays the same rotation product. */
function steadySplit(left: Quaternion, right: Quaternion, [start, end]: [Quaternion, Quaternion], amount: number): void {
    const steady = start.clone().slerp(end, amount);
    left.multiply(right).multiply(steady.clone().invert());
    right.copy(steady);
}

export function sampleTexture(keys: AnimationKey[], tick: number, base?: string): string | undefined {
    for (let index = keys.length - 1; index >= 0; index--) {
        if (keys[index].tick <= tick && keys[index].texture !== undefined) return keys[index].texture;
    }
    return base;
}

export function sampleIk(keys: AnimationKey[], tick: number): boolean | undefined {
    for (let index = keys.length - 1; index >= 0; index--) {
        if (keys[index].tick <= tick && keys[index].ik !== undefined) return keys[index].ik;
    }
    return undefined;
}

/** IK on/off at tick on a null track: on the key there, or a new key that keys no channel, so the null's motion stays as it was. */
export function putIkKey(track: AnimationTrack, tick: number, on: boolean, base: number[]): void {
    const key = track.keys.find(entry => entry.tick === tick);
    if (key) { key.ik = on; return; }
    track.keys.push({ tick, transform: keyTransform(new Matrix4().fromArray(base)), channels: [], ik: on });
    track.keys.sort((a, b) => a.tick - b.tick);
}

export function samplePivot(keys: AnimationKey[], tick: number): number[] | null | undefined {
    for (let index = keys.length - 1; index >= 0; index--) {
        if (keys[index].tick <= tick && keys[index].pivot !== undefined) return keys[index].pivot;
    }
    return undefined;
}

export function sampleProperties(keys: AnimationKey[], tick: number, base?: AnimationProperties): AnimationProperties | undefined {
    let previous: AnimationKey | undefined;
    for (const key of keys) {
        if (!key.properties) continue;
        if (key.tick <= tick) { previous = key; continue; }
        const from = previous?.properties ?? base, to = key.properties;
        const start = previous?.tick ?? 0;
        if (tick <= start || from?.displayType !== 'text_display' || to.displayType !== 'text_display' || key.curve === 'step') return from;
        // Display.calculateInterpolationProgress: the key interval supplies interpolation_duration.
        const amount = Math.fround(Math.max(0, Math.min(1, curveAmount(key.curve, (tick - start) / (key.tick - start)))));
        return { ...from, options: interpolateTextOptions(from.options ?? {}, to.options ?? {}, amount) };
    }
    return previous?.properties ?? base;
}

function interpolateTextOptions(from: TextDisplayOptions, to: TextDisplayOptions, amount: number): TextDisplayOptions {
    // TextDisplay uses ARGB.srgbLerp for backgrounds and signed-byte Mth.lerpInt for text opacity.
    const lerpInt = (a: number, b: number) => a + Math.floor(Math.fround(amount * (b - a)));
    const opacity = (a: number, b: number) => {
        if (a === b) return a;
        const signedByte = (value: number) => Math.round(value * 255) << 24 >> 24;
        return (lerpInt(signedByte(a), signedByte(b)) & 255) / 255;
    };
    const options = { ...from };
    if (from.alpha !== to.alpha) options.alpha = opacity(from.alpha ?? 1, to.alpha ?? 1);
    if (from.pageAlphas?.length || to.pageAlphas?.length) {
        options.pageAlphas = (from.pages?.length ? from.pages : ['']).map((_, index) => opacity(
            from.pageAlphas?.[index] ?? from.alpha ?? 1, to.pageAlphas?.[index] ?? to.alpha ?? 1));
    }
    if (from.backgroundAlpha !== to.backgroundAlpha) {
        options.backgroundAlpha = lerpInt(Math.round((from.backgroundAlpha ?? 0.25) * 255), Math.round((to.backgroundAlpha ?? 0.25) * 255)) / 255;
    }
    if (from.backgroundColor !== to.backgroundColor) {
        const a = Number.parseInt((from.backgroundColor ?? '#000000').slice(1), 16);
        const b = Number.parseInt((to.backgroundColor ?? '#000000').slice(1), 16);
        options.backgroundColor = '#' + [16, 8, 0].map(shift => lerpInt(a >> shift & 255, b >> shift & 255)
            .toString(16).padStart(2, '0')).join('');
    }
    return options;
}

export function offsetAnimationChannel(track: AnimationTrack, channel: AnimationChannel, before: number[], after: number[]): void {
    const factors = before.map((value, axis) => channel === 'scale' && value !== 0 ? after[axis] / value : 1);
    const offsets = before.map((value, axis) => factors[axis] === 1 ? after[axis] - value : 0);
    if (factors.every(value => Math.abs(value - 1) < 1e-10) && offsets.every(value => Math.abs(value) < 1e-10)) return;
    for (const key of track.keys) {
        if (key.tick === 0 || !keyHasChannel(key, channel)) continue;
        for (const field of ['values', 'pre'] as const) {
            if (field === 'pre' && !key.pre?.[channel]) continue;
            const vector = key[field]?.[channel] ?? [0, 1, 2].map(axis => channelValue(key.transform, channel, axis));
            // Keep the stored transform so expressions retain their original `value` binding.
            (key[field] ??= {})[channel] = vector.map((value, axis) => {
                const factor = factors[axis], offset = offsets[axis];
                if (factor === 1 && offset === 0) return value;
                return typeof value === 'string' ? `(${value})*(${factor})+(${offset})` : value * factor + offset;
            }) as AnimationVector;
        }
        // A scaled channel scales its handles' value offsets with it.
        for (const side of ['left', 'right'] as const) key.handles?.[channel]?.[side]?.forEach((handle, axis) => { handle[1] *= factors[axis]; });
    }
}

export function putKey(track: AnimationTrack, tick: number, matrix: Matrix4, base: Matrix4, channels?: AnimationChannel[]): void {
    if (tick > 0) {
        const missing = channels?.filter(channel => !track.keys.some(key => keyHasChannel(key, channel)));
        // IK-only keys (no channel) move nothing, so the first moving key still gets its rest key at 0.
        if (!track.keys.some(key => !key.channels || key.channels.length) || missing?.length) mergeAnimationKey(track, { tick: 0, transform: keyTransform(base), ...(missing?.length ? { channels: missing } : {}) });
    }
    const key: AnimationKey = { tick, transform: keyTransform(matrix), ...(channels ? { channels: [...channels] } : {}) };
    const index = track.keys.findIndex(entry => entry.tick === tick);
    if (index < 0) track.keys.push(key);
    else {
        const existing = track.keys[index];
        // A pose recorded on a switched-off key turns it back on so the edit shows.
        delete existing.disabled;
        if (channels && existing.channels) existing.channels = [...new Set([...existing.channels, ...channels])];
        else if (!channels) delete existing.channels;
        existing.transform = key.transform;
        for (const channel of channels ?? animationChannels) {
            if (existing.values) delete existing.values[channel];
            if (existing.pre) delete existing.pre[channel];
        }
    }
    track.keys.sort((a, b) => a.tick - b.tick);
}

/** A sound key as /playsound parses it: an identifier, a category, and its float argument ranges. */
export function checkAnimationSound(sound: AnimationSound): void {
    const vector = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 30_000_000);
    const float = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
    if (!sound || typeof sound.sound !== 'string' || sound.sound.length > 256 || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(sound.sound)) throw new Error('사운드는 minecraft:entity.zombie.ambient 같은 사운드 ID여야 합니다.');
    if (!Number.isSafeInteger(sound.tick) || sound.tick < 0) throw new Error('사운드 틱은 0 이상의 정수여야 합니다.');
    if (!soundSources.includes(sound.source)) throw new Error('알 수 없는 사운드 카테고리입니다.');
    if (!vector(sound.pos)) throw new Error('사운드 위치는 유한한 숫자여야 합니다.');
    if (sound.attach !== undefined && (typeof sound.attach !== 'string' || !sound.attach || sound.attach.length > 256)) throw new Error('사운드를 붙일 파츠가 잘못되었습니다.');
    if (!float(sound.volume, 0, 3.4e38)) throw new Error('사운드 볼륨은 0 이상이어야 합니다.');
    if (!float(sound.pitch, 0, 2)) throw new Error('사운드 피치는 0 ~ 2 사이여야 합니다.');
    if (!float(sound.minVolume, 0, 1)) throw new Error('최소 볼륨은 0 ~ 1 사이여야 합니다.');
}

/** Shape and range of a particle key; the particle argument itself is parsed by the particle engine. */
export function checkAnimationParticle(particle: AnimationParticle): void {
    const vector = (value: unknown) => Array.isArray(value) && value.length === 3 && value.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 30_000_000);
    if (!particle || typeof particle.particle !== 'string' || /[\r\n]/.test(particle.particle)) throw new Error('파티클은 한 줄로 입력해 주세요.');
    if (!Number.isSafeInteger(particle.tick) || particle.tick < 0) throw new Error('파티클 틱은 0 이상의 정수여야 합니다.');
    if (!vector(particle.pos) || !vector(particle.delta)) throw new Error('파티클 위치와 범위는 유한한 숫자여야 합니다.');
    if (particle.attach !== undefined && (typeof particle.attach !== 'string' || !particle.attach || particle.attach.length > 256)) throw new Error('파티클을 붙일 파츠가 잘못되었습니다.');
    if (particle.duration !== undefined && (!Number.isSafeInteger(particle.duration) || particle.duration < 0 || particle.duration > 100_000)) throw new Error('파티클 지속 시간은 0 ~ 100,000틱 사이의 정수여야 합니다.');
    if (particle.localDelta !== undefined && typeof particle.localDelta !== 'boolean') throw new Error('파티클 로컬 범위 설정이 잘못되었습니다.');
    if (typeof particle.speed !== 'number' || !Number.isFinite(particle.speed) || particle.speed < 0) throw new Error('파티클 속도는 0 이상이어야 합니다.');
    if (!Number.isSafeInteger(particle.count) || particle.count < 0 || particle.count > 2147483647) throw new Error('파티클 개수는 0 이상의 정수여야 합니다.');
}

/** rotation: the attached part's, unless the key plays from the root. */
export type AnimationEventPlacement = { pos: [number, number, number]; rotation?: Quaternion };
/** Where a particle or sound key plays from the root: pos turned and moved with its attached part's pose (its scale left out), or pos itself when the part is not in `pose`. */
export function animationEventPlacement(event: AnimationParticle | AnimationSound, pose?: ReadonlyMap<string, { matrix: number[] }>): AnimationEventPlacement {
    const node = event.attach ? pose?.get(event.attach) : undefined;
    if (!node) return { pos: event.pos };
    const position = new Vector3(), rotation = new Quaternion();
    new Matrix4().fromArray(node.matrix).decompose(position, rotation, new Vector3());
    return { pos: new Vector3(...event.pos).applyQuaternion(rotation).add(position).toArray(), rotation };
}

function validateAnimationClip(value: any, objects: Set<string>, groups: Set<string>, rig: Set<string>): void {
    const vector = (entry: unknown, size: number): entry is number[] => Array.isArray(entry) && entry.length === size
        && entry.every(n => typeof n === 'number' && Number.isFinite(n) && Number.isFinite(Math.fround(n)));
    const quaternion = (entry: unknown) => vector(entry, 4) && Math.abs(Math.hypot(...entry) - 1) < 1e-4;
    if (!value || !Number.isSafeInteger(value.duration) || value.duration < 1 || !Array.isArray(value.tracks)) throw new Error('잘못된 애니메이션 길이 또는 트랙입니다.');
    if (value.tickRate !== undefined && (typeof value.tickRate !== 'number' || !Number.isFinite(value.tickRate)
        || value.tickRate < 1 || value.tickRate > 10000)) throw new Error('틱 속도는 1~10000틱/초여야 합니다.');
    if (value.id !== undefined && (typeof value.id !== 'string' || !value.id.length || value.id.length > 128)
        || value.name !== undefined && (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120)
        || value.loopMode !== undefined && !['once', 'hold', 'loop'].includes(value.loopMode)
        || value.globalInterpolation !== undefined && typeof value.globalInterpolation !== 'boolean'
        || ['loopDelay', 'endTick', 'transitionTicks'].some(name => value[name] !== undefined && (!Number.isSafeInteger(value[name]) || value[name] < 0))
        || value.excludedNodes !== undefined && (!Array.isArray(value.excludedNodes) || new Set(value.excludedNodes).size !== value.excludedNodes.length
            || value.excludedNodes.some(id => !objects.has(id) && !groups.has(id) && !rig.has(id)))) throw new Error('잘못된 애니메이션 설정입니다.');
    if (value.cameraTarget !== undefined && !objects.has(value.cameraTarget)
        || value.handheld !== undefined && (!value.handheld || typeof value.handheld !== 'object' || Object.keys(value.handheld).some(name => !['amount', 'frequency'].includes(name))
            || typeof value.handheld.amount !== 'number' || !(value.handheld.amount > 0 && value.handheld.amount <= 2)
            || typeof value.handheld.frequency !== 'number' || !(value.handheld.frequency >= .1 && value.handheld.frequency <= 8))) throw new Error('잘못된 카메라 설정입니다.');
    if (value.particles !== undefined) {
        if (!Array.isArray(value.particles)) throw new Error('잘못된 파티클 목록입니다.');
        value.particles.forEach(checkAnimationParticle);
    }
    if (value.sounds !== undefined) {
        if (!Array.isArray(value.sounds)) throw new Error('잘못된 사운드 목록입니다.');
        value.sounds.forEach(checkAnimationSound);
    }
    const seen = new Set<string>();
    for (const track of value.tracks) {
        if (!track || !['object', 'group', 'bone', 'null'].includes(track.type) || !(track.type === 'group' ? groups : track.type === 'object' ? objects : rig).has(track.id)
            || seen.has(track.id) || !Array.isArray(track.keys) || !track.keys.length) throw new Error('잘못된 애니메이션 대상입니다.');
        seen.add(track.id);
        let previous = -1;
        for (const key of track.keys) {
            if (!key || !Number.isSafeInteger(key.tick) || key.tick <= previous || key.tick < 0) throw new Error('잘못된 키프레임 시간입니다.');
            previous = key.tick;
            if (key.channels !== undefined && (!Array.isArray(key.channels) || new Set(key.channels).size !== key.channels.length
                || key.channels.some(channel => !animationChannels.includes(channel)))) throw new Error('잘못된 애니메이션 채널입니다.');
            for (const field of ['values', 'pre', 'curves']) if (key[field] !== undefined) {
                const values = key[field];
                if (!values || typeof values !== 'object' || Array.isArray(values) || Object.entries(values).some(([channel, value]) =>
                    !animationChannels.includes(channel as AnimationChannel) || !keyHasChannel(key, channel as AnimationChannel)
                    || (field === 'curves' ? !validAnimationCurve(value) : !Array.isArray(value) || value.length !== 3 || value.some(component =>
                        typeof component === 'number' ? !Number.isFinite(component) || !Number.isFinite(Math.fround(component))
                            : typeof component !== 'string' || !compileMathExpression(component, ['time', 'tick', 't', 'value']))))) {
                    throw new Error('잘못된 애니메이션 채널 값 또는 수식입니다.');
                }
            }
            if (key.handles !== undefined && (!key.handles || typeof key.handles !== 'object' || Array.isArray(key.handles)
                || Object.entries(key.handles).some(([channel, value]) => !animationChannels.includes(channel as AnimationChannel)
                    || !keyHasChannel(key, channel as AnimationChannel) || !validKeyHandles(value)))) throw new Error('잘못된 키프레임 핸들입니다.');
            if (key.pivot !== undefined && key.pivot !== null && !vector(key.pivot, 3)) throw new Error('잘못된 키프레임 피벗입니다.');
            if (key.properties !== undefined) {
                const p = key.properties;
                if (!p || typeof p !== 'object' || Array.isArray(p) || typeof p.nbt !== 'string'
                    || Object.keys(p).some(name => !['nbt', 'brightness', 'name', 'displayType', 'options'].includes(name))
                    || track.type === 'bone' || track.type === 'null' || (track.type === 'group' ? Object.keys(p).some(name => name !== 'nbt')
                        : typeof p.name !== 'string' || !['block_display', 'item_display', 'text_display'].includes(p.displayType)
                            || p.brightness !== null && (!p.brightness || typeof p.brightness !== 'object'
                                || ['sky', 'block'].some(name => !Number.isInteger(p.brightness[name]) || p.brightness[name] < 0 || p.brightness[name] > 15)))
                    || p.options !== undefined && (p.displayType !== 'text_display' || !p.options || typeof p.options !== 'object' || Array.isArray(p.options))) {
                    throw new Error('잘못된 키프레임 개체 속성입니다.');
                }
            }
            if (key.texture !== undefined && (track.type !== 'object' || typeof key.texture !== 'string'
                || !/^(data:image\/png;base64,|https?:\/\/)/.test(key.texture))) throw new Error('잘못된 키프레임 텍스처입니다.');
            if (key.curve !== undefined && !validAnimationCurve(key.curve)) throw new Error('잘못된 키프레임 곡선입니다.');
            if (key.ik !== undefined && (typeof key.ik !== 'boolean' || track.type !== 'null')) throw new Error('잘못된 IK 키입니다.');
            if (key.disabled !== undefined && typeof key.disabled !== 'boolean') throw new Error('잘못된 키프레임 비활성 값입니다.');
            const t = key.transform;
            // Inverting affine transforms can leave roundoff in the homogeneous row.
            if (Array.isArray(t) ? !vector(t, 16) || t.slice(12).some((component, index) => Math.abs(component - (index === 3 ? 1 : 0)) > 1e-8)
                : !t || !vector(t.translation, 3) || !vector(t.scale, 3) || !quaternion(t.left_rotation) || !quaternion(t.right_rotation)) throw new Error('잘못된 키프레임 변형입니다.');
        }
    }
}

export function validateAnimation(value: any, objects: Set<string>, groups: Set<string>, rig = new Set<string>()): asserts value is AnimationData {
    if (!value || value.clips !== undefined && !Array.isArray(value.clips)) throw new Error('잘못된 애니메이션 목록입니다.');
    if (value.camera !== undefined && !objects.has(value.camera)) throw new Error('잘못된 애니메이션 카메라입니다.');
    if (value.ik !== undefined && (!Array.isArray(value.ik) || value.ik.some((entry: any) => !entry || !groups.has(entry.bone) || !groups.has(entry.target)
        || entry.bone === entry.target || !Number.isSafeInteger(entry.chain) || entry.chain < 1 || entry.chain > 64))) throw new Error('잘못된 IK 설정입니다.');
    const clips = animationClips(value);
    const ids = new Set<string>();
    for (const clip of clips) {
        if (clip !== value && (!clip || (clip as AnimationData).clips !== undefined)) throw new Error('잘못된 애니메이션 클립입니다.');
        validateAnimationClip(clip, objects, groups, rig);
        const id = clip.id ?? 'default';
        if (ids.has(id)) throw new Error('중복된 애니메이션 ID입니다.');
        ids.add(id);
    }
    if (value.activeClip !== undefined && !ids.has(value.activeClip)
        || clips.some(clip => clip.layers !== undefined && (!Array.isArray(clip.layers) || new Set(clip.layers).size !== clip.layers.length
            || clip.layers.some(id => !ids.has(id))))) throw new Error('잘못된 애니메이션 재생 참조입니다.');
    for (const clip of clips) {
        if (clip.layerTimings === undefined) continue;
        if (!Array.isArray(clip.layerTimings)) throw new Error('잘못된 동작 배치입니다.');
        const seen = new Set<string>();
        for (const timing of clip.layerTimings) {
            if (!timing || !ids.has(timing.id) || seen.has(timing.id) || !Array.isArray(timing.starts)
                || timing.starts.some((tick, index) => !Number.isSafeInteger(tick) || tick < 0 || index > 0 && tick <= timing.starts[index - 1])
                || timing.interval !== undefined && (!Number.isSafeInteger(timing.interval) || timing.interval < 1 || !timing.starts.length)
                || timing.ends !== undefined && (timing.interval === undefined || !Array.isArray(timing.ends)
                    || timing.ends.length < timing.starts.length - 1 || timing.ends.length > timing.starts.length
                    || timing.ends.some((tick, index) => !Number.isSafeInteger(tick) || tick < timing.starts[index] || tick >= (timing.starts[index + 1] ?? Infinity)))) {
                throw new Error('동작 시점은 중복 없는 0 이상의 정수, 반복 간격은 1 이상의 정수, 반복 구간 끝은 시작 이상이며 다음 구간 전이어야 합니다.');
            }
            seen.add(timing.id);
        }
    }
}
