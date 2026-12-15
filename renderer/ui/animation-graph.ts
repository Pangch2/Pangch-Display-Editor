import { channelHandles, channelKeys, curveAmount, isDisplayReplacement, keyChannelValues, keyCurve, sampleChannelValues, type AnimationChannel, type AnimationKey, type AnimationTrack } from '../animation/animation-data';
import { toBezierCurve, type AnimationCurve, type CurveTarget } from '../animation/animation-curve';
import { matchesShortcut } from '../controls/input/shortcuts';

export const graphHeight = 100;
export type GraphChannel = AnimationChannel | 'all';
export type GraphLayout = ReturnType<typeof animationGraphLayout>;
export type HandleSide = 'left' | 'right';
export type GraphActions = {
    beginCurveDrag(event: PointerEvent, key: AnimationKey, target: CurveTarget): void;
    editCurve(key: AnimationKey, target: CurveTarget, dx: number, dy: number): void;
    removePoint(key: AnimationKey, point: number): void;
    beginHandleDrag(event: PointerEvent, key: AnimationKey, axis: number, side: HandleSide): void;
    setHandle(key: AnimationKey, axis: number, side: HandleSide, position: [number, number]): void;
};
const axisNames = ['X', 'Y', 'Z'];

// Presets and point curves show every point; plain Bezier curves keep their two handles.
function curvePoints(curve: AnimationCurve | undefined) {
    return curve === undefined || curve === 'step' || curve === 'bezier' || Array.isArray(curve) ? undefined : toBezierCurve(curve).points;
}

/** `axis` is the active one; overlay also draws the channel's other axes, normalize fits each drawn axis to the row by itself. */
/** `period`: the clip's clipLoopTicks when it loops, so the curves and handles match playback across the loop. */
export function animationGraphLayout(track: AnimationTrack | undefined, channel: GraphChannel, axis: number, rate = 20, overlay = false, normalize = false, period?: number) {
    const axes = channel === 'all' || !overlay ? [axis] : [0, 1, 2];
    const firstTick = track?.keys[0]?.tick ?? 0;
    const duration = (track?.keys[track.keys.length - 1]?.tick ?? firstTick) - firstTick || 1;
    const value = (key: AnimationKey, at = axis) => channel === 'all' ? (key.tick - firstTick) / duration * 100 : keyChannelValues(key, channel, key.tick, rate)[at];
    const entries = channelKeys(track?.keys ?? [], channel);
    const handles = channel === 'all' ? undefined : channelHandles(track?.keys ?? [], channel, rate, period);
    const values = axes.map(() => [] as number[]);
    entries.forEach((key, index) => {
        if (index === 0) { axes.forEach((at, slot) => values[slot].push(value(key, at))); return; }
        const previous = entries[index - 1], curve = keyCurve(key, channel);
        for (let sample = 0; sample <= 24; sample++) {
            const sampled = channel === 'all' ? undefined : sampleChannelValues(track!.keys, channel, previous.tick + (key.tick - previous.tick) * sample / 24, rate, undefined, period);
            axes.forEach((at, slot) => values[slot].push(sampled?.[at] ?? value(previous) + (value(key) - value(previous)) * curveAmount(curve, sample / 24)));
        }
        // Handles can reach beyond the sampled curve; keep them inside the row too.
        if (curve === 'bezier' && handles) axes.forEach((at, slot) => values[slot].push(handles[index - 1].right[at][1], handles[index].left[at][1]));
        else {
            const controls = Array.isArray(curve) ? [curve[1], curve[3]] : curvePoints(curve)?.flatMap(point => [point.y, point.in?.[1] ?? 0, point.out?.[1] ?? 0]) ?? [];
            axes.forEach((at, slot) => { for (const amount of controls) values[slot].push(value(previous, at) + (value(key, at) - value(previous, at)) * amount); });
        }
    });
    const bounds = values.map(list => list.reduce(([min, max], entry) => [Math.min(min, entry), Math.max(max, entry)], [Infinity, -Infinity]));
    const shared = bounds.reduce(([min, max], [low, high]) => [Math.min(min, low), Math.max(max, high)], [0, channel === 'all' ? 100 : 1]);
    const ranges = bounds.map(([min, max]) => !normalize || !Number.isFinite(min) ? shared : max - min > 1e-9 ? [min, max] : [min - 1, max + 1]);
    const range = (at: number) => ranges[Math.max(0, axes.indexOf(at))];
    const unitsPerPixel = (at = axis) => (range(at)[1] - range(at)[0]) / (graphHeight - 40);
    return { channel, axis, axes, rate, period, minimum: range(axis)[0], maximum: range(axis)[1], value, handles, unitsPerPixel,
        y: (value: number, at = axis) => graphHeight - 20 - (value - range(at)[0]) / unitsPerPixel(at) };
}

export function renderAnimationGraph(lane: HTMLElement, track: AnimationTrack, pixelsPerTick: number, layout: GraphLayout,
    selected: Set<number> | undefined, actions: GraphActions): void {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('animation-graph'); svg.classList.toggle('overlay', layout.axes.length > 1); svg.setAttribute('aria-hidden', 'true');
    const path = (d: string, className: string) => {
        const element = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        element.setAttribute('d', d); element.setAttribute('class', className); svg.append(element);
        return element;
    };
    svg.setAttribute('width', '100%'); svg.setAttribute('height', String(graphHeight));
    for (let i = 0; i <= 4; i++) {
        const top = 20 + i * (graphHeight - 40) / 4;
        const line = document.createElementNS(svg.namespaceURI, 'line');
        line.setAttribute('x2', '100%'); line.setAttribute('y1', String(top)); line.setAttribute('y2', String(top));
        line.setAttribute('class', 'animation-graph-grid'); svg.append(line);
    }
    const entries = channelKeys(track.keys, layout.channel);
    for (const axis of layout.axes) {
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
            const samples = Math.min(48, Math.max(2, Math.ceil((x2 - x1) / 8)));
            for (let i = 1; i <= samples; i++) {
                const t = i / samples, amount = curveAmount(interpolation, t);
                const value = layout.channel === 'all' ? layout.value(previous) + (layout.value(key) - layout.value(previous)) * amount
                    : sampleChannelValues(track.keys, layout.channel, previous.tick + (key.tick - previous.tick) * t, layout.rate, undefined, layout.period)[axis];
                d += ` L${x1 + (x2 - x1) * t} ${layout.y(value, axis)}`;
            }
            path(d, `animation-graph-curve axis-${axis}${active ? ' active' : ''}`);
            if (!active) continue;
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
        entries.forEach((key, index) => {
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
    for (const value of [layout.minimum, layout.maximum]) {
        const label = document.createElement('span'); label.className = 'animation-graph-value';
        label.textContent = `${layout.axes.length > 1 ? `${axisNames[layout.axis]} ` : ''}${Number(value.toFixed(3))}${layout.channel === 'all' ? '%' : ''}`;
        label.style.top = `${layout.y(value)}px`; lane.append(label);
    }
}
