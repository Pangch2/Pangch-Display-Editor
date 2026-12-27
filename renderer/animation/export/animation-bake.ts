import { Box3, MathUtils, Matrix3, Matrix4, Quaternion, Vector3, Vector4, type Group } from 'three/webgpu';
import { activeAnimation, animationClips, animationLoopPeriod, animationTimelineEnd, minecraftTransformParts, sampleTrack, ticksPerSecond, transformMatrix, type AnimationClip, type AnimationEventPlacement, type AnimationParticle, type AnimationSound, type AnimationTransform } from '../animation-data';
import type { DisplayTransformParts } from '../display-transformation';
import { animationCameraPose, animationEventPlacementAt, animationProjectData, animationSession, previewAnimation, selectAnimationClip, setAnimationEnabled, setAnimationPoseFilter } from '../animation-state';
import { animationCameraObject, gameViewAngles } from '../animation-camera';
import { flushProjectEdits } from '../../save/pending-edits';
import { generateSummonCommands, summonPassengerEntities, type Compound } from '../../export/summon-command';
import { quoteSnbt, snbtNumber, SnbtLiteral, stringifySnbt, type SnbtValue } from '../../export/snbt';
import { yieldPreview } from '../yield-preview';
import { animationParticleCommands } from '../animation-particles';
import { animationSoundCommands } from '../animation-sounds';

/**
 * What one passenger receives at one game tick.
 * m: merged into the entity, s: keys replaced whole, d: keys removed,
 * it: `item replace` argument, k + f: the entity type to become and its whole NBT.
 */
export type BakedEntry = { m?: Compound; s?: Compound; d?: Compound; it?: string; k?: string; f?: Compound };
/**
 * frames[game tick]: passenger index → entry. loopDelay: game ticks a loop waits after the last frame.
 * glides: the last frame is tick 0 of a loop's next run, moving on from the end; the clip goes on at tick 1, and frame 0 only starts the first run.
 */
/** commands: game tick → /particle and /playsound commands run at the root. */
/** camera: the animation camera's [x, y, z, yaw, pitch] from the root at each game tick (degrees, Minecraft yaw), when the project has one. */
export type BakedClip = { name: string; loopMode: 'once' | 'hold' | 'loop'; loopDelay: number; glides?: boolean; frames: Map<number, BakedEntry>[]; commands?: Map<number, string[]>;
    camera?: number[][] };

function clipCommands(clip: AnimationClip, placement: (event: AnimationParticle | AnimationSound, tick: number) => AnimationEventPlacement): Map<number, string[]> {
    const commands = animationParticleCommands(clip, placement);
    for (const [tick, lines] of animationSoundCommands(clip, sound => placement(sound, sound.tick).pos)) commands.set(tick, [...commands.get(tick) ?? [], ...lines]);
    return commands;
}
/** parts: the passenger indices that have entries, ascending. passengers: how many the root carries. heads: animated item displays that keep their item, by passenger index. */
export type BakedAnimation = { clips: BakedClip[]; parts: number[]; passengers?: number; heads?: Map<number, Compound> };

/** keys: the texts of the keys bakePart writes; texts: every key's text. box: the model's box where the transformation applies, when known. */
export type BakedSample = { id: string; signature: string; entity: Compound; transformation: SnbtValue; pose: string; matrix?: AnimationTransform;
    keys: Map<string, string>; texts: Map<string, string>; box?: Box3 };

// Matrix-element error below which a step counts as smooth, or as the same motion (blocks for translation).
const tolerance = 0.002;

/**
 * merge: a tick that continues the previous tick's motion (the same straight path) is not exported; without it every changed tick is.
 * quantize: poses are sent every this many game ticks and the game's interpolation carries the move between them. 1 is every tick.
 * preroll: a part about to move after a hold gets its held pose again one tick earlier, so the move starts from a settled pose.
 * It only applies with merge; without it every moving tick is sent anyway.
 * poseError: with merge, the update ticks of all parts are planned together, so that the writes go where an error would show most (sharedSteps).
 * Corners stay within twice this many blocks of their sampled pose, and a larger value gives fewer writes. 0 or unset keeps each part's own merged steps.
 * independent: with merge and no poseError, a part restarts only where its own motion changes, not wherever any part does.
 * Far fewer writes, but parts on longer moves can run ahead of restarted ones while the server lags.
 */
export type BakeQuality = { merge: boolean; preroll: boolean; quantize: number; poseError?: number; independent?: boolean };
export const bakeQualities = {
    performance: { merge: true, preroll: false, quantize: 2 },
    balanced: { merge: true, preroll: true, quantize: 1 },
    quality: { merge: false, preroll: false, quantize: 1 }
} satisfies Record<string, BakeQuality>;
const defaultQuality: BakeQuality = { merge: true, preroll: false, quantize: 1 };
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const removed = new SnbtLiteral('1b');
// The editor fits rotation and scale to a replacement model at its key, so a pose change with one of these is a jump.
const modelKeys = new Set(['item', 'block_state', 'item_display']);
const isCompound = (value: SnbtValue | undefined): value is Compound => !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof SnbtLiteral);

function numbers(value: SnbtValue | undefined, length: number): number[] | undefined {
    if (!Array.isArray(value) || value.length !== length) return undefined;
    if (value.every(entry => typeof entry === 'number')) return value.slice() as number[];
    const list = value.map(snbtNumber);
    return list?.every(entry => entry !== undefined) ? list as number[] : undefined;
}

function numericTransform(value: SnbtValue): AnimationTransform | undefined {
    if (Array.isArray(value)) return numbers(value, 16);
    if (!isCompound(value)) return undefined;
    const translation = numbers(value.translation, 3), left_rotation = numbers(value.left_rotation, 4);
    const scale = numbers(value.scale, 3), right_rotation = numbers(value.right_rotation, 4);
    return translation && left_rotation && scale && right_rotation ? { translation, left_rotation, scale, right_rotation } : undefined;
}

/** True when both write the same SNBT text, checked without writing it: numbers compare as the float32 they are written as. */
function sameSnbt(a: SnbtValue | undefined, b: SnbtValue | undefined): boolean {
    if (a === b) return true;
    if (typeof a === 'number') return typeof b === 'number' && Math.fround(a) === Math.fround(b);
    if (a instanceof SnbtLiteral) return b instanceof SnbtLiteral && a.literal === b.literal;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let index = 0; index < a.length; index++) if (a[index] !== b[index] && !sameSnbt(a[index], b[index])) return false;
        return true;
    }
    if (!isCompound(a) || !isCompound(b)) return false;
    const keys = Object.keys(a), others = Object.keys(b);
    if (keys.length !== others.length) return false;
    for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (key !== others[index] || a[key] !== b[key] && !sameSnbt(a[key], b[key])) return false;
    }
    return true;
}

const quotedKeys = new Map<string, string>();

export function bakeSample(entity: Compound, previous: BakedSample | undefined, floats: Map<number, string>, box?: Box3): BakedSample {
    if (previous && sameSnbt(entity, previous.entity)) return previous;
    // An unchanged value keeps the previous sample's text.
    const texts = new Map<string, string>();
    for (const [key, value] of Object.entries(entity)) {
        const oldText = previous?.texts.get(key);
        texts.set(key, oldText !== undefined && sameSnbt(value, previous!.entity[key]) ? oldText : stringifySnbt(value, floats));
    }
    // The signature is stringifySnbt(entity), put together from the key texts.
    // Interpolation belongs to the exporter: every NBT write to a display restarts it (Display.readAdditionalSaveData).
    const keys = new Map<string, string>(), fields: string[] = [];
    for (const [key, literal] of texts) {
        if (key !== 'id' && key !== 'transformation' && key !== 'interpolation_duration' && key !== 'start_interpolation') keys.set(key, literal);
        let quoted = quotedKeys.get(key);
        if (quoted === undefined) quotedKeys.set(key, quoted = quoteSnbt(key, true) + ':');
        fields.push(quoted + literal);
    }
    const signature = '{' + fields.join(',') + '}';
    if (previous?.signature === signature) return previous;
    const { id, transformation = identity } = entity;
    return { id: String(id), signature, entity, transformation, pose: texts.get('transformation') ?? stringifySnbt(transformation, floats),
        matrix: numericTransform(transformation), keys, texts, box };
}

function setKey(entry: BakedEntry, key: string, sample: BakedSample): void {
    const value = sample.entity[key];
    if (value === undefined) (entry.d ??= {})[key] = removed;
    else if (key === 'item' && sample.id === 'item_display') entry.it = itemArgument(value);
    // A merge keeps the old compound's other keys (block state properties, item components), so compounds are replaced.
    else if (isCompound(value)) (entry.s ??= {})[key] = value;
    else (entry.m ??= {})[key] = value;
}

function itemArgument(item: SnbtValue): string {
    const { id, count, components } = item as Compound;
    const list = isCompound(components) ? Object.entries(components).map(([key, value]) => key.startsWith('!') ? key : `${key}=${stringifySnbt(value)}`) : [];
    return String(id) + (list.length ? `[${list.join(',')}]` : '') + (count === undefined ? '' : ` ${snbtNumber(count)}`);
}

function wholeEntity(sample: BakedSample): Compound {
    const { id: _id, ...nbt } = sample.entity;
    return { ...nbt, transformation: sample.transformation, interpolation_duration: 0 };
}

/**
 * The decomposition of `to` nearest `from`. L·S·R equals (L·Ta)(Ta·S·Tb)(Tb·R) for 180° turns Ta, Tb about one axis each,
 * and Ta·S·Tb only flips scale signs, so every variant shows the same matrix while the game interpolates between parts.
 */
function continuousParts(from?: AnimationTransform, to?: AnimationTransform): DisplayTransformParts | undefined {
    if (!from || !to) return undefined;
    const previous = minecraftTransformParts(from), next = minecraftTransformParts(to);
    const turn = (axis: number) => new Quaternion(axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0, axis < 0 ? 1 : 0);
    const distance = (a: number[], b: Quaternion) => 1 - Math.abs(new Quaternion().fromArray(a).dot(b));
    let best: DisplayTransformParts | undefined, score = Infinity;
    for (const a of [-1, 0, 1, 2]) for (const b of [-1, 0, 1, 2]) {
        const left = new Quaternion().fromArray(next.left_rotation).multiply(turn(a)), right = turn(b).multiply(new Quaternion().fromArray(next.right_rotation));
        const scale = next.scale.map((value, axis) => value * (a < 0 || a === axis ? 1 : -1) * (b < 0 || b === axis ? 1 : -1));
        const value = distance(previous.left_rotation, left) + distance(previous.right_rotation, right)
            + scale.reduce((sum, entry, axis) => sum + (entry - previous.scale[axis]) ** 2, 0);
        if (value < score) { score = value; best = { translation: next.translation, left_rotation: left.toArray(), scale, right_rotation: right.toArray() }; }
    }
    return best;
}

/**
 * One passenger's entries for one clip, keyed by game tick. `ticks[i]` is the game tick of `samples[i]`.
 * `breaks`: sample indices where a move must start a new interpolation even when one segment would fit.
 */
export function bakePart(samples: BakedSample[], ticks: number[], dirtyKeys: string[], swaps: boolean, breaks?: Set<number>,
    quality: BakeQuality = defaultQuality): Map<number, BakedEntry> {
    return bakePrepared(preparePart(samples, ticks, dirtyKeys, swaps), breaks, quality).entries;
}

export type PreparedPart = { samples: BakedSample[]; ticks: number[]; snap: boolean[]; forced: boolean[]; base: Map<number, BakedEntry>;
    linear: (from: number, to: number) => boolean; matrices: (number[] | undefined)[] };
export type BakeStep = { index: number; to: number; snap?: boolean };

/** The part of bakePart that does not depend on breaks or quality, so the restart passes of bakeAnimation share it. */
export function preparePart(samples: BakedSample[], ticks: number[], dirtyKeys: string[], swaps: boolean): PreparedPart {
    const entries = new Map<number, BakedEntry>();
    const entry = (index: number) => {
        let value = entries.get(ticks[index]);
        if (!value) entries.set(ticks[index], value = {});
        return value;
    };
    samples = samples.slice(); // Flipped steps are re-expressed below without touching the caller's samples.
    const last = samples.length - 1;
    // snap: the pose is set at once. forced: NBT is written, so the transformation must be sent again in that tick.
    const snap = [true], forced = [false];
    // Tick 0 sets everything any clip changes, so a clip can start from wherever another one stopped.
    const first = entry(0);
    for (const key of dirtyKeys) setKey(first, key, samples[0]);
    if (swaps) { first.k = samples[0].id; first.f = wholeEntity(samples[0]); }
    for (let index = 1; index <= last; index++) {
        const previous = samples[index - 1], current = samples[index];
        snap[index] = forced[index] = false;
        if (current === previous) continue;
        if (current.id !== previous.id) {
            const target = entry(index);
            target.k = current.id; target.f = wholeEntity(current);
            snap[index] = true;
            continue;
        }
        const changed = [...new Set([...previous.keys.keys(), ...current.keys.keys()])].filter(key => previous.keys.get(key) !== current.keys.get(key));
        if (!changed.length) continue;
        const target = entry(index);
        for (const key of changed) setKey(target, key, current);
        snap[index] = current.pose !== previous.pose && changed.some(key => modelKeys.has(key));
        forced[index] = !snap[index] && !!(target.m || target.s || target.d);
    }
    // A flattened axis or a flipped decomposition (left rotation 180° + two scale signs) makes the decomposed parts jump
    // between ticks whose matrices are close, so the game's slerp spins the display in between. Such a step is sent as the
    // equal parts form nearest the previous pose (a scale passing through 0 stays a scale); if that still jumps, it snaps.
    const shown = new Map<BakedSample, number[]>();
    const elementsOf = (sample: BakedSample) => {
        let value = shown.get(sample);
        if (!value && sample.matrix) shown.set(sample, value = transformMatrix(sample.matrix).elements);
        return value;
    };
    const smooth = (from: number, to: number): boolean => {
        const a = samples[from].matrix, b = samples[to].matrix;
        if (!a || !b) return true;
        const start = elementsOf(samples[from])!, end = elementsOf(samples[to])!, middle = chord(a, b)(0.5);
        let change = 0, error = 0;
        for (let element = 0; element < 16; element++) {
            change = Math.max(change, Math.abs(end[element] - start[element]));
            error = Math.max(error, Math.abs(middle[element] - (start[element] + end[element]) / 2));
        }
        // A real turn of up to 180° per step stays within half the change.
        return error <= tolerance || error <= change / 2;
    };
    for (let index = 1; index <= last; index++) {
        if (snap[index] || samples[index].pose === samples[index - 1].pose || smooth(index - 1, index)) continue;
        const original = samples[index], parts = continuousParts(samples[index - 1].matrix, original.matrix);
        if (parts) samples[index] = { ...original, transformation: parts, pose: stringifySnbt(parts), matrix: parts };
        if (parts && smooth(index - 1, index)) continue;
        samples[index] = original;
        snap[index] = true; forced[index] = false;
    }
    const matrices = samples.map(elementsOf);
    // Display.createInterpolatedRenderState: the game interpolates the decomposed parts linearly, as two plain keys do here.
    const isLinear = (from: number, to: number): boolean => {
        const a = samples[from].matrix, b = samples[to].matrix;
        if (!a || !b) return false;
        let at: ((amount: number) => number[]) | undefined;
        for (let index = from + 1; index < to; index++) {
            const wanted = matrices[index];
            if (!wanted) return false;
            const amount = (ticks[index] - ticks[from]) / (ticks[to] - ticks[from]);
            const actual = amount > 0 && amount < 1 ? (at ??= chord(a, b))(amount) : sampleTrack([{ tick: 0, transform: a }, { tick: 1, transform: b }], amount).elements;
            for (let element = 0; element < 16; element++) if (Math.abs(actual[element] - wanted[element]) > tolerance) return false;
        }
        return true;
    };
    // The restart passes ask the same spans again.
    const known = new Map<number, boolean>();
    const linear = (from: number, to: number): boolean => {
        const span = from * samples.length + to;
        let value = known.get(span);
        if (value === undefined) known.set(span, value = isLinear(from, to));
        return value;
    };
    return { samples, ticks, snap, forced, base: entries, linear, matrices };
}

/** sampleTrack between two keys at 0 and 1, for 0 < amount < 1: the same lerps, slerps and compose, set up once per pair. */
export function chord(a: AnimationTransform, b: AnimationTransform): (amount: number) => number[] {
    const from = minecraftTransformParts(a), to = minecraftTransformParts(b);
    const translation = [new Vector3().fromArray(from.translation), new Vector3().fromArray(to.translation), new Vector3()];
    const scale = [new Vector3().fromArray(from.scale), new Vector3().fromArray(to.scale), new Vector3()];
    const left = [new Quaternion().fromArray(from.left_rotation), new Quaternion().fromArray(to.left_rotation), new Quaternion()];
    const right = [new Quaternion().fromArray(from.right_rotation), new Quaternion().fromArray(to.right_rotation), new Quaternion()];
    const matrix = new Matrix4(), rotation = new Matrix4();
    return amount => matrix.compose(translation[2].copy(translation[0]).lerp(translation[1], amount), left[2].copy(left[0]).slerp(left[1], amount),
        scale[2].copy(scale[0]).lerp(scale[1], amount)).multiply(rotation.makeRotationFromQuaternion(right[2].copy(right[0]).slerp(right[1], amount))).elements;
}

/** The entries of a prepared part for these breaks, and where its steps start: a new break at a step start changes nothing. */
function bakePrepared({ samples, ticks, snap, forced, base, linear }: PreparedPart, breaks: Set<number> | undefined,
    quality: BakeQuality, shared?: BakeStep[]): { entries: Map<number, BakedEntry>; starts: number[] } {
    const entries = new Map<number, BakedEntry>();
    // Sends below add to `m`, so each bake gets its own.
    for (const [tick, value] of base) entries.set(tick, value.m ? { ...value, m: { ...value.m } } : { ...value });
    const entry = (index: number) => {
        let value = entries.get(ticks[index]);
        if (!value) entries.set(ticks[index], value = {});
        return value;
    };
    const last = samples.length - 1;
    let pose = '';
    const send = (index: number, to: number) => {
        const target = samples[to];
        // A forced write restarts the client's interpolation clock (start_interpolation is not saved), replaying the last move
        // unless interpolation_duration 0 is sent with it, even when the pose is unchanged.
        if (target.pose === pose && !forced[index]) return;
        Object.assign(entry(index).m ??= {}, { transformation: target.transformation,
            interpolation_duration: target.pose === pose ? 0 : ticks[to] - ticks[index] });
        pose = target.pose;
    };
    // Steps: from `index` the part interpolates to the pose of `to`; a snap step sets its pose at once.
    const steps = shared ?? [];
    if (!shared) for (let index = 0; index <= last;) {
        if (snap[index]) {
            steps.push({ index, to: index, snap: true });
            if (++index > last || snap[index]) continue;
        }
        let limit = index;
        while (limit < last && !snap[limit + 1]) if (forced[++limit] || breaks?.has(limit)) break;
        let to = index;
        while (to < limit && samples[to + 1].pose === samples[index].pose) to++;
        if (to === index && limit > index) {
            to++;
            // Same motion: a tick continuing the previous tick's straight path adds nothing.
            while (quality.merge && to < limit && linear(index, to + 1)) to++;
        }
        steps.push({ index, to });
        index = to === index ? index + 1 : to;
    }
    steps.forEach(({ index, to, snap: snapped }) => {
        if (snapped) {
            // A new entity is summoned with its pose; anything else is set here and moves on from the next tick.
            if (index && samples[index].id !== samples[index - 1].id) pose = samples[index].pose;
            else { pose = ''; send(index, index); }
            return;
        }
        // Each step ends where the next starts. The client starts an update from the last rendered frame (Display.lastProgress),
        // so a move aimed past the next update trails parts that are not, by up to half a tick of motion at 60 fps.
        send(index, to);
        const held = samples[index].pose;
        if (quality.merge && quality.preroll && index >= 2 && samples[to].pose !== held && samples[index - 1].pose === held && samples[index - 2].pose === held) {
            const before = entry(index - 1);
            // An entry there already writes NBT, which sends the transformation with it.
            if (!before.m?.transformation) Object.assign(before.m ??= {}, { transformation: samples[index].transformation, interpolation_duration: 0 });
        }
    });
    return { entries, starts: steps.map(step => step.index) };
}

const blockBox = new Box3(new Vector3(0, 0, 0), new Vector3(1, 1, 1)), itemBox = new Box3(new Vector3(-.5, -.5, -.5), new Vector3(.5, .5, .5));
// A display's box in its own space: its model's (a player head is half a block), else a block, a one-block item or a text line.
function cornerRange({ id, entity, box }: BakedSample): Box3 {
    if (box) return box;
    if (id.endsWith('block_display')) return blockBox;
    if (!id.endsWith('text_display')) return itemBox;
    // A text line is at most line_width pixels of 1/40 block, centered on the origin.
    const half = (snbtNumber(entity.line_width) ?? 200) / 80;
    return new Box3(new Vector3(-half, -half, -half), new Vector3(half, half, half));
}

/** True when every corner of the box stays within `limit` blocks between two column-major matrices. */
function cornersWithin(a: ArrayLike<number>, b: ArrayLike<number>, { min, max }: Box3, limit: number): boolean {
    for (let corner = 0; corner < 8; corner++) {
        const x = corner & 1 ? max.x : min.x, y = corner & 2 ? max.y : min.y, z = corner & 4 ? max.z : min.z;
        const dx = (a[0] - b[0]) * x + (a[4] - b[4]) * y + (a[8] - b[8]) * z + a[12] - b[12];
        const dy = (a[1] - b[1]) * x + (a[5] - b[5]) * y + (a[9] - b[9]) * z + a[13] - b[13];
        const dz = (a[2] - b[2]) * x + (a[6] - b[6]) * y + (a[10] - b[10]) * z + a[14] - b[14];
        if (dx * dx + dy * dy + dz * dz > limit * limit) return false;
    }
    return true;
}

type PlacedBox = { matrix: Matrix4; inverse: Matrix4; box: Box3; center: Vector3; edges: Vector3[]; normals: Vector3[]; scale: number[]; radius: number };

/** A display's box at one sample: its center, its three half edges, the way its faces look, its scale and the radius of a sphere around it. */
function placedBox(elements: number[], box: Box3): PlacedBox {
    const matrix = new Matrix4().fromArray(elements), upright = new Matrix3().getNormalMatrix(matrix), axes = [0, 1, 2], size = box.getSize(new Vector3()).toArray();
    const columns = axes.map(axis => new Vector3().setFromMatrixColumn(matrix, axis)), edges = columns.map((column, axis) => column.clone().multiplyScalar(size[axis] / 2));
    return { matrix, inverse: matrix.clone().invert(), box, center: box.getCenter(new Vector3()).applyMatrix4(matrix), edges, scale: columns.map(column => column.length()),
        normals: axes.map(axis => new Vector3().setFromMatrix3Column(upright, axis).normalize()), radius: edges.reduce((sum, edge) => sum + edge.length(), 0) };
}

/** Blocks between two placed boxes on the axis across two of their edges that parts them most: below 0 when they overlap, Infinity past `reach`. */
function boxGap(a: PlacedBox, b: PlacedBox, reach: number): number {
    const edges = [...a.edges, ...b.edges], apart = a.center.clone().sub(b.center), axis = new Vector3();
    let gap = -Infinity;
    for (let first = 0; first < 5; first++) for (let second = first + 1; second < 6; second++) {
        const length = axis.crossVectors(edges[first], edges[second]).length();
        // Parallel edges span no axis.
        if (length < 1e-9) continue;
        gap = Math.max(gap, (Math.abs(apart.dot(axis)) - edges.reduce((sum, edge) => sum + Math.abs(edge.dot(axis)), 0)) / length);
        if (gap > reach) return Infinity;
    }
    return gap;
}

/** A box, moved by `matrix`, as four [x, y, z, w]: its center (w 1) and its half edges (w 0). */
function boxFrame({ min, max }: Box3, matrix = new Matrix4()): number[] {
    const [x, y, z] = max.clone().sub(min).divideScalar(2).toArray();
    return [[min.x + x, min.y + y, min.z + z, 1], [x, 0, 0, 0], [0, y, 0, 0], [0, 0, z, 0]].flatMap(point => new Vector4().fromArray(point).applyMatrix4(matrix).toArray());
}

// How far a shown pose strays from the sampled one: the first three rows of shown - sampled. It moves the points of a frame by their products.
function strayOf(shown: ArrayLike<number> | undefined, sampled: ArrayLike<number> | undefined, stray: Float64Array): Float64Array {
    if (!shown || !sampled) return stray.fill(0);
    for (let row = 0; row < 3; row++) for (let column = 0; column < 4; column++) stray[row * 4 + column] = shown[column * 4 + row] - sampled[column * 4 + row];
    return stray;
}

/** Adds a frame to a form: the upper half of the symmetric 4×4 that strayError sums up a stray with. */
function addFrame(form: Float64Array, frame: number[], weight = 1): Float64Array {
    for (let point = 0; point < 16; point += 4) for (let row = 0, entry = 0; row < 4; row++) for (let column = row; column < 4; column++) {
        form[entry++] += weight * frame[point + row] * frame[point + column];
    }
    return form;
}

/** Mean squared distance a stray moves the corners of the boxes in a form by, times their weights: the same few products however many they are. */
function strayError(form: Float64Array, stray: Float64Array): number {
    let sum = 0;
    for (let row = 0; row < 12; row += 4) {
        const x = stray[row], y = stray[row + 1], z = stray[row + 2], w = stray[row + 3];
        sum += x * (form[0] * x + 2 * (form[1] * y + form[2] * z + form[3] * w)) + y * (form[4] * y + 2 * (form[5] * z + form[6] * w)) + z * (form[7] * z + 2 * form[8] * w) + form[9] * w * w;
    }
    return sum;
}

/** A part another one meets: the region where they do, as a frame in each part's own space. Still displays are numbered after the parts. */
type Meeting = { other: number; own: number[]; theirs: number[]; weight: number; layers: Layer[] };

/**
 * A face lying `depth` blocks in front of another part's face that looks the same way, as an eyelid lies on a face: pushed in further, it is covered.
 * own, theirs: the corners of the area they share, in each part's own space. front: the part itself is the one in front.
 * axis, sign: the axis of the front part they look along (1) or against (-1). depth: where the area is thinnest, 0 when the faces cross in it.
 * weight: grows from 0 to 1 over the first 0.0001 blocks past faceDepth, from 0.8° to 0.6° between the faces and from 20% to 10% between the area's
 * thinnest and deepest corner, so rounding never decides whether a layer counts and the preview plans what the export does.
 */
type Layer = { front: boolean; own: number[]; theirs: number[]; axis: number; sign: number; depth: number; weight: number };

// Blocks between two faces: closer ones flicker in the game anyway, and up to thinLayer apart hardly any error is small enough to keep them in order.
const faceDepth = 1e-4, thinLayer = 0.003;

/** The layers of two placed boxes up to `deepest` blocks apart, for the first one. */
function findLayers(one: PlacedBox, two: PlacedBox, deepest: number): Layer[] {
    const layers: Layer[] = [], toTwo = two.inverse.clone().multiply(one.matrix), seen = two.box.clone().applyMatrix4(one.inverse.clone().multiply(two.matrix));
    for (let axis = 0; axis < 3; axis++) for (let other = 0; other < 3; other++) {
        const along = one.normals[axis].dot(two.normals[other]);
        if (Math.abs(along) < .9999) continue;
        // The other box as this one sees it, cut to this one's faces.
        const across = [0, 1, 2].filter(side => side !== axis), low = across.map(side => Math.max(seen.min.getComponent(side), one.box.min.getComponent(side)));
        const high = across.map(side => Math.min(seen.max.getComponent(side), one.box.max.getComponent(side)));
        if (across.some((side, index) => (high[index] - low[index]) * one.scale[side] < .003)) continue;
        for (const sign of [-1, 1]) {
            const own = [0, 1, 2, 3].map(corner => new Vector3().setComponent(axis, (sign > 0 ? one.box.max : one.box.min).getComponent(axis))
                .setComponent(across[0], (corner & 1 ? high : low)[0]).setComponent(across[1], (corner & 2 ? high : low)[1]));
            const theirs = own.map(point => point.clone().applyMatrix4(toTwo)), plane = (sign * along > 0 ? two.box.max : two.box.min).getComponent(other);
            // Strands of hair that sway apart lean through each other: in front at one corner and behind at the next, they have no order to keep.
            const gaps = own.map((point, corner) => point.clone().applyMatrix4(one.matrix).sub(theirs[corner].clone().setComponent(other, plane).applyMatrix4(two.matrix)).dot(one.normals[axis]) * sign);
            const front = gaps.reduce((sum, gap) => sum + gap) > 0, depths = gaps.map(gap => front ? gap : -gap), depth = Math.max(0, Math.min(...depths));
            if (depth > deepest) continue;
            layers.push({ front, own: own.flatMap(point => point.toArray()), theirs: theirs.flatMap(point => point.toArray()),
                axis: front ? axis : other, sign: front ? sign : sign * Math.sign(along), depth,
                weight: Math.min(1, (Math.abs(along) - .9999) * 2e4) * Math.max(0, Math.min(1, depth / faceDepth - 1))
                    * Math.max(0, Math.min(1, 2 - (Math.max(...depths) - depth) / (2e-5 + .1 * depth))) });
        }
    }
    return layers;
}

/** The meetings of every part at every sample: boxes that overlap or are less than `reach` blocks apart, which counts less the wider the gap is. And the way every part's faces look. */
async function findMeetings(prepared: PreparedPart[], still: BakedSample[], reach: number, pause: () => Promise<void>): Promise<{ meetings: Meeting[][][]; normals: number[][][] }> {
    const meetings = prepared.map(({ samples }) => samples.map((): Meeting[] => [])), normals: number[][][] = [];
    const stillBoxes = still.map(sample => sample.matrix && placedBox(transformMatrix(sample.matrix).elements, cornerRange(sample)));
    // Parts of one limb keep their place to each other, so a pair is measured again only once that changes.
    const pairs = new Map<number, { relative: Matrix4; boxes: Box3[]; sides?: Meeting[] }>(), relative = new Matrix4();
    for (let sample = 0; sample < prepared[0].samples.length; sample++) {
        const boxes = [...prepared.map(({ samples, matrices }) => matrices[sample] && placedBox(matrices[sample], cornerRange(samples[sample]))), ...stillBoxes];
        normals.push(boxes.map(box => box ? box.normals.flatMap(normal => normal.toArray()) : []));
        for (let a = 0; a < prepared.length; a++) {
            const one = boxes[a];
            for (let b = a + 1; one && b < boxes.length; b++) {
                const two = boxes[b];
                if (!two || one.center.distanceTo(two.center) > one.radius + two.radius + reach) continue;
                relative.multiplyMatrices(one.inverse, two.matrix);
                let pair = pairs.get(a * boxes.length + b);
                if (!pair || !pair.boxes[0].equals(one.box) || !pair.boxes[1].equals(two.box) || pair.relative.elements.some((value, index) => index % 4 < 3 && Math.abs(value - relative.elements[index]) * one.scale[index % 4] > 5e-5)) {
                    pairs.set(a * boxes.length + b, pair = { relative: relative.clone(), boxes: [one.box, two.box] });
                    const gap = boxGap(one, two, reach);
                    if (gap < reach) {
                        // The larger box as the smaller one sees it, cut to the smaller one.
                        const [small, large] = one.radius > two.radius ? [two, one] : [one, two], region = large.box.clone().applyMatrix4(small.inverse.clone().multiply(large.matrix));
                        for (const corner of [region.min, region.max]) corner.clamp(small.box.min, small.box.max);
                        const frames = [boxFrame(region), boxFrame(region, large.inverse.clone().multiply(small.matrix))], weight = (1 - Math.max(0, gap) / reach) ** 2;
                        if (small === two) frames.reverse();
                        const layers = findLayers(one, two, 4 * reach);
                        pair.sides = [{ other: b, own: frames[0], theirs: frames[1], weight, layers }, { other: a, own: frames[1], theirs: frames[0], weight,
                            layers: layers.map(layer => ({ ...layer, front: !layer.front, own: layer.theirs, theirs: layer.own })) }];
                    }
                }
                if (!pair.sides) continue;
                meetings[a][sample].push(pair.sides[0]);
                if (b < prepared.length) meetings[b][sample].push(pair.sides[1]);
            }
        }
        await pause();
    }
    return { meetings, normals };
}

/** The parts, those together that lie on each other in thin layers and never move against each other. */
function layerUnits(prepared: PreparedPart[], meetings: Meeting[][][]): number[][] {
    const units = prepared.map((_, position) => [position]);
    for (const [position, lists] of meetings.entries()) for (const meeting of lists[0]) {
        const { other, layers } = meeting;
        if (other < position || other >= prepared.length || units[other] === units[position] || !layers.some(({ depth }) => depth < thinLayer)) continue;
        // findMeetings keeps a meeting until the two parts move against each other. A swapped model snaps alone.
        if (!lists.every(list => list.includes(meeting)) || [position, other].some(part => prepared[part].snap.includes(true, 1))) continue;
        units[position].push(...units[other]);
        for (const part of units[other]) units[part] = units[position];
    }
    // The small ones follow the large ones.
    return [...new Set(units)].sort((a, b) => b.length - a.length);
}

/** A sample moved along with another part that strays: its pose keeps its place on that part, at `base`, as it is shown. */
function carrySample(sample: BakedSample, base: number[], stray: Float64Array): BakedSample {
    const sampled = new Matrix4().fromArray(base), shown = sampled.clone();
    if (!sample.matrix || Math.abs(sampled.determinant()) < 1e-12 || stray.every(value => Math.abs(value) < 1e-6)) return sample;
    for (let row = 0; row < 3; row++) for (let column = 0; column < 4; column++) shown.elements[column * 4 + row] += stray[row * 4 + column];
    const moved = shown.multiply(sampled.invert()), turn = new Quaternion().setFromRotationMatrix(new Matrix4().extractRotation(moved)), parts = minecraftTransformParts(sample.matrix);
    const matrix = { ...parts, translation: new Vector3().fromArray(parts.translation).applyMatrix4(moved).toArray(), left_rotation: turn.multiply(new Quaternion().fromArray(parts.left_rotation)).normalize().toArray() };
    return { ...sample, transformation: matrix, pose: stringifySnbt(matrix), matrix };
}

/** The cheapest way found to show the sample `shown` at some sample: from the sample `from`, where `before` was shown, with these steps. */
type Plan = { cost: number; from: number; before: number; steps: BakeStep[] };

/**
 * When each part is written, so that the writes left are the ones that spare the most visible error. What shows is a part speeding up, slowing
 * down or turning unlike its samples (the squared error of its corners' motion in every tick, so one hard jolt counts more than many faint ones)
 * and parts that meet slipping along or sinking into each other (the squared distance they move apart by). A write costs a few times the
 * square of `limit` (blocks): where an error would show the moves get short, and where nobody would see it they get long.
 * A part's corners never stray past twice the limit, a part rests only within half of it, and the last sample is shown exactly.
 * Every part's cheapest chain of moves and rests is a shortest path over the samples. What two parts do where they meet depends on both, so
 * the parts are planned in turn, each against what the others last did, which also lets parts of one limb stray together.
 * Thin layers (an eyelid 0.0007 blocks in front of a face) would sink out of sight at any useful limit, so they keep their order instead:
 * parts that never move against each other share their writes, and a move ends before a layer of theirs sinks. A layer that does move on
 * another part, planned first, is aimed at where that part is shown, and every tick it is covered in costs as much as an error of the limit.
 * That changes the samples of `prepared`: they are the poses to write. `still`: displays that never move, which the parts can sink into as well.
 */
export async function sharedSteps(prepared: PreparedPart[], limit: number, pause: () => Promise<void>, still: BakedSample[] = []): Promise<BakeStep[][]> {
    const { ticks } = prepared[0], last = ticks.length - 1, price = 1.1 * limit ** 2;
    const spans = ticks.map((tick, index) => index ? tick - ticks[index - 1] : 1), { meetings, normals } = await findMeetings(prepared, still, limit, pause);
    const originals = prepared.map(({ samples, matrices }) => ({ samples, matrices })), units = layerUnits(prepared, meetings), unitOf: number[][] = [];
    for (const unit of units) for (const position of unit) unitOf[position] = unit;
    // What the parts planned so far show, and how many parts write at every sample.
    const strays = prepared.map(() => ticks.map(() => new Float64Array(12))), steps: BakeStep[][] = [], writers = ticks.map(() => 0), change = new Float64Array(12);
    /** The part of a larger, planned unit that the unit lies on most as a layer, if it lies on one at every sample. */
    const carrierOf = (unit: number[]): number | undefined => {
        const counts = new Map<number, number>(), layered = new Set<number>();
        for (const position of unit) meetings[position].forEach((list, sample) => list.forEach(({ other, layers }) => {
            if (!steps[other] || unitOf[other].length <= unit.length || !layers.some(({ weight }) => weight)) return;
            layered.add(sample);
            counts.set(other, (counts.get(other) ?? 0) + 1);
        }));
        if (layered.size <= last || unit.some(position => prepared[position].snap.includes(true, 1))) return undefined;
        const [carrier] = [...counts].reduce((best, next) => next[1] > best[1] ? next : best);
        return prepared[carrier].snap.includes(true, 1) ? undefined : carrier;
    };
    const plan = (unit: number[]): BakeStep[] => {
        for (const { index } of steps[unit[0]] ?? []) writers[index] -= unit.length;
        const carrier = carrierOf(unit);
        const members = unit.map(position => {
            const { matrices } = originals[position], { forced } = prepared[position], boxes = originals[position].samples.map(cornerRange);
            // Aimed at its sampled pose between two writes of its carrier, a layer would sink. Sample 1 still shows sample 0 and is no aim, except of a loop's next run (glideOn), which is exact.
            const samples = originals[position].samples.map((sample, index) => carrier === undefined || index < 2 ? sample : carrySample(sample, originals[carrier].matrices[index]!, strays[carrier][index]));
            const targets = samples.map((sample, index) => sample === originals[position].samples[index] ? matrices[index] : transformMatrix(sample.matrix!).elements);
            Object.assign(prepared[position], { samples, matrices: targets });
            // Every meeting of a sample in one form, with the pull of the other parts' strays on it.
            const pulls = meetings[position].map((list, sample) => {
                const form = new Float64Array(10), pull = new Float64Array(12);
                let fixed = 0, any = false;
                for (const { other, own, theirs, weight } of list) {
                    if (unit.includes(other)) continue;
                    any = true;
                    addFrame(form, own, weight);
                    if (other >= prepared.length) continue;
                    const those = strays[other][sample];
                    for (let point = 0; point < 16; point += 4) for (let row = 0; row < 12; row += 4) {
                        const moved = those[row] * theirs[point] + those[row + 1] * theirs[point + 1] + those[row + 2] * theirs[point + 2] + those[row + 3] * theirs[point + 3];
                        fixed += weight * moved * moved;
                        for (let column = 0; column < 4; column++) pull[row + column] += 2 * weight * moved * own[point + column];
                    }
                }
                return any ? { form, pull, fixed } : undefined;
            });
            // How far each point of a layer sinks at a sample: 12 factors for the part's own stray, then what the other part's stray adds.
            const thin = meetings[position].map((list, sample) => list.flatMap(({ other, layers }) => unit.includes(other) || other < prepared.length && !steps[other] ? [] : layers.filter(({ weight }) => weight).map(layer => {
                const front = layer.front ? position : other, normal = normals[sample][front], those = other < prepared.length ? strays[other][sample] : undefined, rows: number[] = [];
                for (let point = 0; point < 12; point += 3) {
                    let theirs = 0;
                    for (let row = 0; row < 3; row++) {
                        const factor = (layer.front ? -1 : 1) * layer.sign * normal[layer.axis * 3 + row];
                        rows.push(factor * layer.own[point], factor * layer.own[point + 1], factor * layer.own[point + 2], factor);
                        if (those) theirs -= factor * (those[row * 4] * layer.theirs[point] + those[row * 4 + 1] * layer.theirs[point + 1] + those[row * 4 + 2] * layer.theirs[point + 2] + those[row * 4 + 3]);
                    }
                    rows.push(theirs);
                }
                return { rows, depth: layer.depth, weight: layer.weight };
            })));
            return { position, samples, matrices, targets, forced, boxes, pulls, thin, poses: samples.map(({ matrix }) => matrix && minecraftTransformParts(matrix)),
                forms: boxes.map(box => addFrame(new Float64Array(10), boxFrame(box))), stray: new Float64Array(12), previous: new Float64Array(12) };
        });
        type Member = typeof members[number];
        const { snap } = prepared[unit[0]], forced = ticks.map((_, index) => members.some(member => member.forced[index]));
        /** How many of its layers are covered then: from half their depth on in part, from all of it on fully. */
        const covered = ({ thin, stray }: Member, sample: number) => {
            let sum = 0;
            for (const { rows, depth, weight } of thin[sample]) {
                let sunk = -Infinity;
                for (let at = 0; at < 52; at += 13) {
                    let point = rows[at + 12];
                    for (let entry = 0; entry < 12; entry++) point += rows[at + entry] * stray[entry];
                    sunk = Math.max(sunk, point);
                }
                sum += weight * Math.min(1, Math.max(0, sunk / depth * 2 - 1));
            }
            return sum;
        };
        /** What shows in the tick up to `sample` when the part strays by `stray` there and strayed by `previous` a sample earlier. */
        const visible = ({ forms, pulls, previous, stray }: Member, sample: number) => {
            for (let entry = 0; entry < 12; entry++) change[entry] = stray[entry] - previous[entry];
            const motion = strayError(forms[sample], change) / spans[sample], meeting = pulls[sample];
            if (!meeting) return motion;
            let apart = meeting.fixed + strayError(meeting.form, stray);
            for (let entry = 0; entry < 12; entry++) apart -= meeting.pull[entry] * stray[entry];
            return motion + Math.max(0, apart) * spans[sample];
        };
        const strayAt = new Map(members.map(({ position, stray }) => [position, stray]));
        const inner = unit.flatMap(position => meetings[position][0].flatMap(({ other, layers }) => unit.includes(other) ? layers.filter(({ front, depth }) => front && depth >= faceDepth).map(layer => ({
            ...layer, face: strayAt.get(position)!, back: strayAt.get(other)!, normals: normals.map(sample => sample[position].slice(layer.axis * 3, layer.axis * 3 + 3).map(value => value * layer.sign)) })) : []));
        /** True when the layers within the unit keep a tenth of their depth or more. */
        const ordered = (sample: number) => inner.every(({ face, back, own, theirs, normals, depth }) => {
            const normal = normals[sample];
            for (let point = 0; point < 12; point += 3) {
                let sunk = 0;
                for (let row = 0; row < 3; row++) sunk += normal[row] * (back[row * 4] * theirs[point] + back[row * 4 + 1] * theirs[point + 1] + back[row * 4 + 2] * theirs[point + 2] + back[row * 4 + 3]
                    - face[row * 4] * own[point] - face[row * 4 + 1] * own[point + 1] - face[row * 4 + 2] * own[point + 2] - face[row * 4 + 3]);
                if (sunk > .9 * depth) return false;
            }
            return true;
        });
        // Samples in a row with one pose count as the first of them.
        const same = ticks.map((_, index) => index);
        for (let index = 1; index <= last; index++) if (!snap[index] && members.every(({ samples }) => samples[index].pose === samples[index - 1].pose)) same[index] = same[index - 1];
        const plans: Map<number, Plan>[] = ticks.map(() => new Map());
        const offer = (sample: number, shown: number, next: Plan) => {
            // Of equally good plans the first one stays: the preview's poses are rounded unlike the export's, and both have to pick the same.
            if (next.cost < (plans[sample].get(shown)?.cost ?? Infinity) - price / 1000) plans[sample].set(shown, next);
        };
        offer(0, 0, { cost: 0, from: -1, before: 0, steps: [{ index: 0, to: 0, snap: true }] });
        for (let from = 0; from < last; from++) {
            const next = from + 1, exact = plans[from].get(same[from])?.cost ?? Infinity;
            // A tick with writes also costs the data pack runs over all passengers, so a write is cheaper where many parts share its tick.
            const full = price * (1 + 4 * prepared.length / (prepared.length + 4 * writers[from])), most = 2 * full * unit.length;
            // Showing an older pose only pays while it is cheaper than the sampled one.
            const open = [...plans[from]].filter(([shown, { cost }]) => shown === same[from] || cost < exact).sort(([, a], [, b]) => a.cost - b.cost).slice(0, 4);
            for (const [before, { cost }] of open) {
                // A snap sets its pose at once (a swap fits it to the new model), so the old pose must not move toward it.
                if (snap[next]) {
                    offer(next, next, { cost, from, before, steps: [...forced[from] ? [{ index: from, to: from }] : [], { index: next, to: next, snap: true }] });
                    continue;
                }
                // A move resumes on the sample after a snap.
                if (snap[from]) { offer(next, before, { cost, from, before, steps: [] }); continue; }
                const unchanged = same[before] === same[next] || members.every(({ samples }) => samples[before].pose === samples[next].pose);
                if (!forced[from]) {
                    // A rest counts double: a slow part that stops and catches up shows more than one moving a little off.
                    if (unchanged || next < last && members.every(({ targets, boxes }) => targets[before] && targets[next] && cornersWithin(targets[before], targets[next], boxes[next], limit / 2))) {
                        let rest = 0;
                        for (const member of members) {
                            strayOf(member.targets[before], member.matrices[from], member.previous);
                            strayOf(member.targets[before], member.matrices[next], member.stray);
                            rest += 2 * visible(member, next) + covered(member, next) * limit ** 2;
                        }
                        offer(next, before, { cost: cost + rest, from, before, steps: [] });
                    }
                    if (unchanged) continue;
                }
                // shortcut: a move spans 40 samples at most, which bounds the search; raise it if long straight motion gets too many writes.
                for (let to = next; to <= Math.min(last, from + 40) && !snap[to]; to++) {
                    if (to > next && members.some(({ poses }) => !poses[before] || !poses[to])) break;
                    // A part keeping its pose is not written.
                    const write = full * members.reduce((sum, { samples, forced: own }) => sum + (!own[from] && samples[before].pose !== samples[to].pose ? 1 : 0), 0);
                    const room = (plans[to].get(same[to])?.cost ?? Infinity) - cost - write;
                    let spent = 0, near = true;
                    const along = members.map(({ poses }) => poses[before] && poses[to] && chord(poses[before], poses[to]));
                    for (const member of members) strayOf(member.targets[before], member.matrices[from], member.previous);
                    for (let sample = next; sample <= to && near && spent < room && spent <= most; sample++) {
                        const amount = (ticks[sample] - ticks[from]) / (ticks[to] - ticks[from]);
                        for (let index = 0; index < members.length && near; index++) {
                            const member = members[index], shown = sample < to ? along[index]!(amount) : member.targets[to];
                            strayOf(shown, member.matrices[sample], member.stray);
                            // Corners stray at most twice the root of the mean, so most poses need no closer look.
                            near = strayError(member.forms[sample], member.stray) <= limit ** 2 || !!shown && !!member.matrices[sample] && cornersWithin(shown, member.matrices[sample]!, member.boxes[sample], 2 * limit);
                            spent += visible(member, sample) + covered(member, sample) * limit ** 2;
                        }
                        near &&= sample === to || ordered(sample);
                        for (const { previous, stray } of members) previous.set(stray);
                    }
                    const fits = to === next || near && spent <= most;
                    if (fits && spent < room) offer(to, same[to], { cost: cost + write + spent, from, before, steps: [{ index: from, to }] });
                    // A longer move only strays more. A forced write ends the move.
                    if (!fits || forced[to]) break;
                }
            }
        }
        const chain: BakeStep[] = forced[last] && !snap[last] ? [{ index: last, to: last }] : [];
        let sample = last, step = [...plans[last].values()].reduce((best, other) => other.cost < best.cost ? other : best);
        while (sample > 0) {
            const { from, before } = step, move = step.steps.find(({ index, to }) => to > index);
            for (const { position, poses, matrices, targets } of members) {
                const along = move && poses[before] && poses[sample] && chord(poses[before], poses[sample]);
                for (let index = from + 1; index <= sample; index++) {
                    strayOf(snap[index] ? undefined : move && index === sample ? targets[sample] : along ? along((ticks[index] - ticks[from]) / (ticks[sample] - ticks[from])) : targets[before], matrices[index], strays[position][index]);
                }
            }
            chain.unshift(...step.steps);
            sample = from;
            step = plans[from].get(before)!;
        }
        return [...step.steps, ...chain];
    };
    // From the second round on every part knows what the others do; a third changes next to nothing.
    for (let round = 0; round < 2; round++) for (const unit of units) {
        const chosen = plan(unit);
        for (const position of unit) steps[position] = chosen;
        for (const { index } of chosen) writers[index] += unit.length;
        await pause();
    }
    return steps;
}

/**
 * The samples left on a grid of `step` game ticks, shared by all parts so they restart together, plus the last one.
 * A model or entity swap keeps its tick and both neighbors: it cannot be interpolated, and a move resumes the tick after it.
 * shortcut: another NBT change shorter than `step` can fall between samples, keep its ticks too if that shows up.
 */
export function quantizeSamples(parts: BakedSample[][], ticks: number[], step: number): { parts: BakedSample[][]; ticks: number[] } {
    if (step <= 1) return { parts, ticks };
    const last = ticks.length - 1;
    // The grid starts at tick 1: tick 0 snaps, so that is where the first move can start.
    const keep = ticks.map((tick, index) => !index || index === last || Math.floor((tick - 1) / step) !== Math.floor((ticks[index - 1] - 1) / step));
    const swapped = (a: BakedSample, b: BakedSample) => a !== b && (a.id !== b.id || [...modelKeys].some(key => a.keys.get(key) !== b.keys.get(key)));
    for (let index = 1; index <= last; index++) {
        if (!parts.some(list => swapped(list[index - 1], list[index]))) continue;
        keep[index - 1] = keep[index] = true;
        if (index < last) keep[index + 1] = true;
    }
    const kept = ticks.flatMap((_, index) => keep[index] ? [index] : []);
    return { parts: parts.map(list => kept.map(index => list[index])), ticks: kept.map(index => ticks[index]) };
}

/**
 * A looping clip's samples with tick 0 of its next run added at `period`, so moves run on across the loop. The last pose holds
 * through the loop delay and moves on over one clip tick, as any other step.
 * Undefined when the loop jumps over twice as far as any step in the clip: a reset, which cuts back instead of sweeping.
 */
export function loopSamples(parts: BakedSample[][], ticks: number[], period: number): { parts: BakedSample[][]; ticks: number[] } | undefined {
    const last = ticks.length - 1;
    if (last < 1) return undefined;
    const change = (a: BakedSample, b: BakedSample) => {
        if (a.pose === b.pose || !a.matrix || !b.matrix) return 0;
        const from = transformMatrix(a.matrix).elements, to = transformMatrix(b.matrix).elements;
        return from.reduce((most, value, element) => Math.max(most, Math.abs(value - to[element])), 0);
    };
    const jump = parts.reduce((most, list) => Math.max(most, change(list[last], list[0])), 0);
    if (jump > tolerance && !parts.some(list => list.some((sample, index) => index > 0 && change(list[index - 1], sample) * 2 >= jump))) return undefined;
    const hold = period - (ticks[last] - ticks[last - 1]), waits = hold > ticks[last];
    return { parts: parts.map(list => [...list, ...waits ? [list[last]] : [], list[0]]), ticks: [...ticks, ...waits ? [hold] : [], period] };
}

/**
 * Completes a gliding loop's last frame, tick 0 of the next run: a part written at the first tick after it starts moving there already.
 * In the first run tick 0 has to set the pose instead, so that run's first move starts a sample later.
 */
function glideOn({ samples, ticks, snap }: PreparedPart, entries: Map<number, BakedEntry>): void {
    const last = ticks.length - 1, send = (sample: BakedSample, duration: number) => {
        const entry = entries.get(ticks[last]) ?? {};
        Object.assign(entry.m ??= {}, { transformation: sample.transformation, interpolation_duration: duration });
        entries.set(ticks[last], entry);
    };
    if (snap[last]) return;
    // The same matrix in other parts (preparePart): the next moves expect the first sample's.
    if (samples[last].pose !== samples[0].pose) send(samples[0], 0);
    else if (!snap[1] && samples[1].pose !== samples[0].pose && entries.get(ticks[1])?.m?.transformation) send(samples[1], ticks[1]);
}

/** One camera view per game tick from views sampled at `ticks`: ticks between samples move linearly, and the yaw turns the short way. */
export function cameraTicks(ticks: number[], views: number[][]): number[][] {
    const result: number[][] = [];
    views.forEach((view, index) => {
        const previous = result[result.length - 1];
        if (previous) view = [...view.slice(0, 3), view[3] + 360 * Math.round((previous[3] - view[3]) / 360), view[4]];
        for (let tick = index ? ticks[index - 1] + 1 : ticks[0]; tick <= ticks[index]; tick++) {
            const amount = index ? (tick - ticks[index - 1]) / (ticks[index] - ticks[index - 1]) : 1;
            result.push(previous ? view.map((value, axis) => previous[axis] + (value - previous[axis]) * amount) : view);
        }
    });
    return result;
}

/** [editor tick, game tick] a clip is sampled at: slower clips per editor tick, stretched; faster ones per game tick. */
export function* clipSampleTicks(rate: number, end: number): Generator<[number, number]> {
    let last = -1;
    for (let position = 0, done = false; !done; position += Math.max(1, rate / ticksPerSecond)) {
        const editorTick = Math.min(end, Math.round(position)), gameTick = Math.round(editorTick * ticksPerSecond / rate);
        done = editorTick >= end;
        if (gameTick > last) yield [editorTick, last = gameTick];
    }
}

/**
 * Plays every clip through the editor preview and turns what the summon exporter sees at each tick into per-passenger entries.
 * `summon` is taken at tick 0 of the first clip, whatever tick the editor shows, so passenger indices match the baked entries.
 */
export async function bakeAnimation(root: Group, signal?: AbortSignal, quality: BakeQuality = defaultQuality, expandRoot = false): Promise<BakedAnimation & { summon: string[] }> {
    const data = animationProjectData(root), session = animationSession(root);
    if (!data || !animationClips(data).some(clip => clip.tracks.some(track => track.keys.length))) throw new Error('내보낼 애니메이션 키프레임이 없습니다.');
    const wasEnabled = session.enabled, tick = session.tick, active = activeAnimation(data).id ?? 'default';
    const floats = new Map<number, string>();
    const sampled: { ticks: number[]; parts: BakedSample[][]; views?: number[][] }[] = [];
    const cameraId = animationCameraObject(root);
    const commandLists: Map<number, string[]>[] = [];
    let count: number | undefined, summon: string[] | undefined;
    let deadline = performance.now() + 8;
    // A message yield is not clamped to 4 ms like nested timeouts.
    const pause = async () => {
        if (performance.now() < deadline) return;
        await yieldPreview();
        deadline = performance.now() + 8;
        signal?.throwIfAborted();
    };
    if (!wasEnabled) setAnimationEnabled(root, true);
    // The shared-tick preview would bake its own approximation in.
    const filter = setAnimationPoseFilter();
    try {
        for (const clip of animationClips(data)) {
            selectAnimationClip(root, clip.id ?? 'default');
            const ticks: number[] = [], parts: BakedSample[][] = [];
            let views: number[][] | undefined = cameraId ? [] : undefined;
            for (const [editorTick, gameTick] of clipSampleTicks(clip.tickRate ?? ticksPerSecond, animationTimelineEnd(data, clip))) {
                previewAnimation(root, editorTick);
                // Replacement models and head textures load asynchronously.
                await flushProjectEdits();
                await pause();
                signal?.throwIfAborted();
                summon ??= generateSummonCommands(root, 'datapack', expandRoot);
                const boxes: (Box3 | undefined)[] = [], entities = summonPassengerEntities(root, boxes);
                if ((count ??= entities.length) !== entities.length) throw new Error('애니메이션 도중 내보내는 디스플레이 수가 달라져 내보낼 수 없습니다.');
                entities.forEach((entity, part) => (parts[part] ??= []).push(bakeSample(entity, parts[part]?.[ticks.length - 1], floats, boxes[part])));
                // Root space, as the summon places the displays (summonPassengerEntities just updated root.matrixWorld).
                const pose = views && animationCameraPose(root, cameraId!);
                if (pose) {
                    const position = new Vector3(), quaternion = new Quaternion();
                    pose.premultiply(root.matrixWorld.clone().invert()).decompose(position, quaternion, new Vector3());
                    views!.push([...position.toArray(), ...gameViewAngles(quaternion).map(MathUtils.radToDeg)]);
                } else views = undefined;
                ticks.push(gameTick);
            }
            sampled.push({ ticks, parts, views });
            // Attached keys play where their part is at each tick they play, read while this clip is selected.
            commandLists.push(clipCommands(clip, (event, at) => animationEventPlacementAt(root, event, at)));
        }
    } finally {
        selectAnimationClip(root, active);
        setAnimationPoseFilter(filter);
        previewAnimation(root, tick);
        if (!wasEnabled) setAnimationEnabled(root, false);
        await flushProjectEdits();
    }
    const clips = animationClips(data).map((clip, index): BakedClip => ({ name: clip.name ?? '기본', loopMode: clip.loopMode ?? 'hold',
        loopDelay: clip.loopMode === 'loop' ? animationLoopPeriod(data, clip)! - 1 - sampled[index].ticks[sampled[index].ticks.length - 1] : 0, commands: commandLists[index],
        ...sampled[index].views ? { camera: cameraTicks(sampled[index].ticks, sampled[index].views!) } : {},
        frames: Array.from({ length: sampled[index].ticks[sampled[index].ticks.length - 1] + 1 }, () => new Map()) }));
    const animated: { part: number; dirtyKeys: string[]; swaps: boolean }[] = [];
    const heads = new Map<number, Compound>();
    for (let part = 0; part < (count ?? 0); part++) {
        // Keys in order of appearance; a key is dirty where a sample writes it unlike the first one.
        const first = sampled[0].parts[part][0], keys = new Set(first.keys.keys()), dirty = new Set<string>();
        let moving = false, swaps = false, last: BakedSample | undefined;
        for (const { parts } of sampled) for (const sample of parts[part]) {
            if (sample === last) continue;
            last = sample;
            if (sample.signature === first.signature) continue;
            moving = true;
            if (sample.id !== first.id) swaps = true;
            for (const [key, text] of first.keys) if (sample.keys.get(key) !== text) dirty.add(key);
            for (const key of sample.keys.keys()) if (!keys.has(key)) { keys.add(key); dirty.add(key); }
        }
        if (moving) animated.push({ part, dirtyKeys: [...keys].filter(key => dirty.has(key)), swaps });
        const item = first.entity.item;
        if (moving && !swaps && !dirty.has('item') && first.id === 'item_display' && isCompound(item)) heads.set(part, item);
    }
    if (!animated.length) throw new Error('애니메이션에서 움직이는 디스플레이가 없습니다.');
    const moving = new Set(animated.map(({ part }) => part));
    // The client starts an interpolation on its first tick after the packet, which drifts against server ticks.
    // Parts restarting in different ticks drift apart, so every part restarts wherever any part does, until no part adds a tick
    // (unless quality.independent).
    for (const [index, clip] of sampled.entries()) {
        const { frames, loopMode, loopDelay } = clips[index];
        const loop = loopMode === 'loop' ? loopSamples(animated.map(({ part }) => clip.parts[part]), clip.ticks, frames.length + loopDelay) : undefined;
        if (loop) {
            clips[index].glides = true;
            for (let wait = 0; wait <= loopDelay; wait++) frames.push(new Map());
        }
        const still = clip.parts.flatMap((list, part) => moving.has(part) ? [] : [list[0]]);
        const { parts, ticks } = quantizeSamples(loop?.parts ?? animated.map(({ part }) => clip.parts[part]), loop?.ticks ?? clip.ticks, quality.quantize);
        const sampleIndex = new Map(ticks.map((tick, position) => [tick, position])), breaks = new Set<number>(), added: number[] = [];
        const prepared: PreparedPart[] = [];
        for (const [position, { dirtyKeys, swaps }] of animated.entries()) {
            prepared.push(preparePart(parts[position], ticks, dirtyKeys, swaps));
            await pause();
        }
        const store = (list: Map<number, BakedEntry>[]) => animated.forEach(({ part }, position) => {
            if (loop) glideOn(prepared[position], list[position]);
            for (const [gameTick, entry] of list[position]) frames[gameTick].set(part, entry);
        });
        if (quality.merge && (quality.poseError ?? 0) > 0) {
            const shared = await sharedSteps(prepared, quality.poseError!, pause, still);
            store(prepared.map((part, position) => bakePrepared(part, undefined, quality, shared[position]).entries));
            continue;
        }
        // seen: how many of `added` the part was baked with. A part is baked again only when a newer break is not one of its step starts.
        const baked: { entries: Map<number, BakedEntry>; starts: Set<number>; seen: number }[] = [];
        let size: number;
        do {
            size = breaks.size;
            for (const [position, part] of prepared.entries()) {
                const last = baked[position];
                if (!last || added.slice(last.seen).some(start => !last.starts.has(start))) {
                    const { entries, starts } = bakePrepared(part, breaks, { ...quality, preroll: false });
                    baked[position] = { entries, starts: new Set(starts), seen: added.length };
                    await pause();
                } else last.seen = added.length;
            }
            if (!quality.independent) for (const { entries } of baked) for (const tick of entries.keys()) {
                const start = sampleIndex.get(tick)!;
                if (!breaks.has(start)) { breaks.add(start); added.push(start); }
            }
        } while (breaks.size !== size);
        // Preroll entries hold a pose, so other parts need not restart there.
        store(quality.merge && quality.preroll ? prepared.map(part => bakePrepared(part, breaks, quality).entries) : baked.map(({ entries }) => entries));
    }
    return { clips, parts: animated.map(({ part }) => part), passengers: count, heads, summon: summon! };
}
