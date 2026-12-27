import { strToU8, zipSync } from 'fflate';
import { parseSnbt, SnbtLiteral, snbtNumber, stringifySnbt, type SnbtValue } from '../../export/snbt';
import type { Compound } from '../../export/summon-command';
import type { BakedAnimation, BakedEntry } from './animation-bake';

// Minecraft 26.4.1: version.json pack_version.data_major, CommandFunction.checkCommandLineLength.
const dataFormat = 129;
const lineLimit = 2_000_000;

// Strings only, so the loot table's JSON decodes to the same item (JSON cannot type a profile id's int array).
const plain = (value: SnbtValue): boolean => typeof value === 'string' || (Array.isArray(value) ? value.every(plain)
    : typeof value === 'object' && !(value instanceof SnbtLiteral) && Object.values(value).every(plain));
type HeadLoot = { type: 'item'; name: string; modifier?: object };
/** An item as a loot entry, when nothing but a player head's profile is set (26.3 Item.CODEC refuses air). */
function headLoot(item: Compound): HeadLoot | undefined {
    const { id, count, components, ...rest } = item;
    if (Object.keys(rest).length || (count !== undefined && snbtNumber(count) !== 1) || /^(minecraft:)?air$/.test(String(id))) return undefined;
    if (components === undefined) return { type: 'item', name: String(id) };
    if (!plain(components) || Object.keys(components).some(key => !/^(minecraft:)?profile$/.test(key))) return undefined;
    return { type: 'item', name: String(id), modifier: { type: 'set_components', components } };
}

/** The number of set bits in a 32-bit word. */
function bitCount(word: number): number {
    word -= word >>> 1 & 0x55555555;
    word = (word & 0x33333333) + (word >>> 2 & 0x33333333);
    return Math.imul(word + (word >>> 4) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

const identifier = (name: string) => name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
export function animationNamespace(name: string): string { return identifier(name) || 'pde'; }
/** The play/<name> function of each clip; names that are empty or taken fall back to the clip's position. */
export function clipFunctionNames(clips: string[]): string[] {
    const used = new Set<string>();
    return clips.map((clip, index) => {
        const name = identifier(clip), unique = name && !used.has(name) ? name : `clip${index}`;
        used.add(unique);
        return unique;
    });
}

/**
 * How the displays ride sub-parents (seats) that ride the root. order: as summoned (summon root expansion); motion: parts moving in the
 * same ticks share a seat, and a run looks only into the seats it needs. Reaching runs of few parts by UUID on top of motion was measured
 * and dropped: 0-2% less tick time on two real models, for ~0.5-1 ms per model to look the UUIDs up.
 */
export type SeatLayout = 'order' | 'motion';

// The most displays on one vehicle, as rootExpansionSize in summon-command.ts.
const seatSize = 50;
/**
 * The first rank of each seat, cutting `count` ranks where the runs ([first rank, last rank, passes]) visit the fewest entities:
 * a pass checks every seat and every member of the seats its run touches.
 */
export function cutSeats(count: number, runs: [number, number, number][]): number[] {
    // begun[j]: passes of the runs starting below rank j, ended[i]: of those ending below i; the difference touches ranks i..j-1.
    const begun = new Float64Array(count + 1), ended = new Float64Array(count + 1);
    for (const [low, high, passes] of runs) { begun[low + 1] += passes; ended[high + 1] += passes; }
    for (let rank = 1; rank <= count; rank++) { begun[rank] += begun[rank - 1]; ended[rank] += ended[rank - 1]; }
    // Microseconds per checked seat and visited member (simulator, two models of 122 and 133 parts); only their ratio matters.
    const seat = begun[count] * 0.2, member = 0.35;
    const least = [0], from = [0];
    for (let stop = 1; stop <= count; stop++) {
        least[stop] = Infinity;
        for (let start = Math.max(0, stop - seatSize); start < stop; start++) {
            const cost = least[start] + seat + (stop - start) * (begun[stop] - ended[start]) * member;
            if (cost < least[stop]) { least[stop] = cost; from[stop] = start; }
        }
    }
    const starts: number[] = [];
    for (let stop = count; stop > 0; stop = from[stop]) starts.unshift(from[stop]);
    return starts;
}
/** Ascending ranks as [first, last] of each consecutive run. */
function consecutive(ranks: number[]): [number, number][] {
    const spans: [number, number][] = [];
    for (const at of ranks) { const last = spans[spans.length - 1]; if (last?.[1] === at - 1) last[1] = at; else spans.push([at, at]); }
    return spans;
}
function hash(texts: Iterable<string>): number {
    let value = 0;
    for (const text of texts) for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619);
    return value;
}

/**
 * The data pack's files by path. Functions under zz/ are internal; the rest run as the summoned root entity.
 * Playing roots hold slots in pages of 8 UUIDs in storage, spread over lanes; each tick a page is one macro call reaching its roots
 * with `execute as <uuid>`, so no tick scans entities or rebuilds a list. MacroFunction keeps 8 instantiations per function, so up to
 * 8 pages per lane (1,024 roots) play without parsing. A root counts its clip tick (t) in a score and plays c<clip>/<tick>/b at the ticks with frames.
 *
 * c<clip>/<tick>/b runs as the root and holds the frame's data as literals, which the game parses once at load, and hands out
 * the entries. An animated passenger's index (i) is its rank; parts with entries in the same ticks have neighboring ranks.
 * Parts that never change type keep their summon order, so a run of consecutive ranks is a storage list that zz/take_t or zz/take_m
 * hands out in passenger order; any other entry is one line finding its passenger by rank, running the command or c<clip>/e/<tick>_<part>.
 * With seats the summon must be the expanded one, so passengers are two levels down.
 */
export function animationDatapackFiles(baked: BakedAnimation, summon: string, ns: string, seats?: SeatLayout): Map<string, string> {
    const expandRoot = seats !== undefined, regrouped = seats === 'motion';
    const rt = `${ns}:rt`, anim = `${ns}:anim`;
    // Sub-parents come in summon order and carry their displays in summon order, so ranks and runs stay as without expansion.
    const riders = expandRoot ? 'on passengers on passengers' : 'on passengers';
    const files = new Map<string, string>();
    const fn = (name: string, lines: string[]) => files.set(`data/${ns}/function/${name}.mcfunction`, lines.join('\n') + '\n');
    const path = (key: string) => /^[A-Za-z0-9_]+$/.test(key) ? key : JSON.stringify(key);
    const floats = new Map<number, string>();
    const snbt = (value: Compound) => stringifySnbt(value, floats);
    const names = clipFunctionNames(baked.clips.map(clip => clip.name));
    // Every run of ranks costs passes over all passengers, so the next rank goes to the part whose entries differ from the last one's in the fewest ticks.
    // written: the ticks a part has entries in, 32 to a word, so thousands of parts compare fast.
    const frames = baked.clips.flatMap(clip => clip.frames), rank = new Map<number, number>();
    const written = new Map(baked.parts.map(part => [part, Uint32Array.from({ length: Math.ceil(frames.length / 32) }, (_, word) =>
        frames.slice(word * 32, word * 32 + 32).reduce((bits, frame, bit) => frame.has(part) ? bits | 1 << bit : bits, 0))]));
    for (let part: number | undefined = baked.parts[0]; part !== undefined;) {
        const last = written.get(part)!;
        rank.set(part, rank.size);
        written.delete(part);
        part = undefined;
        let least = Infinity;
        for (const [other, ticks] of written) {
            let differing = 0;
            for (let word = 0; word < ticks.length && differing < least; word++) differing += bitCount(ticks[word] ^ last[word]);
            if (differing < least) { least = differing; part = other; }
        }
    }
    // A new entity rides last, so a part that changes type leaves the summon order.
    const swapping = new Set(baked.parts.filter(part => baked.clips.some(clip => clip.frames.some(frame => frame.get(part)?.k))));
    let swaps = false;
    // Heads keeping their item are emptied before a run's write, so its whole-entity save and load skip the item codec, and get it back
    // from ns:head after it (measured on a 26.3 server, 49 roots of 133 parts with 107 heads: 24% less tick time).
    // Plain items (no components) ride along in the runs heads empty; with loot {} emptying, 26 more there took 3% more off that tick.
    const heads = new Map<number, HeadLoot>();
    for (const [part, item] of baked.heads ?? []) {
        const loot = headLoot(item);
        if (loot && rank.has(part) && !swapping.has(part)) heads.set(rank.get(part)!, loot);
    }
    const headRanks = [...heads.keys()].sort((a, b) => a - b);
    // Emptying and refilling are two more lines over every passenger (~0.3 µs each) against ~9 µs saved per head written.
    // shortcut: both costs come from one 26.3 benchmark of that model; measure again to tune the 15.
    const looted = (count: number) => count > 0 && (baked.passengers === undefined || count * 15 >= baked.passengers);
    let looting = false, tagging = false;

    const starts = regrouped ? cutSeats(rank.size, frames.flatMap(frame => {
        const spans = consecutive([...frame.keys()].map(part => rank.get(part)!).sort((a, b) => a - b));
        return spans.map(([low, high]): [number, number, number] => {
            let count = 0;
            for (let at = low; at <= high; at++) if (heads.get(at)?.modifier) count++;
            return [low, high, looted(count) ? 3 : 1];
        });
    })) : [];
    // Another export may seat the parts otherwise, so a root carries the tag of its layout, and one without it is not numbered.
    const seated = `${ns}.seat`;
    let layout = '', still = 0;
    if (regrouped) {
        const at = summon.indexOf('{'), rootNbt = parseSnbt(summon.slice(at)) as Compound;
        const displays = (rootNbt.Passengers as Compound[]).flatMap(seat => seat.Passengers as Compound[]);
        const order = [...rank.keys()], rest = displays.flatMap((_, part) => rank.has(part) ? [] : [part]);
        still = rest.length;
        const groups = [...starts.map((start, seat) => order.slice(start, starts[seat + 1])),
            ...Array.from({ length: Math.ceil(still / seatSize) }, (_, seat) => rest.slice(seat * seatSize, seat * seatSize + seatSize))];
        layout = `${seated}${hash([JSON.stringify(groups)]) >>> 0}`;
        rootNbt.Passengers = groups.map(group => ({ id: 'item_display', Passengers: group.map(part => displays[part]) }));
        rootNbt.Tags = [...rootNbt.Tags as SnbtValue[] ?? [], seated, layout];
        summon = summon.slice(0, at) + stringifySnbt(rootNbt);
        if (summon.length > lineLimit) throw new Error('소환 명령이 mcfunction 한 줄 제한(2,000,000자)을 넘습니다.');
    }
    const seatOf = (at: number) => starts.filter(start => start <= at).length - 1;
    // Selects the parts of ranks low..high as the root. A seat's index score picks it, and whole seats need no look at their parts.
    const reach = (low: number, high?: number) => {
        const parts = ` if score @s ${ns}.i matches ${high === undefined ? low : `${low}..${high}`}`;
        if (!regrouped) return `execute ${riders}${parts}`;
        const first = seatOf(low), last = seatOf(high ?? low), whole = low === starts[first] && (high ?? low) + 1 === (starts[last + 1] ?? rank.size);
        const all = !still && !first && last === starts.length - 1;
        return `execute on passengers${all ? '' : ` if score @s ${ns}.i matches ${first === last ? first : `${first}..${last}`}`} on passengers${whole ? '' : parts}`;
    };
    // The order a run's passengers come in.
    const seatOrder = (part: number) => regrouped ? rank.get(part)! : part;

    // The commands applying one entry to its passenger, and its merged keys. The type swap comes last: it kills the old entity.
    // durations: the interpolation_duration each part was last sent in this clip. The entity saves it, so it is not sent again.
    const actions = (entry: BakedEntry, index: number, name: string, durations: Map<number, SnbtValue>): { merged: Compound; lines: string[] } => {
        const merged: Compound = { ...entry.m };
        if (merged.interpolation_duration !== undefined && merged.interpolation_duration === durations.get(index)) delete merged.interpolation_duration;
        if (entry.k) durations.delete(index);
        else if (entry.m?.interpolation_duration !== undefined) durations.set(index, entry.m.interpolation_duration);
        // Both commands save and reload the whole entity; merge also copies and compares it. m has no partial compounds, so set equals merge.
        const keys = Object.keys(merged);
        const lines = [...entry.it ? [`item replace entity @s contents with ${entry.it}`] : [],
            ...Object.entries(entry.s ?? {}).map(([key, value]) => `data modify entity @s ${path(key)} set value ${stringifySnbt(value, floats)}`),
            ...Object.keys(entry.d ?? {}).map(key => `data remove entity @s ${path(key)}`),
            ...keys.length === 1 ? [`data modify entity @s ${path(keys[0])} set value ${stringifySnbt(merged[keys[0]], floats)}`]
                : keys.length ? [`data merge entity @s ${snbt(merged)}`] : []];
        if (entry.k) {
            swaps = true;
            // An entity cannot change type: a new one takes over the index and the seat, then the old one is removed.
            // The seat's UUID goes to u.u: the root reads it from its slot; a sub-parent has none, so zz/uuid converts its UUID.
            fn(`${name}_new`, [`data merge entity @s ${snbt(entry.f ?? {})}`, `scoreboard players set @s ${ns}.i ${rank.get(index)}`, `function ${ns}:zz/ride with storage ${rt} u`]);
            lines.push(`execute unless entity @s[type=${entry.k}] on vehicle run function ${ns}:zz/${expandRoot ? 'uuid' : 'self'}`);
            lines.push(`execute unless entity @s[type=${entry.k}] at @s summon ${entry.k} run function ${ns}:${name}_new`, `execute unless entity @s[type=${entry.k}] run kill @s`);
        }
        return { merged, lines };
    };
    const head = `data modify storage ${rt} q set value [`;
    // A line per entry checks every passenger for its rank; a run's storage list checks them once, but each entry it hands out
    // costs about 18 checks more (measured on a 26.3 server: 4 passengers favor lines, 20 the list). Unknown passengers: always a list.
    // shortcut: 18 was measured with the older four-line zz/take, so small models may use lines where a list is now cheaper; measure again to tune.
    const listed = (size: number) => baked.passengers === undefined || (size - 1) * baked.passengers >= 18 * size;
    // An 8-way tree of score ranges, run as the root: the key in `score` runs `leaf(key)`.
    const tree = (name: string, score: string, keys: number[], leaf: (key: number) => string): void => {
        if (keys.length <= 8) return void fn(name, keys.map(key => `execute if score @s ${score} matches ${key} run return run function ${leaf(key)}`));
        const size = Math.ceil(keys.length / 8);
        fn(name, Array.from({ length: Math.ceil(keys.length / size) }, (_, part) => {
            const group = keys.slice(part * size, part * size + size);
            tree(`${name}/${part}`, score, group, leaf);
            return `execute if score @s ${score} matches ${group[0]}..${group[group.length - 1]} run return run function ${ns}:${name}/${part}`;
        }));
    };
    baked.clips.forEach((clip, index) => {
        // The clip ends in the tick of its last frame, or after the loop delay. A gliding loop's last frame is tick 0 of its next run.
        const end = clip.frames.length - 1 + (clip.loopMode === 'loop' && !clip.glides ? clip.loopDelay : 0);
        const ticks = Array.from({ length: end + 1 }, (_, tick) => tick).filter(tick => tick === end || !!clip.frames[tick]?.size || clip.commands?.has(tick));
        // Every clip starts at tick 0, so a part's duration is known from its first entry in the clip on.
        let first: string[] = [];
        const durations = new Map<number, SnbtValue>();
        ticks.forEach(tick => {
            // queued: [rank, merged, its command, part] of entries that only merge on parts in summon order, by rank; single: the other entries' lines.
            const queued: [number, Compound, string, number][] = [], single: string[] = [];
            for (const [part, entry] of [...clip.frames[tick] ?? []].sort(([a], [b]) => rank.get(a)! - rank.get(b)!)) {
                const name = `c${index}/e/${tick}_${part}`, { merged, lines } = actions(entry, part, name, durations), at = rank.get(part)!;
                if (!lines.length) continue;
                if (!swapping.has(part) && !entry.it && !entry.s && !entry.d) {
                    queued.push([at, merged, lines[0], part]);
                    continue;
                }
                if (lines.length > 1) fn(name, lines);
                single.push(`${reach(at)} run ${lines.length > 1 ? `function ${ns}:${name}` : lines[0]}`);
            }
            const show: string[] = [];
            for (let start = 0; start < queued.length;) {
                let stop = start + 1;
                while (stop < queued.length && queued[stop][0] === queued[stop - 1][0] + 1) stop++;
                const run = queued.slice(start, stop);
                start = stop;
                if (!listed(run.length)) {
                    show.push(...run.map(([at, , command]) => `${reach(at)} run ${command}`));
                    continue;
                }
                // zz/take_t sets lone transformations; set skips merge's copy and compare of the whole entity NBT.
                const lone = run.every(([, merged]) => Object.keys(merged).length === 1 && merged.transformation !== undefined);
                const values = run.map(([, merged, , part]) => ({ part, text: snbt(lone ? { t: merged.transformation! } : merged) }));
                // Each list stays within the line limit and is taken from its end, first passenger first.
                for (let from = 0; from < values.length;) {
                    let to = from + 1, length = head.length + values[from].text.length + 1;
                    while (to < values.length && length + values[to].text.length + 1 <= lineLimit) length += values[to++].text.length + 1;
                    const select = reach(run[from][0], run[to - 1][0]);
                    // Only items with components count; a plain item saves too little to pay for the two lines, so it only rides along.
                    const refill = looted(run.slice(from, to).filter(([at]) => heads.get(at)?.modifier).length);
                    // ns.h only picks loot entries out of a mixed list; untagged parts also skip the Tags field in every write's save and load
                    // (that model, every entry looted: 7% less tick time).
                    const mixed = refill && run.slice(from, to).some(([at]) => !heads.has(at));
                    const swap = !refill ? '' : mixed ? `${select} if entity @s[tag=${ns}.h] run` : `${select} run`;
                    looting ||= refill; tagging ||= mixed;
                    // loot with count 1 and no drops empties the slot, skipping item replace's slot-range lookup.
                    show.push(head + values.slice(from, to).sort((a, b) => seatOrder(b.part) - seatOrder(a.part)).map(value => value.text).join(',') + ']', ...swap ? [`${swap} loot replace entity @s contents 1 loot {}`] : [],
                        `${select} run function ${ns}:zz/take_${lone ? 't' : 'm'}`, ...swap ? [`${swap} loot replace entity @s contents loot ${ns}:head`] : []);
                    from = to;
                }
            }
            show.push(...single);
            if (!tick) first = show;
            // A gliding loop comes back to tick 1 with the durations of its last frames, not of tick 0.
            if (!tick && clip.glides) durations.clear();
            // A loop starts again at clip tick 0 the next tick, or at tick 1 after a gliding one's last frame; once shows tick 0 again before it stops.
            // Particle and sound commands stay out of `first`, so a once clip's closing frame-0 pose does not run them again.
            const commands = (clip.commands?.get(clip.glides && tick === end ? 0 : tick) ?? []).map(command => `execute at @s run ${command}`);
            fn(`c${index}/${tick}/b`, [...show, ...commands, ...tick < end ? [] : clip.loopMode === 'loop' ? [`scoreboard players set @s ${ns}.t ${clip.glides ? 0 : -1}`]
                : [...clip.loopMode === 'once' ? first : [], `function ${ns}:zz/stop`]]);
        });
        tree(`c${index}/d`, `${ns}.t`, ticks, tick => `${ns}:c${index}/${tick}/b`);
    });
    // A binary search on the rank; only tagged heads run it, so each half's last rank needs no condition.
    const below = (max: number) => ({ type: 'entity_scores', entity: 'this', scores: { [`${ns}.i`]: { max } } });
    const search = (keys: number[]): object => keys.length === 1 ? heads.get(keys[0])! : { type: 'alternatives', children: [
        { ...search(keys.slice(0, keys.length >> 1)), condition: below(keys[(keys.length >> 1) - 1]) }, search(keys.slice(keys.length >> 1))] };
    if (looting) files.set(`data/${ns}/loot_table/head.json`, JSON.stringify({ pools: [{ rolls: 1, entries: [search(headRanks)] }] }));
    for (const text of files.values()) if (text.split('\n').some(line => line.length > lineLimit)) throw new Error('한 디스플레이의 프레임 데이터가 mcfunction 한 줄 제한(2,000,000자)을 넘습니다.');
    // Roots numbered by another export of this pack stop (zz/step) and are numbered again when played (zz/p<clip>).
    const stamp = hash([...files.values(), layout]);
    // Slot k is slot k % 8 of page k / 8; pages go to the lanes in turn, so 16 lanes keep 1,024 roots parsed.
    const lanes = 16, slots = 8, empty = '00000000-0000-0000-0000-000000000000';
    const laneIds = Array.from({ length: lanes }, (_, lane) => lane), slotIds = Array.from({ length: slots }, (_, slot) => slot);
    // A cutscene camera steps as clip n + the index of the clip it films (k<clip>), next to the clips.
    const n = baked.clips.length, cameras = baked.clips.flatMap((clip, index) => clip.camera ? [index] : []);
    fn('load', [...['t', 'c', 'i', 'v', 'm', 's', ...cameras.length ? ['k', 'g'] : []].map(id => `scoreboard objectives add ${ns}.${id} dummy`),
        `scoreboard players set #8 ${ns}.m ${slots}`, `scoreboard players set #lanes ${ns}.m ${lanes}`,
        // #n: slots handed out, #live: roots holding one, #c: the next page to sweep. They describe the pages in storage, so a reload keeps them.
        ...['#n', '#live', '#c'].map(name => `scoreboard players add ${name} ${ns}.m 0`),
        // zz/check frees a slot whose UUID has no entity and no score; the empty UUID's score keeps empty slots out.
        `scoreboard players set ${empty} ${ns}.s 0`,
        // The animated passengers' places (p) and ranks (r), first place last, for zz/init.
        ...regrouped ? [] : [`data modify storage ${anim} a set value [${['{p:-1}', ...[...baked.parts].sort((a, b) => b - a).map(part => `{p:${part},r:${rank.get(part)}}`)].join(',')}]`],
        // shortcut: clears only as many frame lists of the oldest storage format as this export has clips, and the playing and waiting lists of older formats; drop once old packs are gone.
        ...baked.clips.map((_, index) => `data remove storage ${anim} c${index}`), ...['run', 'wait', 'f', 'hex', 'u', ...laneIds.map(lane => `p${lane}`)].map(list => `data remove storage ${rt} ${list}`),
        `scoreboard players set #v ${ns}.v ${stamp}`,
        // A disabled pack loses its scheduled sweep.
        `execute if score #live ${ns}.m matches 1.. run schedule function ${ns}:zz/sweep 20t`]);

    // g<lane>: the lane's pages, each {a0..a7: UUID}. They change only when a root takes or frees a slot.
    // An unloaded root keeps its scores (only Scoreboard.entityRemoved drops them), so it keeps its slot and waits where it was.
    fn('tick', laneIds.map(lane => `execute if data storage ${rt} g${lane}[0] run function ${ns}:zz/l${lane}/0`));
    for (const lane of laneIds) {
        fn(`zz/l${lane}/0`, [`data modify storage ${rt} w set from storage ${rt} g${lane}`, `function ${ns}:zz/l${lane}/1`]);
        fn(`zz/l${lane}/1`, [`function ${ns}:zz/s${lane} with storage ${rt} w[-1]`, `data remove storage ${rt} w[-1]`, `execute if data storage ${rt} w[0] run function ${ns}:zz/l${lane}/1`]);
        fn(`zz/s${lane}`, slotIds.map(slot => `$execute as $(a${slot}) run function ${ns}:zz/step`));
    }
    // #k's lane, page and slot, in x for the macros that reach it.
    fn('zz/locate', [`scoreboard players operation #s ${ns}.m = #k ${ns}.m`, `scoreboard players operation #s ${ns}.m %= #8 ${ns}.m`,
        `execute store result storage ${rt} x.s int 1 run scoreboard players get #s ${ns}.m`,
        `scoreboard players operation #g ${ns}.m = #k ${ns}.m`, `scoreboard players operation #g ${ns}.m /= #8 ${ns}.m`,
        `scoreboard players operation #l ${ns}.m = #g ${ns}.m`, `scoreboard players operation #l ${ns}.m %= #lanes ${ns}.m`,
        `execute store result storage ${rt} x.l int 1 run scoreboard players get #l ${ns}.m`,
        `scoreboard players operation #g ${ns}.m /= #lanes ${ns}.m`, `execute store result storage ${rt} x.g int 1 run scoreboard players get #g ${ns}.m`]);
    // A root takes a freed slot (o), or the next one, which may start a page. `return run function` ends the caller only if the function returns.
    fn('zz/claim', [`execute if data storage ${rt} o[0] run return run function ${ns}:zz/reuse`, `function ${ns}:zz/grow`]);
    fn('zz/reuse', [`execute store result score #k ${ns}.m run data get storage ${rt} o[-1]`, `data remove storage ${rt} o[-1]`, `function ${ns}:zz/locate`, 'return 1']);
    fn('zz/grow', [`scoreboard players operation #k ${ns}.m = #n ${ns}.m`, `scoreboard players add #n ${ns}.m 1`, `function ${ns}:zz/locate`,
        `execute if score #s ${ns}.m matches 0 run function ${ns}:zz/page with storage ${rt} x`]);
    fn('zz/page', [`$data modify storage ${rt} g$(l) append value {${slotIds.map(slot => `a${slot}:"${empty}"`).join(',')}}`]);
    fn('zz/put', [`$data modify storage ${rt} g$(l)[$(g)].a$(s) set value "$(u)"`]);
    // Freeing slot #k; with no root left the pages go, so an idle tick only checks the lanes.
    // A camera leaving (its clip ended, or the pack changed) sends its viewer back; it is killed last, as killing drops its scores.
    fn('zz/leave', [`scoreboard players operation #k ${ns}.m = @s ${ns}.s`, `scoreboard players reset @s ${ns}.s`, `function ${ns}:zz/release`,
        ...cameras.length ? [`execute if entity @s[tag=${ns}.cam] run function ${ns}:zz/cut`] : []]);
    fn('zz/release', [`function ${ns}:zz/locate`, `function ${ns}:zz/clear with storage ${rt} x`, `data modify storage ${rt} o append value 0`,
        `execute store result storage ${rt} o[-1] int 1 run scoreboard players get #k ${ns}.m`, `scoreboard players remove #live ${ns}.m 1`,
        `execute if score #live ${ns}.m matches ..0 run function ${ns}:zz/reset`]);
    fn('zz/clear', [`$data modify storage ${rt} g$(l)[$(g)].a$(s) set value "${empty}"`]);
    fn('zz/reset', [...laneIds.map(lane => `data remove storage ${rt} g${lane}`), `data remove storage ${rt} o`, `scoreboard players set #n ${ns}.m 0`, `scoreboard players set #c ${ns}.m 0`]);
    // A killed root cannot free its slot: once a second one page is checked for UUIDs with no entity and no score.
    fn('zz/sweep', [`execute if score #live ${ns}.m matches ..0 run return 0`, `scoreboard players operation #p ${ns}.m = #n ${ns}.m`, `scoreboard players add #p ${ns}.m ${slots - 1}`,
        `scoreboard players operation #p ${ns}.m /= #8 ${ns}.m`, `execute if score #c ${ns}.m >= #p ${ns}.m run scoreboard players set #c ${ns}.m 0`,
        `scoreboard players operation #k ${ns}.m = #c ${ns}.m`, `scoreboard players operation #k ${ns}.m *= #8 ${ns}.m`, `scoreboard players operation #base ${ns}.m = #k ${ns}.m`,
        `scoreboard players add #c ${ns}.m 1`, `function ${ns}:zz/locate`, `function ${ns}:zz/sweep_page with storage ${rt} x`,
        `execute if score #live ${ns}.m matches 1.. run schedule function ${ns}:zz/sweep 20t`]);
    fn('zz/sweep_page', [`$function ${ns}:zz/check with storage ${rt} g$(l)[$(g)]`]);
    fn('zz/check', slotIds.map(slot => `$execute unless entity $(a${slot}) unless score $(a${slot}) ${ns}.s matches 0.. run function ${ns}:zz/drop {i:${slot}}`));
    fn('zz/drop', [`$scoreboard players set #k ${ns}.m $(i)`, `scoreboard players operation #k ${ns}.m += #base ${ns}.m`, `function ${ns}:zz/release`]);
    // One clip tick of a playing root (c: its clip, -1 when stopped).
    const clips = [...baked.clips.keys(), ...cameras.map(index => n + index)];
    const clipFunction = (index: number) => index < n ? `${ns}:c${index}/d` : `${ns}:k${index - n}`;
    if (clips.length > 8) tree('zz/clip', `${ns}.c`, clips, clipFunction);
    fn('zz/step', [`execute unless score @s ${ns}.v = #v ${ns}.v run function ${ns}:zz/stop`, `scoreboard players add @s ${ns}.t 1`,
        ...clips.length > 8 ? [`function ${ns}:zz/clip`] : clips.map(index => `execute if score @s ${ns}.c matches ${index} run function ${clipFunction(index)}`),
        `execute unless score @s ${ns}.c matches 0.. run function ${ns}:zz/leave`]);
    // A run's passengers come in summon order, so each takes the next entry.
    // shortcut: a part removed alone during playback shifts the rest of its run, re-summon the model to recover.
    for (const [kind, line] of [['t', `data modify entity @s transformation set from storage ${rt} q[-1].t`], ['m', `data modify entity @s {} merge from storage ${rt} q[-1]`]]) {
        fn(`zz/take_${kind}`, [line, `data remove storage ${rt} q[-1]`]);
    }
    if (swaps) {
        fn('zz/ride', ['$ride @s mount $(u)']);
        fn('zz/self', [`scoreboard players operation #k ${ns}.m = @s ${ns}.s`, `function ${ns}:zz/locate`, `function ${ns}:zz/read with storage ${rt} x`]);
        fn('zz/read', [`$data modify storage ${rt} u.u set from storage ${rt} g$(l)[$(g)].a$(s)`]);
    }

    // The root's UUID as a selector string: an item name resolving "@s" to the root carries it as its insertion. A throwaway item_display
    // holds the item, since reading the root's own NBT saves all its passengers (simulator, 133 parts: 0.73 -> 0.05 ms per call).
    // `at @s`: the command may run far from the root, where the chunks are not loaded and the display could not be found.
    const holder = '7b1d2c3e-0-0-0-1';
    fn('zz/uuid', [`execute at @s run summon item_display ~ ~ ~ {UUID:[I;2065509438,0,0,1],view_range:0f,item:{id:"minecraft:stone"}}`,
        `item modify entity ${holder} contents {type:"minecraft:set_name",entity:"this",name:{selector:"@s"}}`,
        `data modify storage ${rt} u.u set from entity ${holder} item.components."minecraft:custom_name".insertion`, `kill ${holder}`]);
    // Parts are found by the order they were summoned in, so they are numbered before anything is replaced: #p counts the passengers,
    // #h is the next animated passenger's place. Regrouped displays ride by rank, the still ones on the last seats, so counting is enough.
    // Loot entries carry ns.h, given by rank once numbered, only when some list mixes them with other entries.
    const count = `store result score @s ${ns}.i run scoreboard players add #p ${ns}.i 1`;
    fn('zz/init', [...regrouped ? [] : [`execute ${riders} run scoreboard players reset @s ${ns}.i`], ...looting ? [`execute ${riders} run tag @s remove ${ns}.h`] : [],
        ...regrouped ? [`scoreboard players set #p ${ns}.i -1`, `execute on passengers ${count}`, `scoreboard players set #p ${ns}.i -1`,
            `execute on passengers${still ? ` if score @s ${ns}.i matches ..${starts.length - 1}` : ''} on passengers ${count}`]
            : [`scoreboard players set #p ${ns}.i 0`,
                `data modify storage ${rt} n set from storage ${anim} a`, `execute store result score #h ${ns}.i run data get storage ${rt} n[-1].p`,
                `execute ${riders} run function ${ns}:zz/number`],
        ...(tagging ? consecutive(headRanks) : []).map(([low, high]) => `${reach(low, high)} run tag @s add ${ns}.h`),
        `scoreboard players operation @s ${ns}.v = #v ${ns}.v`]);
    if (!regrouped) {
        fn('zz/number', [`execute if score #p ${ns}.i = #h ${ns}.i run function ${ns}:zz/own`, `scoreboard players add #p ${ns}.i 1`]);
        fn('zz/own', [`execute store result score @s ${ns}.i run data get storage ${rt} n[-1].r`, `data remove storage ${rt} n[-1]`,
            `execute store result score #h ${ns}.i run data get storage ${rt} n[-1].p`]);
    }

    fn('summon', [summon]);
    // Parts stand where the root stands, so `@n[type=...]` often picks a part; ns:part (rides something, carries nothing) sends it to the root.
    const properties = (predicate: object) => ({ type: 'minecraft:entity_properties', entity: 'this', predicate });
    files.set(`data/${ns}/predicate/part.json`, JSON.stringify({ type: 'minecraft:all_of', terms: [properties({ 'minecraft:vehicle': {} }),
        { type: 'minecraft:inverted', term: properties({ 'minecraft:passenger': {} }) }] }));
    // With expansion, ns:root (carries a passenger that carries one) tells the root from a sub-parent; anything else carrying is a sub-parent.
    if (expandRoot) files.set(`data/${ns}/predicate/root.json`, JSON.stringify(properties({ 'minecraft:passenger': { 'minecraft:passenger': {} } })));
    const onRoot = (body: string, condition = '') => expandRoot
        ? [`execute if predicate ${ns}:part on vehicle on vehicle${condition} run function ${ns}:${body}`,
            `execute unless predicate ${ns}:part unless predicate ${ns}:root on vehicle${condition} run function ${ns}:${body}`,
            `execute if predicate ${ns}:root${condition} run function ${ns}:${body}`]
        : [`execute if predicate ${ns}:part on vehicle${condition} run function ${ns}:${body}`,
            `execute unless predicate ${ns}:part${condition} run function ${ns}:${body}`];
    // A root first played, or numbered by another export of this pack, is numbered here. Its first frame is the next tick.
    names.forEach((name, index) => {
        fn(`play/${name}`, onRoot(`zz/p${index}`));
        // The layout tags are only looked at when the numbers are out of date.
        fn(`zz/p${index}`, [`execute unless score @s ${ns}.v = #v ${ns}.v ${regrouped ? 'unless' : 'if'} entity @s[tag=${regrouped ? layout : seated}] run return run function ${ns}:zz/stale`,
            `execute unless score @s ${ns}.v = #v ${ns}.v run function ${ns}:zz/init`, `execute unless score @s ${ns}.s matches 0.. run function ${ns}:zz/add`,
            `scoreboard players set @s ${ns}.c ${index}`, `scoreboard players set @s ${ns}.t -1`, `tag @s add ${ns}.on`]);
    });
    fn('zz/stale', [`tellraw @a ${JSON.stringify({ text: `[${ns}] 이 모델은 다른 좌석 배치로 소환되어 재생할 수 없습니다. ${ns}:remove 로 지우고 ${ns}:summon 으로 다시 소환해 주세요.`, color: 'yellow' })}`, 'return 1']);
    // s: the root's slot until zz/step frees it, so playing again, or right after stop, takes no second one.
    fn('zz/add', [`function ${ns}:zz/uuid`, `function ${ns}:zz/claim`, `data modify storage ${rt} x.u set from storage ${rt} u.u`, `function ${ns}:zz/put with storage ${rt} x`,
        `scoreboard players operation @s ${ns}.s = #k ${ns}.m`, `scoreboard players add #live ${ns}.m 1`,
        `execute if score #live ${ns}.m matches 1 run schedule function ${ns}:zz/sweep 20t`]);
    // cutscene/<clip> plays the clip and puts the player nearest the command (@p) in spectator mode, watching an empty item_display
    // (the camera) that tps move along the camera's path (cameraShots); teleport_duration lets the client glide between them.
    // The camera steps in a slot like a root (k<clip>, its tick in .t). At its end the player gets back its place and game mode.
    // shortcut: a viewer offline at the end stays a spectator holding its .k score, so cutscenes skip it; reset .k by hand for now.
    // shortcut: the client ignores the spectate when the camera starts outside the viewer's entity tracking range (~160 blocks).
    const offset = (value: number) => value ? `~${value / 1e4}` : '~';
    for (const index of cameras) {
        const views = baked.clips[index].camera!, end = views.length - 1, shots = cameraShots(views);
        const order = new Map(shots.map((shot, position) => [shot.tick, position])), ticks = [...new Set([...order.keys(), end])];
        for (const tick of ticks) {
            const position = order.get(tick), shot = position === undefined ? undefined : shots[position];
            const lines: string[] = [];
            if (shot) {
                const [x, y, z, yaw, pitch] = views[shot.aim], last = views[position ? shots[position - 1].aim : 0], next = shots[position! + 1];
                const moved = [x, y, z].map((value, axis) => offset(view(value) - view(last[axis])));
                lines.push(moved.every(part => part === '~') ? `rotate @s ${angle(yaw)} ${angle(pitch)}` : `execute at @s run tp @s ${moved.join(' ')} ${angle(yaw)} ${angle(pitch)}`);
                // A glide set here is the next tp's: ServerEntity sends the move before the entity data.
                if (next && next.glide !== shot.glide) lines.push(`data modify entity @s teleport_duration set value ${next.glide}`);
            }
            fn(`k${index}/${tick}`, [...lines, ...tick === end ? [`function ${ns}:zz/stop`] : []]);
        }
        tree(`k${index}/d`, `${ns}.t`, ticks, tick => `${ns}:k${index}/${tick}`);
        fn(`k${index}`, [`function ${ns}:zz/hold`, `function ${ns}:k${index}/d`]);
        const [x, y, z, yaw, pitch] = views[0], at = [x, y, z].map(value => offset(view(value))).join(' ');
        fn(`zz/q${index}`, [`execute as @p unless score @s ${ns}.k matches 1.. run function ${ns}:zz/view`, `execute unless entity @a[tag=${ns}.w] run return 0`,
            `function ${ns}:zz/p${index}`, `scoreboard players set #q ${ns}.m ${n + index}`,
            `execute at @s run summon item_display ${at} {Rotation:[${angle(yaw)}f,${angle(pitch)}f],teleport_duration:${shots[0]?.glide ?? 3},Tags:["${ns}.cam","${ns}.new"]}`,
            `execute at @s positioned ${at} as @n[type=item_display,tag=${ns}.new,distance=..0.01] run function ${ns}:zz/cam`]);
        fn(`cutscene/${names[index]}`, onRoot(`zz/q${index}`));
    }
    if (cameras.length) {
        // The viewer: a new id in .k, its game mode in .g, and its place in ${rt} b.v<id>.
        fn('zz/view', [`scoreboard players add #n ${ns}.k 1`, `scoreboard players operation @s ${ns}.k = #n ${ns}.k`,
            `execute store result score @s ${ns}.g run data get entity @s playerGameType`,
            `execute store result storage ${rt} v.k int 1 run scoreboard players get @s ${ns}.k`,
            ...['x', 'y', 'z'].map((axis, index) => `data modify storage ${rt} v.${axis} set from entity @s Pos[${index}]`),
            `data modify storage ${rt} v.a set from entity @s Rotation[0]`, `data modify storage ${rt} v.b set from entity @s Rotation[1]`,
            `data modify storage ${rt} v.d set from entity @s Dimension`, `function ${ns}:zz/keep with storage ${rt} v`,
            'gamemode spectator', `tag @s add ${ns}.w`]);
        fn('zz/keep', [`$data modify storage ${rt} b.v$(k) set from storage ${rt} v`]);
        fn('zz/cam', [`tag @s remove ${ns}.new`, `scoreboard players operation @s ${ns}.k = #n ${ns}.k`, `spectate @s @a[tag=${ns}.w,limit=1]`,
            `tag @a[tag=${ns}.w] remove ${ns}.w`, `scoreboard players operation @s ${ns}.v = #v ${ns}.v`, `function ${ns}:zz/add`,
            `scoreboard players operation @s ${ns}.c = #q ${ns}.m`, `scoreboard players set @s ${ns}.t -1`]);
        // Sneaking stops spectating, so the viewer is put back each tick (spectating the same entity again does nothing).
        fn('zz/hold', [`scoreboard players operation #id ${ns}.k = @s ${ns}.k`, `execute as @a if score @s ${ns}.k = #id ${ns}.k run tag @s add ${ns}.w`,
            `spectate @s @a[tag=${ns}.w,limit=1]`, `tag @a[tag=${ns}.w] remove ${ns}.w`]);
        fn('zz/cut', [`scoreboard players operation #id ${ns}.k = @s ${ns}.k`, `execute as @a if score @s ${ns}.k = #id ${ns}.k run function ${ns}:zz/back`, 'kill @s']);
        fn('zz/back', ['spectate', `execute store result storage ${rt} v.k int 1 run scoreboard players get @s ${ns}.k`, `function ${ns}:zz/home with storage ${rt} v`,
            ...['survival', 'creative', 'adventure'].map((mode, value) => `execute if score @s ${ns}.g matches ${value} run gamemode ${mode}`),
            `scoreboard players reset @s ${ns}.k`, `scoreboard players reset @s ${ns}.g`]);
        fn('zz/home', [`$function ${ns}:zz/go with storage ${rt} b.v$(k)`, `$data remove storage ${rt} b.v$(k)`]);
        fn('zz/go', ['$execute in $(d) run tp @s $(x) $(y) $(z) $(a) $(b)']);
    }
    fn('stop', onRoot('zz/stop', ` if entity @s[tag=${ns}.on]`));
    fn('zz/stop', [`scoreboard players set @s ${ns}.c -1`, `tag @s remove ${ns}.on`]);
    fn('remove', onRoot('zz/remove'));
    fn('zz/remove', [`execute if score @s ${ns}.s matches 0.. run function ${ns}:zz/leave`, 'execute on passengers on passengers run kill @s', 'execute on passengers run kill @s', 'kill @s']);
    for (const tag of ['load', 'tick']) files.set(`data/minecraft/tags/function/${tag}.json`, JSON.stringify({ values: [`${ns}:${tag}`] }));
    files.set('pack.mcmeta', JSON.stringify({ pack: { description: `${ns} animation (PDE)`, min_format: dataFormat, max_format: dataFormat } }));
    files.set('README.txt', [`function ${ns}:summon — 모델 소환`, '아래 함수는 소환된 부모 엔티티로 실행합니다 (execute as <부모> run function ...).',
        ...names.map((name, index) => `function ${ns}:play/${name} — "${baked.clips[index].name}" 재생 (엔티티마다 실행한 틱부터 따로 재생)`),
        ...cameras.map(index => `function ${ns}:cutscene/${names[index]} — "${baked.clips[index].name}" 컷씬: 재생하며 명령 위치에서 가장 가까운 플레이어(@p)가 카메라를 관전하고, 끝나면 원래 위치와 게임 모드로 돌아갑니다 (특정 플레이어: execute as <부모> at <플레이어> run ...)`),
        `function ${ns}:stop — 정지`, `function ${ns}:remove — 정지 후 제거 (재생 중인 부모는 kill 대신 이 함수로 지워 주세요)`,
        '파츠가 많은 모델을 여러 개 재생하면 게임 규칙 max_command_sequence_length 를 올려야 할 수 있습니다.',
        '타입이 바뀌는 파츠가 있는 모델은 데이터팩을 다시 내보낸 뒤 다시 소환해 주세요.',
        '좌석 옵션을 바꾸거나 움직임별 좌석으로 다시 내보낼 때는, 소환해 둔 모델을 먼저 remove 로 지우고 내보낸 뒤 다시 소환해 주세요.'].join('\n') + '\n');
    return files;
}

const view = (value: number) => Math.round(value * 1e4);
const angle = (value: number) => Math.round(value * 1e3) / 1e3;

/**
 * The tps that move a cutscene camera along `views` (one per game tick): at `tick` to views[aim], gliding `glide` ticks.
 * 26.3 sends a display's rotation as a byte (ServerEntity: Mth.packDegrees, 1/256 turn) and its position once it moved 2^-8.5 block,
 * so a tp goes only where the client would see the view change (a key). Its glide spans the ticks the path took to get there:
 * a slow turn glides from byte to byte instead of jumping 1.4° at a time, a move glides at least 3 ticks so packets that land in
 * one client tick drop no step, and a jump between holds (a step key) cuts with no glide. The client glides linearly
 * (LinearInterpolationHandler), so a tp aims glide - 1 ticks ahead and the view trails the path by one tick whatever the glide.
 * shortcut: a camera that moves while it turns slowly gets a tp every tick, so it still turns in byte steps; full-precision
 * rotation (ClientboundEntityPositionSyncPacket, sent when OnGround flips) would fix that.
 * shortcut: a jump while the camera moves glides 3 ticks instead of cutting.
 */
export function cameraShots(views: number[][]): { tick: number; aim: number; glide: number }[] {
    const end = views.length - 1, packed = (value: number) => Math.floor(angle(value) * 256 / 360);
    // still: the tp would not move from the tick before (the summon and past the end count as still).
    const still = (tick: number) => tick < 1 || tick > end || views[tick].every((value, axis) =>
        axis < 3 ? view(value) === view(views[tick - 1][axis]) : angle(value) === angle(views[tick - 1][axis]));
    const keys: number[] = [];
    for (let tick = 1, last = views[0]; tick <= end; tick++) {
        const next = views[tick];
        if ((next[0] - last[0]) ** 2 + (next[1] - last[1]) ** 2 + (next[2] - last[2]) ** 2 < 2 ** -17
            && packed(next[3]) === packed(last[3]) && packed(next[4]) === packed(last[4])) continue;
        keys.push(tick);
        last = next;
    }
    const shots: { tick: number; aim: number; glide: number }[] = [];
    let from = 0, sent = -1; // the last tp's key and tick; the summon is tick -1
    keys.forEach((key, position) => {
        let start = key - 1;
        while (start > from && !still(start)) start--;
        const cut = still(key - 1) && still(key + 1), wanted = key + 1 - (cut ? 0 : Math.min(59, Math.max(3, key - start)));
        // Too early for the first tick: the next key's tp aims past this one.
        if (wanted <= sent && keys[position + 1] === key + 1) return;
        const tick = Math.min(end, Math.max(sent + 1, wanted));
        shots.push({ tick, aim: key, glide: cut ? 0 : key + 1 - tick });
        from = key;
        sent = tick;
    });
    return shots;
}

export function zipAnimationDatapack(files: Map<string, string>): Uint8Array {
    return zipSync(Object.fromEntries([...files].map(([name, text]) => [name, strToU8(text)])));
}
