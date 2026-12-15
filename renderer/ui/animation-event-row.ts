export const partSelectTitle = '고른 파츠를 따라갑니다. 위치는 그 파츠의 로컬 좌표(크기 제외)이고, 데이터팩에는 키 틱의 파츠 위치로 베이크됩니다.';
const partSignatures = new WeakMap<HTMLSelectElement, string>();
/** Fills a key's part picker (모델 루트 first) when the parts changed and shows `value`; a part that is gone stays listed, so the key keeps it. */
export function syncPartSelect(select: HTMLSelectElement, parts: [string, string][], value = ''): void {
    if (document.activeElement === select) return;
    const list: [string, string][] = value && !parts.some(([id]) => id === value) ? [...parts, [value, `없는 파츠 (${value})`]] : parts;
    const signature = list.join('\n');
    if (partSignatures.get(select) !== signature) {
        partSignatures.set(select, signature);
        select.replaceChildren(new Option('모델 루트', ''), ...list.map(([id, name]) => new Option(name, id)));
    }
    select.value = value;
}

/** change: the bar was dragged to a new tick (and, with `end`, a new last tick). */
type EventKeyRow = { label: string; detail: string; noun: string; tick: number; end?: number; selected: boolean; pixelsPerTick: number; rate: number;
    select(): void; add(tick: number): void; remove(): void; change(tick: number, end?: number): void };

/** A timeline row for one particle or sound key: a bar from its tick through `end` (a sound's is one tick wide). Drag it to move, its right edge to stretch. */
export function renderEventKeyRow({ label, detail, noun, tick: from, end, selected, pixelsPerTick, rate, select, add, remove, change }: EventKeyRow): HTMLElement {
    const row = document.createElement('div'); row.className = 'animation-row animation-event-row';
    row.classList.toggle('selected', selected);
    const part = document.createElement('div'); part.className = 'animation-part-cell';
    const title = document.createElement('button'); title.type = 'button'; title.className = 'animation-part';
    title.textContent = label; title.title = detail; title.onclick = select;
    part.append(title);
    const lane = document.createElement('div'); lane.className = 'animation-lane';
    lane.title = `두 번 클릭하여 이 시점에 ${noun} 키 추가`;
    lane.onpointerdown = event => event.stopPropagation();
    lane.ondblclick = event => {
        if ((event.target as HTMLElement).closest('.animation-event-bar')) return;
        add(Math.max(0, Math.round((event.clientX - lane.getBoundingClientRect().left - lane.clientLeft) / pixelsPerTick)));
    };
    const to = end ?? from;
    const bar = document.createElement('button'); bar.type = 'button'; bar.className = 'animation-event-bar';
    bar.classList.toggle('selected', selected);
    const place = (tick: number, last: number) => { bar.style.left = `${tick * pixelsPerTick}px`; bar.style.width = `${(last - tick + 1) * pixelsPerTick}px`; };
    place(from, to);
    bar.title = `${from}${end === undefined ? '' : ` ~ ${to}`}틱 · ${(from / rate).toFixed(2)}초 · ${detail} · 끌어서 이동${end === undefined ? '' : ', 오른쪽 끝을 끌어서 길이 조절'} · Delete: 삭제`;
    bar.setAttribute('aria-label', bar.title); bar.setAttribute('aria-pressed', String(selected));
    const handle = end === undefined ? undefined : document.createElement('span');
    if (handle) { handle.className = 'animation-event-bar-end'; bar.append(handle); }
    bar.onpointerdown = event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        const stretch = !!handle && event.target === handle, startX = event.clientX;
        let tick = from, last = to;
        bar.setPointerCapture(event.pointerId);
        bar.onpointermove = move => {
            const delta = Math.round((move.clientX - startX) / pixelsPerTick);
            tick = stretch ? from : Math.max(0, from + delta);
            last = stretch ? Math.max(from, to + delta) : tick + to - from;
            place(tick, last);
        };
        // A press without a move selects the key.
        bar.onpointerup = bar.onpointercancel = () => {
            bar.onpointermove = bar.onpointerup = bar.onpointercancel = null;
            if (tick !== from || last !== to) change(tick, end === undefined ? undefined : last);
            else select();
        };
    };
    bar.onkeydown = event => {
        if (event.key !== 'Delete' && event.key !== 'Backspace') return;
        event.preventDefault(); event.stopPropagation();
        remove();
    };
    lane.append(bar);
    const line = document.createElement('div'); line.className = 'animation-playhead'; lane.append(line);
    row.append(part, lane);
    return row;
}
