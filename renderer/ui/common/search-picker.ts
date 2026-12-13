import { closeOnBackdropClick, closeWithAnimation, openWithAnimation } from './ui-open-close.js';

/** One choice: an optional icon URL, a muted look for one the preview cannot show, and a tooltip. */
export type SearchPickerItem = { name: string; icon?: string; muted?: boolean; title?: string };
/** `icons` lays choices out as a grid of icons; `list` as names, each with a ▶ button when `play` is given. */
type SearchPicker = { title: string; placeholder: string; current: string; layout: 'icons' | 'list'; items: Promise<SearchPickerItem[]>;
    select(name: string): void; play?(name: string): void };

const overlay = document.createElement('div');
overlay.className = 'block-item-search';
overlay.hidden = true;
overlay.innerHTML = `
  <section class="block-item-search-window" role="dialog">
    <header>
      <span></span>
      <input type="search" spellcheck="false">
      <button type="button" aria-label="닫기">×</button>
    </header>
    <div class="block-item-search-content"><div></div></div>
  </section>`;
document.body.append(overlay);
const searchWindow = overlay.querySelector<HTMLElement>('.block-item-search-window')!;
const heading = overlay.querySelector<HTMLElement>('header span')!;
const searchInput = overlay.querySelector<HTMLInputElement>('input')!;
const grid = overlay.querySelector<HTMLElement>('.block-item-search-content > div')!;
let picker: SearchPicker | undefined, items: SearchPickerItem[] | undefined, visible: SearchPickerItem[] = [], opener: HTMLElement | null = null, openId = 0;

// Every word of the query appears in the name; a leading minecraft: is ignored.
const matches = (name: string, query: string) => query.trim().toLowerCase().replace(/^minecraft:/, '').split(/\s+/).every(word => name.includes(word));

function render(): void {
    if (!picker) return;
    if (!items) { grid.textContent = '불러오는 중…'; return; }
    visible = items.filter(item => matches(item.name, searchInput.value));
    if (!visible.length) { grid.textContent = '검색 결과 없음'; return; }
    const { layout, play } = picker;
    grid.replaceChildren(...visible.map(item => {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.ariaPressed = String(item.name === picker!.current);
        choice.title = item.title ?? item.name;
        if (item.muted) choice.dataset.muted = '';
        choice.onclick = () => choose(item.name);
        const label = document.createElement('span');
        label.textContent = item.name;
        if (layout === 'icons') {
            const icon = document.createElement(item.icon ? 'img' : 'i');
            if (item.icon) Object.assign(icon, { src: item.icon, alt: '' });
            choice.append(icon, label);
            return choice;
        }
        choice.append(label);
        if (!play) return choice;
        const entry = document.createElement('div');
        const listen = document.createElement('button');
        listen.type = 'button'; listen.className = 'search-picker-play'; listen.textContent = '▶'; listen.title = listen.ariaLabel = `${item.name} 미리 듣기`;
        listen.onclick = () => play(item.name);
        entry.append(choice, listen);
        return entry;
    }));
}

function choose(name: string): void {
    const select = picker?.select;
    closePicker();
    select?.(name);
}

function closePicker(): void {
    if (overlay.hidden) return;
    openId++;
    void closeWithAnimation(searchWindow).then(() => { overlay.hidden = true; });
    opener?.focus();
}

/** A searchable list of choices; `select` gets the picked name. */
export function openSearchPicker(options: SearchPicker): void {
    const id = ++openId;
    picker = options; items = undefined;
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    heading.textContent = options.title;
    searchWindow.ariaLabel = `${options.title} 선택`;
    searchInput.placeholder = options.placeholder; searchInput.ariaLabel = `${options.title} 검색`;
    searchInput.value = '';
    grid.className = options.layout === 'icons' ? 'sprite-atlas-search-grid search-picker-icons' : 'search-picker-list';
    overlay.hidden = false;
    openWithAnimation(searchWindow);
    searchInput.focus();
    render();
    options.items.then(loaded => { if (id === openId) { items = loaded; render(); } },
        error => { if (id === openId) grid.textContent = error instanceof Error ? error.message : '불러오지 못했습니다.'; });
}

searchInput.addEventListener('input', render);
searchInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && visible[0]) { event.preventDefault(); choose(visible[0].name); }
});
overlay.querySelector<HTMLButtonElement>('header button')!.addEventListener('click', closePicker);
closeOnBackdropClick(overlay, closePicker);
document.addEventListener('keydown', event => { if (event.key === 'Escape' && !overlay.hidden) closePicker(); });
