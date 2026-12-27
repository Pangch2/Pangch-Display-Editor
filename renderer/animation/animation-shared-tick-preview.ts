import { Matrix4, type Group } from 'three/webgpu';
import { animationClips, animationLoopPeriod, animationTimelineEnd, keyTransform, ticksPerSecond, type AnimationClip } from './animation-data';
import { animationData, animationPoseAt, animationProjectData, previewAnimation, renderModelTransform, setAnimationPoseFilter, type AnimationPose, type PoseNode } from './animation-state';
import { chord, clipSampleTicks, loopSamples, preparePart, quantizeSamples, sharedSteps, type BakedSample, type BakeStep, type PreparedPart } from './export/animation-bake';
import { snapDisplayMatrix, summonOrder } from '../export/summon-command';
import { getInstanceLocalBox, objectRef } from '../scene-store/object-access';
import { yieldPreview } from './yield-preview';

type Simulation = { key: string; rate: number; parts: Map<string, { part: PreparedPart; steps: BakeStep[] }> };

type SharedTicks = { poseError: number; quantize: number };

let sharedTicks: (() => SharedTicks) | undefined, simulation: Simulation | undefined, building: string | undefined, generation = 0;
const stale = new Error('stale shared-tick preview');

// Any edit can change the sampled poses.
for (const type of ['pde:history-recorded', 'pde:after-history-change', 'pde:history-restored', 'pde:animation-changed', 'pde:rig-changed',
    'pde:animation-mode-changed', 'pde:active-project-changed']) window.addEventListener(type, () => { generation++; simulation = undefined; });

/** Shows the primary clip moving as the export sends it with these shared ticks (an error of 0 shows the keys); none turns it off. */
export function setSharedTickPreview(ticks?: () => SharedTicks): void {
    sharedTicks = ticks;
    setAnimationPoseFilter(ticks && sharedTickPose);
}

function sharedTickPose(root: Group, pose: AnimationPose, tick: number): AnimationPose {
    const ticks = sharedTicks?.(), clip = animationData(root);
    if (!ticks || !(ticks.poseError > 0) || !clip) return pose;
    const key = `${clip.id ?? 'default'} ${ticks.poseError} ${ticks.quantize} ${generation}`;
    if (simulation?.key !== key) {
        // Shows the keyed pose until the clip is sampled, then previews again.
        if (building !== key) void simulate(root, key, ticks).catch(error => { if (error !== stale) console.error('Shared tick preview failed:', error); });
        return pose;
    }
    const time = tick * ticksPerSecond / simulation.rate, shown = new Map(pose);
    for (const [id, { part, steps }] of simulation.parts) {
        const node = pose.get(id);
        if (node) shown.set(id, { ...node, matrix: matrixAt(part, steps, time) });
    }
    return shown;
}

/** What a part shows at a game time: a step moves from the last shown sample to `to` over its ticks, or snaps to `index`. */
function matrixAt({ samples, ticks, matrices }: PreparedPart, steps: BakeStep[], time: number): number[] {
    let shown = 0;
    for (const { index, to, snap } of steps) {
        if (ticks[index] > time) break;
        if (!snap && time < ticks[to]) return chord(samples[shown].matrix!, samples[to].matrix!)((time - ticks[index]) / (ticks[to] - ticks[index]));
        shown = snap ? index : to;
    }
    return matrices[shown]!;
}

/** A display as the export samples it, its pose rounded as the export writes it: `previous` when nothing changed. */
function sampleDisplay(root: Group, id: string, node: PoseNode, previous?: BakedSample): BakedSample {
    const { name, displayType = 'item_display', nbt = '', brightness, options } = node.properties ?? {};
    const matrix = snapDisplayMatrix(new Matrix4().fromArray(node.matrix.map(Math.fround))), pose = matrix.elements.map(Math.fround).join();
    // A model swap snaps and any other NBT write restarts the part, as in the export, which leaves the default brightness out.
    const text = displayType === 'text_display', item = text ? '' : `${name}|${node.texture}`;
    const written = JSON.stringify([nbt, brightness && (brightness.sky !== 15 || brightness.block) ? brightness : 0, text && [name, options]]);
    if (previous?.id === displayType && previous.pose === pose && previous.keys.get('item') === item && previous.keys.get('nbt') === written) return previous;
    const ref = objectRef(root, id);
    return { id: displayType, signature: '', entity: {}, transformation: [], pose, matrix: keyTransform(matrix),
        keys: new Map([['item', item], ['nbt', written]]), texts: new Map(),
        box: ref && getInstanceLocalBox(ref.mesh, ref.instanceId)?.applyMatrix4(renderModelTransform(root, id, ref.mesh, ref.instanceId)) };
}

/** Samples the clip as the export does, from the editor's poses, and keeps the shared steps of every moving display. */
async function simulate(root: Group, key: string, { poseError, quantize }: SharedTicks): Promise<void> {
    building = key;
    const start = generation, data = animationProjectData(root)!, clip = animationData(root)!, rate = clip.tickRate ?? ticksPerSecond;
    let deadline = performance.now() + 8;
    const pause = async () => {
        if (performance.now() < deadline) return;
        await yieldPreview();
        deadline = performance.now() + 8;
        if (generation !== start || building !== key) throw stale;
    };
    const poses = function* (of: AnimationClip): Generator<[number, AnimationPose]> {
        for (const [editorTick, gameTick] of clipSampleTicks(of.tickRate ?? ticksPerSecond, animationTimelineEnd(data, of))) yield [gameTick, animationPoseAt(root, editorTick, undefined, of)];
    };
    try {
        // sharedSteps plans the parts in turn, so they have to come in the export's order.
        const order = summonOrder(root), ticks: number[] = [], samples = new Map<string, BakedSample[]>();
        for (const [gameTick, pose] of poses(clip)) {
            for (const id of order) {
                const node = pose.get(id);
                if (!node) continue;
                let list = samples.get(id);
                if (!list) samples.set(id, list = []);
                list.push(sampleDisplay(root, id, node, list[list.length - 1]));
            }
            ticks.push(gameTick);
            await pause();
        }
        // The export plans every part that moves in any clip, and how many there are sets the price of a write.
        const resting = new Set([...samples].filter(([, list]) => list.every(sample => sample === list[0])).map(([id]) => id));
        for (const other of animationClips(data)) if (other !== clip) for (const [, pose] of poses(other)) {
            if (!resting.size) break;
            for (const id of resting) {
                const node = pose.get(id), first = samples.get(id)![0];
                if (node && sampleDisplay(root, id, node, first) !== first) resting.delete(id);
            }
            await pause();
        }
        const ids = [...samples.keys()].filter(id => !resting.has(id)), lists = ids.map(id => samples.get(id)!);
        const period = animationLoopPeriod(data, clip), loop = period && loopSamples(lists, ticks, period);
        const kept = quantizeSamples(loop ? loop.parts : lists, loop ? loop.ticks : ticks, quantize), parts = kept.parts.map(list => preparePart(list, kept.ticks, [], false));
        const steps = await sharedSteps(parts, poseError, pause, [...resting].map(id => samples.get(id)![0]));
        // Shown as every run after the first: a part moving from the first tick on already moves at tick 0 (glideOn).
        if (loop) for (const list of steps) if (list[1]?.index === 1 && !list[1].snap) list.splice(1, 0, { index: 0, to: 1 });
        simulation = { key, rate, parts: new Map(ids.map((id, index) => [id, { part: parts[index], steps: steps[index] }])) };
    } finally {
        if (building === key) building = undefined;
    }
    previewAnimation(root);
    window.dispatchEvent(new CustomEvent('pde:animation-preview'));
}
