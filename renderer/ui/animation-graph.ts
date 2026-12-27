import { channelHandles, channelKeys, curveAmount, isDisplayReplacement, keyChannelValues, keyCurve, sampleChannelValues, type AnimationChannel, type AnimationKey, type AnimationTrack } from '../animation/animation-data';
import { toBezierCurve, type AnimationCurve, type CurveTarget } from '../animation/animation-curve';
import { matchesShortcut } from '../controls/input/shortcuts';

// Least height of a graph row; the rows share whatever more the panel has.
export const graphHeight = 100;
const graphPadding = 14;
export type GraphChannel = AnimationChannel | 'all';
export type GraphLayout = ReturnType<typeof animationGraphLayout>;
export type HandleSide = 'left' | 'right';
export type GraphActions = {
    beginCurveDrag(event: PointerEvent, key: AnimationKey, target: CurveTarget): void;
    editCurve(key: AnimationKey, target: CurveTarget, dx: number, dy: number): void;
    removePoint(key: AnimationKey, point: number): void;
    beginHandleDrag(event: PointerEvent, key: AnimationKey, axis: number, side: HandleSide): void;
    setHandle(key: AnimationKey, axis: number, side: HandleSide, position: [number, number]): void;
    pickAxis(axis: number): void;
};
const axisNames = ['X', 'Y', 'Z'];

// Presets and point curves show every point; plain Bezier curves keep their two handles.
function curvePoints(curve: AnimationCurve | undefined) {
    return curve === undefined || curve === 'step' || curve === 'bezier' || Array.isArray(curve) ? undefined : toBezierCurve(curve).points;
}

/** `axis` is the active one; overlay also draws the channel's other axes, normalize fits each drawn axis to the row by itself. */
/** `period`: the clip's clipLoopTicks when it loops, so the curves and handles match playback across the loop. */
/** `held`: the `ranges` a drag started with; they only grow, so what is dragged stays under the pointer. `samples`: each key's incoming segment, evenly spaced. */
export function animationGraphLayout(track: AnimationTrack, channel: GraphChannel, axis: number, rate = 20, overlay = false, normalize = false, period?: number,
    { height = graphHeight, pixelsPerTick = 6, held }: { height?: number; pixelsPerTick?: number; held?: number[][] } = {}) {
    const axes = channel === 'all' || !overlay ? [axis] : [0, 1, 2];
    const firstTick = track.keys[0]?.tick ?? 0;
    const duration = (track.keys[track.keys.length - 1]?.tick ?? firstTick) - firstTick || 1;
    const value = (key: AnimationKey, at = axis) => channel === 'all' ? (key.tick - firstTick) / duration * 100 : keyChannelValues(key, channel, key.tick, rate)[at];
    const entries = channelKeys(track.keys, channel);
    const handles = channel === 'all' ? undefined : channelHandles(track.keys, channel, rate, period);
    const values = axes.map(() => [] as number[]), samples = new Map<AnimationKey, number[][]>();
    entries.forEach((key, index) => {
        if (index === 0) { axes.forEach((at, slot) => values[slot].push(value(key, at))); return; }
        const previous = entries[index - 1], curve = keyCurve(key, channel);
        const ticks = key.tick - previous.tick, steps = Math.min(48, Math.max(2, Math.ceil(ticks * pixelsPerTick / 8)));
        const segment = Array.from({ length: steps + 1 }, (_, step) => channel === 'all' ? [value(previous) + (value(key) - value(previous)) * curveAmount(curve, step / steps)]
            : sampleChannelValues(track.keys, channel, previous.tick + ticks * step / steps, rate, undefined, period));
        samples.set(key, segment);
        for (const sample of segment) axes.forEach((at, slot) => values[slot].push(sample[at]));
        // Handles can reach beyond the sampled curve; keep them inside the row too.
        if (curve === 'bezier' && handles) axes.forEach((at, slot) => values[slot].push(handles[index - 1].right[at][1], handles[index].left[at][1]));
        else {
            const controls = Array.isArray(curve) ? [curve[1], curve[3]] : curvePoints(curve)?.flatMap(point => [point.y, point.in?.[1] ?? 0, point.out?.[1] ?? 0]) ?? [];
            axes.forEach((at, slot) => { for (const amount of controls) values[slot].push(value(previous, at) + (value(key, at) - value(previous, at)) * amount); });
        }
    });
    const bounds = values.map(list => list.reduce(([min, max], entry) => [Math.min(min, entry), Math.max(max, entry)], [Infinity, -Infinity]));
    const [low, high] = bounds.reduce(([min, max], [low, high]) => [Math.min(min, low), Math.max(max, high)], channel === 'all' ? [0, 100] : [Infinity, -Infinity]);
    // At least one unit tall, so rounding noise on a still axis does not fill the row.
    const margin = Math.max(0, 1 - (high - low)) / 2, shared = [low - margin, high + margin];
    const ranges = bounds.map(([min, max], slot) => {
        const fit = !normalize || !Number.isFinite(min) ? shared : max - min > 1e-9 ? [min, max] : [min - 1, max + 1];
        return held ? [Math.min(fit[0], held[slot][0]), Math.max(fit[1], held[slot][1])] : fit;
    });
    const range = (at: number) => ranges[Math.max(0, axes.indexOf(at))];
    const unitsPerPixel = (at = axis) => (range(at)[1] - range(at)[0]) / (height - 2 * graphPadding);
    const [minimum, maximum] = range(axis);
    // Grid values 1, 2 or 5 × 10ⁿ apart, at least 24 pixels from each other.
    const least = 24 * unitsPerPixel(), magnitude = 10 ** Math.floor(Math.log10(least));
    const step = ([1, 2, 5].find(value => value * magnitude >= least) ?? 10) * magnitude;
    const first = Math.ceil(minimum / step - 1e-6), count = Math.floor(maximum / step + 1e-6) - first + 1;
    const ticks = Array.from({ length: count }, (_, index) => Number(((first + index) * step).toPrecision(12)));
    return { channel, axis, axes, rate, height, samples, ranges, minimum, maximum, ticks, value, handles, unitsPerPixel,
        unit: channel === 'all' ? '%' : channel === 'rotation' ? '°' : '', ownScale: normalize && axes.length > 1,
        y: (value: number, at = axis) => height - graphPadding - (value - range(at)[0]) / unitsPerPixel(at) };
}

export function renderAnimationGraph(lane: HTMLElement, track: AnimationTrack, pixelsPerTick: number, layout: GraphLayout,
    selected: Set<number> | undefined, actions: GraphActions): void {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('animation-graph'); svg.classList.toggle('axis-colored', layout.channel !== 'all'); svg.setAttribute('aria-hidden', 'true');
    const path = (d: string, className: string) => {
        const element = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        element.setAttribute('d', d); element.setAttribute('class', className); svg.append(element);
        return element;
    };
    svg.setAttribute('width', '100%'); svg.setAttribute('height', String(layout.height));
    for (const tick of layout.ticks) {
        const top = String(layout.y(tick)), line = document.createElementNS(svg.namespaceURI, 'line');
        line.setAttribute('x2', '100%'); line.setAttribute('y1', top); line.setAttribute('y2', top);
        line.setAttribute('class', `animation-graph-grid${tick === (layout.channel === 'scale' ? 1 : 0) ? ' rest' : ''}`); svg.append(line);
    }
    const entries = channelKeys(track.keys, layout.channel);
    // The active axis last, so its curve and handles stay on top where curves meet.
    for (const axis of [...layout.axes].sort((a, b) => Number(a === layout.axis) - Number(b === layout.axis))) {
        const active = axis === layout.axis;
        const y = (key: AnimationKey) => layout.y(layout.value(key, axis), axis);
        for (let index = 1; index < entries.length; index++) {
            const previous = entries[index - 1], key = entries[index];
            const x1 = previous.tick * pixelsPerTick, x2 = key.tick * pixelsPerTick;
            const y1 = y(previous), y2 = y(key);
            const interpolation = keyCurve(key, layout.channel);
            if (interpolation === 'step' || (layout.channel === 'rotation' || layout.channel === 'scale') && isDisplayReplacement(track.keys, track.keys.indexOf(key))) {
                path(`M${x1} ${y1} H${x2}`, `animation-graph-hold axis-${axis}`);
                continue;
            }
            let d = `M${x1} ${y1}`;
            const samples = layout.samples.get(key)!;
            for (let i = 1; i < samples.length; i++) d += ` L${x1 + (x2 - x1) * i / (samples.length - 1)} ${layout.y(samples[i][axis], axis)}`;
            path(d, `animation-graph-curve axis-${axis}${active ? ' active' : ''}`);
            if (!active) {
                path(d, 'animation-graph-pick').onpointerdown = event => { event.stopPropagation(); actions.pickAxis(axis); };
                continue;
            }
            const hit = path(d, 'animation-graph-hit');
            hit.dataset.tick = String(key.tick);
            hit.onpointerdown = event => actions.beginCurveDrag(event, key,
                event.clientX - svg.getBoundingClientRect().left < (x1 + x2) / 2 ? 0 : 2);
            if (interpolation === 'bezier' || !selected?.has(key.tick) && !selected?.has(previous.tick)) continue;
            const at = (x: number, y: number) => [x1 + (x2 - x1) * x, y1 + (y2 - y1) * y];
            const control = (target: CurveTarget, [x, top]: number[], from: number[] | undefined, label: string) => {
                const point = typeof target === 'object' && !target.handle;
                if (from) path(`M${from[0]} ${from[1]} L${x} ${top}`, 'animation-graph-tangent');
                const button = document.createElement('button'); button.type = 'button';
                button.className = point ? 'animation-curve-handle animation-curve-point' : 'animation-curve-handle';
                button.dataset.tick = String(key.tick);
                if (typeof target === 'number') button.dataset.handle = String(target);
                else { button.dataset.point = String(target.point); if (target.handle) button.dataset.side = target.handle; }
                button.style.left = `${x}px`; button.style.top = `${top}px`;
                button.setAttribute('aria-label', `${key.tick}틱 ${label}`);
                button.title = point ? '드래그 또는 방향키로 곡선 점 이동 · 삭제 단축키로 점 제거' : '드래그 또는 방향키로 선택 채널의 곡선 조절';
                button.onpointerdown = event => actions.beginCurveDrag(event, key, target);
                button.onkeydown = event => {
                    if (point && matchesShortcut(event, 'deleteSelection')) {
                        event.preventDefault(); event.stopPropagation();
                        actions.removePoint(key, (target as { point: number }).point);
                        return;
                    }
                    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
                    event.preventDefault(); event.stopPropagation();
                    actions.editCurve(key, target, event.key === 'ArrowLeft' ? -.05 : event.key === 'ArrowRight' ? .05 : 0,
                        (event.key === 'ArrowUp' ? .05 : event.key === 'ArrowDown' ? -.05 : 0) * (y2 > y1 ? -1 : 1));
                };
                lane.append(button);
            };
            const points = curvePoints(interpolation);
            if (!points) {
                const curve = Array.isArray(interpolation) ? interpolation : [1 / 3, 1 / 3, 2 / 3, 2 / 3];
                for (const handle of [0, 2] as const) control(handle, at(curve[handle], curve[handle + 1]),
                    handle === 0 ? [x1, y1] : [x2, y2], `${handle === 0 ? '시작' : '끝'} 곡선 핸들`);
                continue;
            }
            for (const [index, point] of points.entries()) {
                const anchor = at(point.x, point.y);
                if (point.in) control({ point: index, handle: 'in' }, at(...point.in), anchor, `곡선 점 ${index} 들어오는 핸들`);
                if (point.out) control({ point: index, handle: 'out' }, at(...point.out), anchor, `곡선 점 ${index} 나가는 핸들`);
                if (index > 0 && index < points.length - 1) control({ point: index }, anchor, undefined, `곡선 점 ${index}`);
            }
        }
        // Value handles of the selected keys beside Bezier segments, as Blender shows the selected keys' handles.
        if (active) entries.forEach((key, index) => {
            if (!layout.handles || !selected?.has(key.tick)) return;
            const sides: HandleSide[] = [];
            if (index > 0 && keyCurve(key, layout.channel) === 'bezier') sides.push('left');
            if (index < entries.length - 1 && keyCurve(entries[index + 1], layout.channel) === 'bezier') sides.push('right');
            for (const side of sides) {
                const [tick, value] = layout.handles[index][side][axis];
                const anchor = side === 'left' ? keyChannelValues(key, layout.channel as AnimationChannel, key.tick, layout.rate, 0, true)[axis] : layout.value(key, axis);
                const x = tick * pixelsPerTick, top = layout.y(value, axis);
                path(`M${key.tick * pixelsPerTick} ${layout.y(anchor, axis)} L${x} ${top}`, `animation-graph-handle-line axis-${axis}`);
                const button = document.createElement('button'); button.type = 'button';
                button.className = 'animation-curve-handle animation-value-handle';
                Object.assign(button.dataset, { tick: String(key.tick), axis: String(axis), valueSide: side });
                button.style.left = `${x}px`; button.style.top = `${top}px`;
                button.setAttribute('aria-label', `${key.tick}틱 ${axisNames[axis]} ${side === 'left' ? '들어오는' : '나가는'} 베지어 핸들`);
                button.title = '드래그: 핸들 이동 (자동·Catmull-Rom 핸들은 정렬, 벡터 핸들은 자유로 바뀝니다) · ↑↓: 값 조절';
                button.onpointerdown = event => actions.beginHandleDrag(event, key, axis, side);
                button.onkeydown = event => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                    event.preventDefault(); event.stopPropagation();
                    actions.setHandle(key, axis, side, [tick, value + (event.key === 'ArrowUp' ? 4 : -4) * layout.unitsPerPixel(axis)]);
                };
                lane.append(button);
            }
        });
    }
    lane.prepend(svg);
}

/** Fills the row's fixed cell: the grid's values along its right edge and a button per axis, which shows the value at the playhead. */
export function renderGraphScale(part: HTMLElement, layout: GraphLayout, pickAxis: GraphActions['pickAxis']): void {
    for (const tick of layout.ticks) {
        const label = document.createElement('span'); label.className = 'animation-graph-value';
        label.textContent = `${layout.ownScale ? `${axisNames[layout.axis]} ` : ''}${tick}${layout.unit}`;
        label.style.top = `${layout.y(tick)}px`; part.append(label);
    }
    const legend = document.createElement('div'); legend.className = 'animation-graph-legend';
    legend.style.left = part.style.paddingLeft; part.append(legend);
    if (layout.channel === 'all') { legend.textContent = '이동·회전·크기 진행률'; return; }
    for (const [axis, name] of axisNames.entries()) {
        const button = document.createElement('button'); button.type = 'button'; button.className = `axis-${axis}`;
        button.dataset.graphAxis = String(axis); button.title = `${name}축 곡선 편집 · 현재 틱의 값`;
        button.setAttribute('aria-pressed', String(axis === layout.axis));
        button.append(name, document.createElement('span'));
        button.onclick = () => pickAxis(axis);
        legend.append(button);
    }
}

export function syncGraphValues(row: HTMLElement, track: AnimationTrack, channel: GraphChannel, tick: number, rate?: number, period?: number): void {
    if (channel === 'all') return;
    const values = sampleChannelValues(track.keys, channel, tick, rate, undefined, period);
    row.querySelectorAll('.animation-graph-legend button > span').forEach((value, axis) => {
        value.textContent = `${Number(values[axis].toFixed(3))}${channel === 'rotation' ? '°' : ''}`;
    });
}
