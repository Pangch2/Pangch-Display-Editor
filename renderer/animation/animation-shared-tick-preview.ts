import { Matrix4, type Group } from 'three/webgpu';
import { animationLoopPeriod, animationTimelineEnd, keyTransform, ticksPerSecond } from './animation-data';
import { animationData, animationPoseAt, animationProjectData, previewAnimation, renderModelTransform, setAnimationPoseFilter, type AnimationPose } from './animation-state';
import { chord, clipSampleTicks, loopSamples, preparePart, sharedSteps, type BakedSample, type BakeStep, type PreparedPart } from './export/animation-bake';
import { getInstanceLocalBox, objectRef } from '../scene-store/object-access';
import { yieldPreview } from './yield-preview';

type Simulation = { key: string; rate: number; parts: Map<string, { part: PreparedPart; steps: BakeStep[] }> };

let errorLimit: (() => number) | undefined, simulation: Simulation | undefined, building: string | undefined, generation = 0;
const stale = new Error('stale shared-tick preview');

// Any edit can change the sampled poses.
for (const type of ['pde:history-recorded', 'pde:after-history-change', 'pde:history-restored', 'pde:animation-changed', 'pde:rig-changed',
    'pde:animation-mode-changed', 'pde:active-project-changed']) window.addEventListener(type, () => { generation++; simulation = undefined; });

/** Shows the primary clip moving as the export sends it with shared ticks of `limit()` blocks (0 shows the keys); no limit turns it off. */
export function setSharedTickPreview(limit?: () => number): void {
    errorLimit = limit;
    setAnimationPoseFilter(limit && sharedTickPose);
}

function sharedTickPose(root: Group, pose: AnimationPose, tick: number): AnimationPose {
    const limit = errorLimit?.() ?? 0, clip = animationData(root);
    if (!(limit > 0) || !clip) return pose;
    const key = `${clip.id ?? 'default'} ${limit} ${generation}`;
    if (simulation?.key !== key) {
        // Shows the keyed pose until the clip is sampled, then previews again.
        if (building !== key) void simulate(root, key, limit).catch(error => { if (error !== stale) console.error('Shared tick preview failed:', error); });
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

/** Samples the clip as the export does, from the editor's poses, and keeps the shared steps of every moving display. */
async function simulate(root: Group, key: string, limit: number): Promise<void> {
    building = key;
    const start = generation, data = animationProjectData(root)!, clip = animationData(root)!, rate = clip.tickRate ?? ticksPerSecond;
    let deadline = performance.now() + 8;
    const pause = async () => {
        if (performance.now() < deadline) return;
        await yieldPreview();
        deadline = performance.now() + 8;
        if (generation !== start || building !== key) throw stale;
    };
    try {
        const ticks: number[] = [], samples = new Map<string, BakedSample[]>();
        for (const [editorTick, gameTick] of clipSampleTicks(rate, animationTimelineEnd(data, clip))) {
            for (const [id, node] of animationPoseAt(root, editorTick)) {
                if (node.type !== 'object') continue;
                let list = samples.get(id);
                if (!list) samples.set(id, list = []);
                const previous = list[list.length - 1], pose = node.matrix.join();
                // A model swap snaps and any other NBT write restarts the part, as in the export.
                const item = `${node.properties?.name}|${node.properties?.displayType}|${node.texture}`, nbt = node.properties?.nbt ?? '';
                if (previous?.pose === pose && previous.keys.get('item') === item && previous.keys.get('nbt') === nbt) { list.push(previous); continue; }
                const ref = objectRef(root, id);
                list.push({ id: node.properties?.displayType ?? 'item_display', signature: '', entity: {}, transformation: [], pose,
                    matrix: keyTransform(new Matrix4().fromArray(node.matrix)), keys: new Map([['item', item], ['nbt', nbt]]), texts: new Map(),
                    box: ref && getInstanceLocalBox(ref.mesh, ref.instanceId)?.applyMatrix4(renderModelTransform(root, id, ref.mesh, ref.instanceId)) });
            }
            ticks.push(gameTick);
            await pause();
        }
        const ids = [...samples.keys()].filter(id => samples.get(id)!.some((sample, _, list) => sample !== list[0]));
        const lists = ids.map(id => samples.get(id)!), period = animationLoopPeriod(data, clip), loop = period && loopSamples(lists, ticks, period);
        const parts = (loop ? loop.parts : lists).map(list => preparePart(list, loop ? loop.ticks : ticks, [], false));
        const steps = await sharedSteps(parts, limit, pause, !!loop);
        // Shown as every run after the first: a part moving from the first tick on already moves at tick 0 (glideOn).
        if (loop) for (const list of steps) if (list[1]?.index === 1 && !list[1].snap) list.splice(1, 0, { index: 0, to: 1 });
        simulation = { key, rate, parts: new Map(ids.map((id, index) => [id, { part: parts[index], steps: steps[index] }])) };
    } finally {
        if (building === key) building = undefined;
    }
    previewAnimation(root);
    window.dispatchEvent(new CustomEvent('pde:animation-preview'));
}
