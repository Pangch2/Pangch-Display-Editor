/** One key of a command row: its tick, the short name drawn beside its marker and the full text of its tooltip. */
export type EventRowKey = { tick: number; name: string; detail: string };
type EventRow = { label: string; noun: string; className: string; keys: EventRowKey[]; selected: number | undefined; pixelsPerTick: number; rate: number;
    add(tick: number): void; select(index: number, tick: number): void; remove(index: number): void };

/** A timeline row of command keys (파티클, 사운드): one marker per tick, the key names beside it in the gap before the next marker. */
export function renderEventRow({ label, noun, className, keys, selected, pixelsPerTick, rate, add, select, remove }: EventRow): HTMLElement {
    const row = document.createElement('div'); row.className = `animation-row animation-layer-row ${className}`;
    const part = document.createElement('div'); part.className = 'animation-part-cell';
    const title = document.createElement('span'); title.className = 'animation-part'; title.textContent = label;
    part.append(title);
    const lane = document.createElement('div'); lane.className = 'animation-lane';
    lane.title = `두 번 클릭하여 이 시점에 ${noun} 키 추가`;
    lane.onpointerdown = event => event.stopPropagation();
    lane.ondblclick = event => {
        if ((event.target as HTMLElement).closest('button')) return;
        add(Math.max(0, Math.round((event.clientX - lane.getBoundingClientRect().left - lane.clientLeft) / pixelsPerTick)));
    };
    const ticks = [...new Set(keys.map(key => key.tick))].sort((a, b) => a - b);
    ticks.forEach((tick, order) => {
        const here = keys.flatMap((key, index) => key.tick === tick ? [index] : []);
        const marker = document.createElement('button'); marker.type = 'button'; marker.className = 'animation-key animation-layer-key';
        marker.dataset.tick = String(tick); marker.style.left = `${tick * pixelsPerTick}px`;
        marker.classList.toggle('selected', selected !== undefined && here.includes(selected));
        marker.title = `${tick}틱 · ${(tick / rate).toFixed(2)}초 · ${here.map(index => keys[index].detail).join(', ')}`
            + `${here.length > 1 ? ` · 다시 클릭: 다음 ${noun}` : ''} · Delete: 선택 ${noun} 키 삭제`;
        marker.setAttribute('aria-label', marker.title);
        marker.setAttribute('aria-pressed', String(marker.classList.contains('selected')));
        // Keys at one tick share a marker; clicking it again steps through them.
        marker.onclick = () => {
            const at = selected === undefined ? -1 : here.indexOf(selected);
            select(here[(at + 1) % here.length], tick);
        };
        marker.onkeydown = event => {
            if (event.key !== 'Delete' && event.key !== 'Backspace') return;
            event.preventDefault(); event.stopPropagation();
            remove(selected !== undefined && here.includes(selected) ? selected : here[0]);
        };
        lane.append(marker);
        // The names fit in the gap before the next marker; the marker's tooltip keeps the full commands.
        const room = order + 1 < ticks.length ? (ticks[order + 1] - tick) * pixelsPerTick - 16 : 160;
        if (room < 24) return;
        const name = document.createElement('span'); name.className = 'animation-event-name'; name.ariaHidden = 'true';
        name.textContent = [...new Set(here.map(index => keys[index].name))].join(', ');
        name.style.left = `${tick * pixelsPerTick + 9}px`; name.style.maxWidth = `${room}px`;
        name.classList.toggle('selected', marker.classList.contains('selected'));
        lane.append(name);
    });
    const line = document.createElement('div'); line.className = 'animation-playhead'; lane.append(line);
    row.append(part, lane);
    return row;
}
