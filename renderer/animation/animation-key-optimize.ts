import { animationChannels, channelKeys, keyChannelValues, keyCurve, removeKeyChannels, sampleChannelValues, sampleTrack, setKeyCurve, setKeyHandleType,
    type AnimationChannel, type AnimationKey, type AnimationTrack } from './animation-data';

// Largest change any matrix component may take from the motion as authored: 1/1000 block, about 0.06°. Lossless: float roundoff.
const tolerance = 1e-3, lossless = 1e-6;
const fields = ['channels', 'values', 'pre', 'curves', 'handles'] as const;

/**
 * Removes the `removable` keys of `channels` whose motion one value-handle Bezier segment can carry: each span between the keys that
 * stay becomes a 'bezier' segment with free handles fitted to the old motion, kept only when every whole tick of it (what the timeline
 * shows and the data pack bakes) plays within tolerance of before. Keys holding a texture, model, pivot or IK switch stay; switched-off keys are left out. Returns the channel keys removed.

 * Segments fitted by an earlier run have spent the tolerance already, so spans over them only merge losslessly and repeated runs never drift
 * further. A run repeats its passes until one removes nothing, and splits spans by the keys alone, so the next run finds nothing either.
 */
export function optimizeTrackKeys(track: AnimationTrack, removable: (key: AnimationKey) => boolean, channels: readonly AnimationChannel[],
    rate: number, pivot?: number[] | null, period?: number): number {
    const live = track.keys.filter(key => !key.disabled);
    if (live.length < 3) return 0;
    const sample = (keys: AnimationKey[], tick: number) => sampleTrack(keys, tick, rate, undefined, pivot, period).elements;
    const first = live[0].tick, last = live[live.length - 1].tick, reference = new Map<number, number[]>();
    for (let tick = first; tick <= last; tick++) reference.set(tick, sample(live, tick));
    // The tick that strays furthest past tolerance, if any.
    const stray = (keys: AnimationKey[], from: number, to: number, limit = tolerance) => {
        let worst: number | undefined, error = limit;
        for (let tick = from; tick <= to; tick++) {
            const value = sample(keys, tick), expected = reference.get(tick)!;
            for (let i = 0; i < 16; i++) {
                const difference = Math.abs(value[i] - expected[i]);
                if (!(difference <= error)) { error = Number.isNaN(difference) ? Infinity : difference; worst = tick; }
            }
        }
        return worst;
    };
    // Earlier fits, as the keys came in: Bezier between free handles a third of the span in, on every axis.
    const fitted: Array<[number, number]> = [];
    for (const channel of animationChannels) channelKeys(live, channel).forEach((b, index, entries) => {
        const a = entries[index - 1], out = a?.handles?.[channel], into = b.handles?.[channel], third = a && (b.tick - a.tick) / 3;
        if (a && keyCurve(b, channel) === 'bezier' && out?.type === 'free' && into?.type === 'free'
            && out.right!.every(([tick]) => tick === third) && into.left!.every(([tick]) => tick === -third)) fitted.push([a.tick, b.tick]);
    });
    const keeps = (key: AnimationKey) => !removable(key) || key.texture !== undefined || !!key.properties || key.pivot !== undefined || key.ik !== undefined;
    const work = { ...track, keys: structuredClone(live) };
    for (let removed = true; removed;) {
    removed = false;
    for (const channel of channels) {
        const targets = new Map<number, number[]>();
        const target = (tick: number) => targets.get(tick) ?? targets.set(tick, sampleChannelValues(live, channel, tick, rate, undefined, period)).get(tick)!;
        // True when a and b now span the inner keys as one segment; else everything stays as it was.
        const merge = (a: AnimationKey, b: AnimationKey): boolean => {
            const limit = fitted.some(([from, to]) => from < b.tick && to > a.tick) ? lossless : tolerance;
            const saved = work.keys, inner = channelKeys(saved, channel).filter(key => key.tick > a.tick && key.tick < b.tick), touched = [a, ...inner, b];
            const copies = touched.map(key => structuredClone(Object.fromEntries(fields.flatMap(field => key[field] === undefined ? [] : [[field, key[field]]]))));
            // Free handles keep the neighbor segments as they are shown now, whatever the inner keys were.
            for (const key of [a, b]) if (key.handles?.[channel]?.type !== 'free') setKeyHandleType(saved, key, channel, 'free', rate, period);
            removeKeyChannels(work, new Set(inner.map(key => key.tick)), channel);
            setKeyCurve(b, channel, 'bezier');
            const span = b.tick - a.tick, from = keyChannelValues(a, channel, a.tick, rate), to = keyChannelValues(b, channel, b.tick, rate, 0, true);
            const ticks: number[] = [];
            for (let tick = a.tick + 1; tick < b.tick; tick++) ticks.push(tick);
            // Handles a third of the span in keep time linear, so least squares on the handle values (offsets d from a straight line) fits the
            // cubic; the small ridge settles a span of one inner tick on equal offsets.
            const fit = (values: number[][]) => {
                const out = a.handles![channel]!, into = b.handles![channel]!;
                for (let axis = 0; axis < 3; axis++) {
                    let s11 = 0, s12 = 0, s22 = 0, r1 = 0, r2 = 0;
                    ticks.forEach((tick, index) => {
                        const t = (tick - a.tick) / span, u = 1 - t, b1 = 3 * u * u * t, b2 = 3 * u * t * t;
                        const rest = values[index][axis] - from[axis] - (to[axis] - from[axis]) * t;
                        s11 += b1 * b1; s12 += b1 * b2; s22 += b2 * b2; r1 += b1 * rest; r2 += b2 * rest;
                    });
                    const ridge = 1e-9 * (s11 + s22); s11 += ridge; s22 += ridge;
                    const determinant = s11 * s22 - s12 * s12, third = (to[axis] - from[axis]) / 3;
                    out.right![axis] = [span / 3, third + (r1 * s22 - r2 * s12) / determinant];
                    into.left![axis] = [-span / 3, -third + (s11 * r2 - s12 * r1) / determinant];
                }
            };
            fit(ticks.map(target));
            let worst = stray(work.keys, a.tick, b.tick, limit);
            if (worst !== undefined && channel === 'translation') {
                // A pivot's compensation follows the kept keys, not the removed ones; position is additive, so fit again without what strayed.
                fit(ticks.map(tick => {
                    const value = sample(work.keys, tick), expected = reference.get(tick)!;
                    return sampleChannelValues(work.keys, channel, tick, rate, undefined, period).map((at, axis) => at - value[12 + axis] + expected[12 + axis]);
                }));
                worst = stray(work.keys, a.tick, b.tick, limit);
            }
            if (worst === undefined) return true;
            work.keys = saved;
            touched.forEach((key, index) => { for (const field of fields) delete key[field]; Object.assign(key, copies[index]); });
            return false;
        };
        const entries = channelKeys(work.keys, channel), spans: [AnimationKey, AnimationKey][] = [];
        let start = 0;
        entries.forEach((key, index) => {
            if (!index || index < entries.length - 1 && !keeps(key)) return;
            if (index - start > 1) spans.push([entries[start], key]);
            start = index;
        });
        // Douglas-Peucker on the keys themselves: a span that cannot be one segment splits at the inner key furthest off the line between its
        // ends. Where the fit strayed would depend on the reference, which the next run no longer has; the keys split the same way every run.
        while (spans.length) {
            const [a, b] = spans.pop()!;
            if (merge(a, b)) { removed = true; continue; }
            const from = keyChannelValues(a, channel, a.tick, rate), to = keyChannelValues(b, channel, b.tick, rate, 0, true);
            const inner = channelKeys(work.keys, channel).filter(key => key.tick > a.tick && key.tick < b.tick);
            const distances = inner.map(key => Math.max(...keyChannelValues(key, channel, key.tick, rate).map((value, axis) =>
                Math.abs(value - from[axis] - (to[axis] - from[axis]) * (key.tick - a.tick) / (b.tick - a.tick)))));
            const split = inner[distances.indexOf(Math.max(...distances))];
            for (const [left, right] of [[a, split], [split, b]]) if (inner.some(key => key.tick > left.tick && key.tick < right.tick)) spans.push([left, right]);
        }
    }
    }
    // Spans are checked alone; a whole-track check also covers what they share (auto handles across a loop, a track newly sampled per channel).
    if (stray(work.keys, first, last) !== undefined) return 0;
    track.keys = [...work.keys, ...track.keys.filter(key => key.disabled)].sort((a, b) => a.tick - b.tick);
    return channels.reduce((sum, channel) => sum + channelKeys(live, channel).length - channelKeys(work.keys, channel).length, 0);
}
