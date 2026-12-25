import { Box3, MathUtils, Matrix4, Quaternion, Vector3, type Group } from 'three/webgpu';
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
 * poseError: with merge, parts update at shared ticks, chosen as far apart as keeps every display's corners within this many blocks
 * of its sampled pose; a part whose running move stays that close, or that rests within half of it, is not written. 0 or unset keeps each part's own merged steps.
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
            interpolation_duration: target.pose === samples[index].pose ? 0 : ticks[to] - ticks[index] });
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

/** A display's box at one sample: its center, its three half edges and the radius of a sphere around it. */
function placedBox(matrix: number[], box: Box3): { center: Vector3; edges: Vector3[]; radius: number } {
    const placed = new Matrix4().fromArray(matrix);
    const edges = box.getSize(new Vector3()).toArray().map((size, axis) => new Vector3().setFromMatrixColumn(placed, axis).multiplyScalar(size / 2));
    return { center: box.getCenter(new Vector3()).applyMatrix4(placed), edges, radius: edges.reduce((sum, edge) => sum + edge.length(), 0) };
}

/** True when two placed boxes are within `margin` blocks: no axis across two of their edges separates them. */
function boxesTouch(a: ReturnType<typeof placedBox>, b: ReturnType<typeof placedBox>, margin: number): boolean {
    // Most pairs are far apart.
    if (a.center.distanceTo(b.center) > a.radius + b.radius + margin) return false;
    const edges = [...a.edges, ...b.edges], apart = a.center.clone().sub(b.center), axis = new Vector3();
    for (let first = 0; first < 5; first++) for (let second = first + 1; second < 6; second++) {
        axis.crossVectors(edges[first], edges[second]);
        let reach = margin * axis.length();
        for (const edge of edges) reach += Math.abs(edge.dot(axis));
        if (Math.abs(apart.dot(axis)) > reach) return false;
    }
    return true;
}

/**
 * Steps on shared ticks that write each part as rarely as `limit` blocks of error at its corners allow.
 * From each shared tick it takes the furthest sample every part can reach in one straight move within the limit, or rest through within
 * half of it: a part that rests up to the whole limit has to jump that far to catch up, so slow motion visibly stops and starts.
 * A part whose running move still fits up to the next shared tick goes on with it and is not written. But the client starts a move
 * up to a tick late, alike for all writes of one tick, so parts that touch while both move more than `drift` blocks per tick
 * need moves begun in the same tick: any other pair drifts apart by at most `drift` when a tick's writes come a tick late.
 * `shown` is the sample a part displays: a part resting keeps showing an older one.
 * `glides`: the last sample is tick 0 of a loop's next run, which every part must show exactly, as the first run does.
 */
export async function sharedSteps(prepared: PreparedPart[], limit: number, pause: () => Promise<void>, glides = false): Promise<BakeStep[][]> {
    const { ticks } = prepared[0], last = ticks.length - 1, sampleAt = new Map(ticks.map((tick, index) => [tick, index]));
    // A smaller limit would only guard late ticks more tightly, at up to twice the writes.
    const drift = Math.max(limit, 0.01);
    // Written changes keep their samples, and a move resumes on the sample after a snap.
    const fixed = new Set([last]);
    for (const { base, snap } of prepared) {
        for (const tick of base.keys()) fixed.add(sampleAt.get(tick)!);
        for (let index = 0; index < last; index++) if (snap[index]) fixed.add(index).add(index + 1);
    }
    const rests = ({ samples, matrices }: PreparedPart, shown: number, from: number, to: number) => {
        const box = cornerRange(samples[shown]), held = matrices[shown];
        for (let index = from + 1; index <= to; index++) {
            if (samples[index].pose === samples[shown].pose) continue;
            const wanted = matrices[index];
            if (glides && index === last || !held || !wanted || !cornersWithin(held, wanted, box, limit / 2)) return false;
        }
        return true;
    };
    const moves = ({ samples, matrices }: PreparedPart, shown: number, from: number, to: number) => {
        if (to === from + 1) return true;
        const a = samples[shown].matrix, b = samples[to].matrix;
        if (!a || !b) return false;
        const along = chord(a, b), box = cornerRange(samples[to]);
        for (let index = from + 1; index < to; index++) {
            const wanted = matrices[index];
            if (!wanted || !cornersWithin(along((ticks[index] - ticks[from]) / (ticks[to] - ticks[from])), wanted, box, limit)) return false;
        }
        return true;
    };
    const shown = prepared.map(() => 0), steps: BakeStep[][] = prepared.map(() => []);
    for (let from = 0; from < last;) {
        let to = from + 1;
        while (!fixed.has(to)) to++;
        for (const [position, part] of prepared.entries()) {
            if (to === from + 1) break;
            // A part that snaps here starts moving on the next sample, which is already a shared tick.
            if (part.snap[from]) continue;
            let reach = from + 1;
            // A part snapping at `to` only has to reach the sample before it.
            while (reach < to && (part.snap[reach + 1] || !part.forced[from] && rests(part, shown[position], from, reach + 1) || moves(part, shown[position], from, reach + 1))) reach++;
            to = reach;
            if (!(position & 63)) await pause();
        }
        // A snap sets its pose at once (a swap fits it to the new model), so the old pose must not move toward it.
        const ends = prepared.map(part => part.snap[to] ? to - 1 : to);
        const restart = (position: number) => prepared[position].forced[from] || !rests(prepared[position], shown[position], from, ends[position]) ? from : -1;
        // The sample where the move each part makes up to `to` began, -1 without one.
        const starts = prepared.map((part, position) => {
            const [previous, step] = steps[position].slice(-2);
            if (part.snap[from]) return -1;
            return step?.to === from && !step.snap && !part.forced[from] && moves(part, previous.to, step.index, ends[position]) ? step.index : restart(position);
        });
        await pause();
        const linked: [number, number][] = [];
        for (let sample = from; sample < to; sample++) {
            const fast = prepared.flatMap(({ samples, matrices }, position) => {
                const now = matrices[sample], next = matrices[sample + 1], box = cornerRange(samples[sample]);
                return starts[position] < 0 || sample >= ends[position] || !now || !next
                    || cornersWithin(now, next, box, drift * (ticks[sample + 1] - ticks[sample])) ? [] : [{ position, box: placedBox(now, box) }];
            });
            for (let a = 0; a < fast.length; a++) for (let b = a + 1; b < fast.length; b++) {
                if (boxesTouch(fast[a].box, fast[b].box, limit)) linked.push([fast[a].position, fast[b].position]);
            }
            await pause();
        }
        for (let settled = false; !settled;) {
            settled = true;
            for (const [a, b] of linked) {
                if (starts[a] === starts[b] || starts[a] < 0 || starts[b] < 0) continue;
                const behind = starts[a] === from ? b : a;
                starts[behind] = restart(behind);
                settled = false;
            }
        }
        prepared.forEach((part, position) => {
            const list = steps[position];
            if (part.snap[from]) list.push({ index: from, to: from, snap: true });
            else if (starts[position] === from) list.push({ index: from, to: ends[position] });
            else if (starts[position] >= 0) list[list.length - 1].to = ends[position];
            shown[position] = list[list.length - 1].to;
        });
        from = to;
        await pause();
    }
    prepared.forEach((part, position) => {
        if (part.snap[last]) steps[position].push({ index: last, to: last, snap: true });
        else if (part.forced[last]) steps[position].push({ index: last, to: last });
    });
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
            const shared = await sharedSteps(prepared, quality.poseError!, pause, !!loop);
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
