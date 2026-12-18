import { Matrix4 } from 'three/webgpu';
import { animationChannels, channelKeys, interpolationTick, keyCurve, sampleProperties, setKeyHandleType, ticksPerSecond, type AnimationKey, type AnimationProperties,
    type AnimationTrack } from './animation-data';

const same = (a: number, b: number) => Math.abs(a - b) <= 2e-5 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Puts what global interpolation does to `track` into its keys while it stays on: a part that waits at a key until the clip's last
 * key tick (`ticks`) before its next key gets a copy of that key there, and a Bezier segment into the next key gets its handles
 * squeezed by the same ratio. The copies sit on ticks the clip already keys, so no other part's wait moves; each segment must then
 * play the same with global interpolation on and off. Segments that cannot (expressions, channels keyed apart, switched-off keys
 * in the way) stay as they are, still played by global interpolation. `only`: bake just the segments into these key ticks.
 * `sample` plays keys as the clip does. Returns how many waiting segments were baked and how many were left.
 */
export function bakeGlobalInterpolation(track: AnimationTrack, ticks: number[], sample: (keys: AnimationKey[], tick: number) => Matrix4,
    base?: AnimationProperties, { rate = ticksPerSecond, period, only }: { rate?: number; period?: number; only?: Set<number> } = {}): { baked: number; left: number } {
    const result = { baked: 0, left: 0 };
    const off = track.keys.filter(key => key.disabled);
    let keys = track.keys.filter(key => !key.disabled);
    if (keys.length < 2) return result;
    const first = keys[0].tick, last = keys[keys.length - 1].tick;
    const play = (entries: AnimationKey[], tick: number, global: boolean) => {
        const at = global ? interpolationTick(entries, tick, ticks) : tick;
        return [sample(entries, at).elements, JSON.stringify(sampleProperties(entries, at, base))] as const;
    };
    const expected = Array.from({ length: last - first + 1 }, (_, index) => play(keys, first + index, true));
    const plays = (entries: AnimationKey[], from: number, to: number, global: boolean) => {
        for (let tick = from; tick <= to; tick++) {
            const [matrix, properties] = play(entries, tick, global), [wanted, wantedProperties] = expected[tick - first];
            if (properties !== wantedProperties || !matrix.every((value, i) => same(value, wanted[i]))) return false;
        }
        return true;
    };
    for (const targetTick of keys.map(key => key.tick)) {
        const index = keys.findIndex(key => key.tick === targetTick), previous = keys[index - 1];
        if (!previous || only && !only.has(targetTick)) continue;
        let start: number | undefined;
        for (const tick of ticks) if (tick > previous.tick && tick < targetTick) start = tick;
        // Not waiting, or waiting in a pose that plain keys already play the same.
        if (start === undefined || interpolationTick(keys, start, ticks) !== previous.tick || plays(keys, previous.tick, targetTick, false)) continue;
        if (off.some(key => key.tick === start)) { result.left++; continue; }
        const next = structuredClone(keys), from = next[index - 1], target = next[index];
        const hold: AnimationKey = { tick: start, transform: structuredClone(from.transform) };
        if (from.channels) hold.channels = [...from.channels];
        for (const field of ['values', 'texture', 'properties', 'pivot', 'ik'] as const) if (from[field] !== undefined) Object.assign(hold, { [field]: structuredClone(from[field]) });
        // The squeezed segment is the old Bezier with its handle ticks scaled; both ends keep the handles shown now, as the copy changes their neighbors.
        const ratio = (targetTick - start) / (targetTick - previous.tick);
        for (const channel of animationChannels) {
            const entries = channelKeys(next, channel), at = entries.indexOf(target);
            // Where the copied key does not carry this channel, the check below leaves the segment.
            if (entries[at - 1] !== from || ![from, target, entries[at + 1]].some(key => key && keyCurve(key, channel) === 'bezier')) continue;
            for (const key of [from, target]) setKeyHandleType(next, key, channel, 'free', rate, period);
            if (keyCurve(target, channel) !== 'bezier') continue;
            const handles = target.handles![channel]!, right = from.handles![channel]!.right!;
            handles.left = handles.left!.map(([tick, value]): [number, number] => [tick * ratio, value]);
            (hold.handles ??= {})[channel] = { type: 'free', left: right.map((): [number, number] => [0, 0]), right: right.map(([tick, value]): [number, number] => [tick * ratio, value]) };
        }
        next.splice(index, 0, hold);
        // The copy only changes the segments touching its two keys; their frozen handles keep the ones beyond.
        if (plays(next, keys[index - 2]?.tick ?? first, keys[index + 1]?.tick ?? last, true) && plays(next, previous.tick, targetTick, false)) { keys = next; result.baked++; }
        else result.left++;
    }
    if (result.baked) track.keys = [...keys, ...off].sort((a, b) => a.tick - b.tick);
    return result;
}
