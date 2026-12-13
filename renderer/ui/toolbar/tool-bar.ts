import { closeOnBackdropClick, closeWithAnimation, openWithAnimation } from '../common/ui-open-close.js';
import { getBlockIconName, getItemIconAtlas, type CreativeTab, type ItemIconAtlas } from './item-icon-atlas';
import { currentSelection } from '../../controls/selection/select';
import { addDisplayObject, addTextDisplay, loadedObjectGroup, replaceDisplayObjects } from '../../load-project/display/mesh-builder';
import { getCompatibleBlockProperties } from '../../load-project/pbde/pbde-assets';
import { captureHistoryUiState, recordCreationChange, recordReplacementChange } from '../../controls/undo-redo/scene-history.js';
import type { ObjectRef } from '../../scene-store/object-access';
import { matchesShortcut } from '../../controls/input/shortcuts';
import { toggleHeadPainter } from '../head-editor/head-painter';

type AtlasName = 'block-atlas.png' | 'item-atlas.png';

export {};

const overlay = document.createElement('div');
overlay.className = 'block-item-search';
overlay.hidden = true;
overlay.innerHTML = `
  <section class="block-item-search-window">
    <nav class="block-item-search-tabs" aria-label="크리에이티브 탭" hidden></nav>
    <header>
      <span></span>
      <input type="search" aria-label="검색" placeholder="검색">
      <button type="button" aria-label="닫기">×</button>
    </header>
    <div class="block-item-search-content"><div class="block-item-search-grid"></div></div>
  </section>
`;
document.body.appendChild(overlay);

const title = overlay.querySelector('span')!;
const searchInput = overlay.querySelector('input')!;
const grid = overlay.querySelector<HTMLElement>('.block-item-search-grid')!;
const searchWindow = overlay.querySelector<HTMLElement>('.block-item-search-window')!;
const tabBar = overlay.querySelector<HTMLElement>('.block-item-search-tabs')!;
const content = overlay.querySelector<HTMLElement>('.block-item-search-content')!;
const tabLabels: Record<string, string> = {
  building_blocks: '건축 블록', colored_blocks: '색깔 블록', natural_blocks: '자연 블록', functional_blocks: '기능 블록',
  redstone_blocks: '레드스톤 블록', tools_and_utilities: '도구 및 유용한 물건', combat: '전투', food_and_drinks: '음식 및 음료',
  ingredients: '재료', spawn_eggs: '생성 알', op_blocks: '관리자 유틸리티'
};
const tileSize = 72;
const gap = 3;
const canvasWidth = 9 * (tileSize + gap) - gap;
let canvasHeight = 0;
const canvas = document.createElement('canvas');
const context = canvas.getContext('2d')!;
let source: ItemIconAtlas['itemImage'];
let icons: ItemIconAtlas['itemIcons'];
let names: string[] = [];
let visibleNames: string[] = [];
let tabNames: string[][] = [];
let activeTab = -1; // -1: every name
let activeAtlasName: AtlasName = 'block-atlas.png';
let applying = false;
let loadId = 0;
let koreanNames: Record<string, string> | undefined;

function getSelectedUuids(): string[] {
  const refs = loadedObjectGroup.userData.objectUuidToInstance as Map<string, unknown> | undefined;
  return [...currentSelection.objects].filter(uuid => refs?.has(uuid));
}

function getHoveredName(names: string[], x: number, y: number): string {
  const cellSize = tileSize + gap;
  if (x % cellSize >= tileSize || y % cellSize >= tileSize) return '';
  return names[Math.floor(y / cellSize) * 9 + Math.floor(x / cellSize)] ?? '';
}

async function loadKoreanNames(): Promise<void> {
  const result = await window.ipcApi.getAssetContent('assets/minecraft/lang/ko_kr.json');
  if (result.success) koreanNames = JSON.parse(new TextDecoder().decode(result.content as Uint8Array));
}

function koreanName(name: string): string {
  const base = name.replace(/\[.*$/, '');
  return koreanNames?.[`block.minecraft.${base}`] ?? koreanNames?.[`item.minecraft.${base}`] ?? '';
}

function filterNames(names: string[], query: string): string[] {
  const normalizedQuery = query.trim().toLowerCase().replace(/ /g, '_');
  return normalizedQuery ? names.filter(name => name.toLowerCase().includes(normalizedQuery)
    || koreanName(name).replace(/ /g, '_').includes(normalizedQuery)) : names;
}

function parseNameProperties(name: string): { baseName: string; properties: Record<string, string> } {
  const match = /^(.*?)\[([^\]]*)\]$/.exec(name);
  return {
    baseName: match?.[1] ?? name,
    properties: Object.fromEntries((match?.[2] ?? '').split(',').filter(Boolean).map(entry => entry.split('=', 2)))
  };
}

function nameWithProperties(name: string, properties: Record<string, string>): string {
  const entries = Object.entries(properties);
  return entries.length
    ? `${parseNameProperties(name).baseName}[${entries.map(([key, value]) => `${key}=${value}`).join(',')}]`
    : parseNameProperties(name).baseName;
}

async function applyIcon(name: string, isItemDisplay = activeAtlasName === 'item-atlas.png'): Promise<void> {
  if (applying) return;
  applying = true;
  try {
    const beforeUi = captureHistoryUiState();
    const targetName = isItemDisplay ? name : await getBlockIconName(name);
    const userData = loadedObjectGroup.userData;
    const selectedUuids = getSelectedUuids();

    if (!selectedUuids.length) {
      const uuid = await addDisplayObject(targetName, isItemDisplay);
      const ref = (userData.objectUuidToInstance as Map<string, ObjectRef>).get(uuid)!;
      recordCreationChange(loadedObjectGroup, {
        groups: new Set(),
        objects: new Map([[ref.mesh, new Set([ref.instanceId])]])
      }, beforeUi);
    } else {
      const oldItemDisplays = userData.objectIsItemDisplay as Set<string> | undefined;
      const displayTypes = userData.objectDisplayTypes as Map<string, string> | undefined;
      const blockProperties = userData.objectBlockProps as Map<string, Record<string, string>> | undefined;
      const result = await replaceDisplayObjects(await Promise.all(selectedUuids.map(async objectUuid => {
        let replacementName = targetName;
        if (isItemDisplay && oldItemDisplays?.has(objectUuid)) {
          const display = displayTypes?.get(objectUuid);
          if (display) replacementName = nameWithProperties(targetName, { ...parseNameProperties(targetName).properties, display });
        } else if (!isItemDisplay && !oldItemDisplays?.has(objectUuid)) {
          const properties = await getCompatibleBlockProperties(targetName, blockProperties?.get(objectUuid) ?? {});
          replacementName = nameWithProperties(targetName, { ...parseNameProperties(targetName).properties, ...properties });
        }
        return { objectUuid, name: replacementName, isItemDisplay };
      })));
      if (result.history) recordReplacementChange(
        loadedObjectGroup, result.history, beforeUi
      );
    }
    closeSearch();
  } catch (error) {
    console.error(error);
    window.alert(error instanceof Error ? error.message : '오브젝트 추가 또는 교체에 실패했습니다.');
  } finally {
    applying = false;
  }
}

function selectTab(index: number): void {
  activeTab = index;
  tabBar.querySelectorAll<HTMLButtonElement>('button').forEach(button =>
    button.setAttribute('aria-pressed', String(Number(button.dataset.tab) === index)));
  content.scrollTop = 0;
  renderIcons();
}

function tabButton(atlas: ItemIconAtlas, index: number, label: string, iconNames: string[]): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.tab = String(index);
  button.title = button.ariaLabel = label;
  // Tab icons are item stacks, as in Minecraft, so they come from the item atlas in both windows.
  const icon = iconNames.map(name => atlas.itemIcons.get(name)).find(Boolean);
  if (icon) {
    const iconCanvas = document.createElement('canvas');
    iconCanvas.width = iconCanvas.height = icon.size;
    iconCanvas.getContext('2d')!.drawImage(atlas.itemImage, icon.x, icon.y, icon.size, icon.size, 0, 0, icon.size, icon.size);
    button.append(iconCanvas);
  }
  button.addEventListener('click', () => {
    searchInput.value = '';
    selectTab(index);
  });
  return button;
}

/** Names of the open window in each tab, in the tab's order; a block name matches its tab item by its base name. */
function namesByTab(tabs: CreativeTab[], windowNames: string[]): string[][] {
  const byBase = new Map<string, string[]>();
  for (const name of windowNames) {
    const base = name.replace(/\[.*$/, '');
    byBase.set(base, [...byBase.get(base) ?? [], name]);
  }
  return tabs.map(tab => tab.items.flatMap(item => byBase.get(item) ?? []));
}

function renderTabs(atlas: ItemIconAtlas): void {
  tabBar.hidden = localStorage.getItem('pdeCreativeInventory') !== 'true';
  tabNames = tabBar.hidden ? [] : namesByTab(atlas.tabs, names);
  if (!tabNames[activeTab]?.length) activeTab = -1;
  tabBar.replaceChildren(...tabBar.hidden ? [] : [
    tabButton(atlas, -1, '전체', ['compass']),
    ...atlas.tabs.flatMap((tab, index) => tabNames[index].length
      ? [tabButton(atlas, index, tabLabels[tab.name ?? ''] ?? tab.name ?? `탭 ${index + 1}`, [tab.icon ?? '', ...tab.items])]
      : [])
  ]);
  selectTab(activeTab);
}

function renderIcons(): void {
  visibleNames = filterNames(activeTab < 0 ? names : tabNames[activeTab], searchInput.value);
  if (!visibleNames.length) {
    canvas.width = canvas.height = 0;
    grid.textContent = '검색 결과 없음';
    return;
  }

  grid.replaceChildren(canvas);
  canvasHeight = Math.ceil(visibleNames.length / 9) * (tileSize + gap) - gap;
  const displayWidth = grid.clientWidth;
  const displayHeight = displayWidth * canvasHeight / canvasWidth;
  canvas.style.height = `${displayHeight}px`;
  canvas.width = Math.max(1, Math.round(displayWidth * window.devicePixelRatio));
  canvas.height = Math.max(1, Math.round(displayHeight * window.devicePixelRatio));
  context.setTransform(canvas.width / canvasWidth, 0, 0, canvas.height / canvasHeight, 0, 0);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';

  for (let index = 0; index < visibleNames.length; index++) {
    const column = index % 9;
    const row = Math.floor(index / 9);
    const x = column * (tileSize + gap);
    const y = row * (tileSize + gap);
    const icon = icons.get(visibleNames[index])!;
    context.beginPath();
    context.roundRect(x + 1.5, y + 1.5, tileSize - 3, tileSize - 3, 8);
    context.fillStyle = '#252528';
    context.fill();
    context.strokeStyle = '#45454a';
    context.lineWidth = 3;
    context.stroke();
    context.drawImage(source, icon.x, icon.y, icon.size, icon.size, x + 7, y + 7, tileSize - 14, tileSize - 14);
  }
}

function resizeIcons(): void {
  if (overlay.hidden || canvas.parentElement !== grid) return;
  if (canvas.width !== Math.max(1, Math.round(grid.clientWidth * window.devicePixelRatio))) renderIcons();
}

new ResizeObserver(resizeIcons).observe(grid, { box: 'device-pixel-content-box' });
window.addEventListener('resize', resizeIcons);

function closeSearch(): void {
  if (overlay.hidden) return;
  const currentCloseId = ++loadId;
  void closeWithAnimation(searchWindow).then(() => {
    if (currentCloseId === loadId) {
      overlay.hidden = true;
      canvas.width = canvas.height = 0;
    }
  });
}

async function openSearch(name: AtlasName): Promise<void> {
  const currentLoadId = ++loadId;
  activeAtlasName = name;
  overlay.hidden = false;
  openWithAnimation(searchWindow);
  title.textContent = name === 'block-atlas.png' ? '블록' : '아이템';
  searchInput.focus();
  grid.textContent = '불러오는 중…';
  const [atlas] = await Promise.all([getItemIconAtlas(), koreanNames || loadKoreanNames()]);
  if (currentLoadId !== loadId) return;
  source = name === 'block-atlas.png' ? atlas.blockImage : atlas.itemImage;
  icons = name === 'block-atlas.png' ? atlas.blockIcons : atlas.itemIcons;
  names = [...icons.keys()];
  renderTabs(atlas);
}

canvas.addEventListener('pointermove', event => {
  const bounds = canvas.getBoundingClientRect();
  canvas.title = getHoveredName(
    visibleNames,
    (event.clientX - bounds.left) * canvasWidth / bounds.width,
    (event.clientY - bounds.top) * canvasHeight / bounds.height
  );
});
canvas.addEventListener('click', event => {
  const bounds = canvas.getBoundingClientRect();
  const name = getHoveredName(
    visibleNames,
    (event.clientX - bounds.left) * canvasWidth / bounds.width,
    (event.clientY - bounds.top) * canvasHeight / bounds.height
  );
  if (name) void applyIcon(name);
});

if (import.meta.env.DEV) {
  console.assert(
    getHoveredName(['stone', 'dirt'], 0, 0) === 'stone'
      && getHoveredName(['stone', 'dirt'], tileSize, 0) === ''
      && getHoveredName(['stone', 'dirt'], tileSize + gap, 0) === 'dirt',
    'Atlas hover name lookup failed.'
  );
  console.assert(
    filterNames(['stone', 'oak_planks'], 'Oak Planks')[0] === 'oak_planks',
    'Atlas name filtering failed.'
  );
  console.assert(
    nameWithProperties('oak_log[axis=y]', { axis: 'x' }) === 'oak_log[axis=x]',
    'Atlas property name construction failed.'
  );
  console.assert(
    namesByTab([{ items: ['light', 'stone'] }, { items: ['apple'] }], ['stone', 'light[level=15]', 'dirt']).join('|') === 'light[level=15],stone|',
    'Creative tab name filtering failed.'
  );
}

const atlasButtons = document.querySelectorAll<HTMLElement>('#scene-toolbar i');
atlasButtons[0]?.addEventListener('click', () => { void openSearch('block-atlas.png'); });
atlasButtons[1]?.addEventListener('click', () => { void openSearch('item-atlas.png'); });
atlasButtons[2]?.addEventListener('click', () => { void applyIcon('player_head', true); });
atlasButtons[3]?.addEventListener('click', async () => {
  const beforeUi = captureHistoryUiState();
  const result = await addTextDisplay(getSelectedUuids());
  if (result.history) {
    recordReplacementChange(loadedObjectGroup, result.history, beforeUi);
  } else {
    const ref = (loadedObjectGroup.userData.objectUuidToInstance as Map<string, ObjectRef>).get(result.uuid)!;
    recordCreationChange(loadedObjectGroup, {
      groups: new Set(),
      objects: new Map([[ref.mesh, new Set([ref.instanceId])]])
    }, beforeUi);
  }
});
atlasButtons[4]?.addEventListener('click', toggleHeadPainter);
if (atlasButtons[4]) {
  atlasButtons[4].tabIndex = 0;
  atlasButtons[4].role = 'button';
  atlasButtons[4].ariaLabel = 'Head Painter';
  atlasButtons[4].addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    toggleHeadPainter();
  });
}
const dimensionControl = document.querySelector<HTMLElement>('.toolbar-dimensions')!;
const dimensionToggle = dimensionControl.querySelector<HTMLButtonElement>('button')!;
const dimensionMenu = dimensionControl.querySelector<HTMLElement>('.toolbar-dimensions-menu')!;
dimensionControl.querySelectorAll<HTMLInputElement>('input').forEach(input => {
  const key = `pdeToolbar${input.name[0].toUpperCase()}${input.name.slice(1)}`;
  input.value = localStorage.getItem(key) ?? '2';
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '') || '0';
    localStorage.setItem(key, input.value);
  });
});
dimensionToggle.addEventListener('click', () => {
  dimensionMenu.hidden = !dimensionMenu.hidden;
  dimensionToggle.setAttribute('aria-expanded', String(!dimensionMenu.hidden));
});
document.addEventListener('pointerdown', event => {
  if (!dimensionControl.contains(event.target as Node)) {
    dimensionMenu.hidden = true;
    dimensionToggle.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    dimensionMenu.hidden = true;
    dimensionToggle.setAttribute('aria-expanded', 'false');
  }
});
searchInput.addEventListener('input', () => {
  // As in Minecraft, typing searches every tab.
  if (searchInput.value && activeTab >= 0) selectTab(-1);
  else renderIcons();
});
overlay.querySelector('header button')!.addEventListener('click', closeSearch);
closeOnBackdropClick(overlay, closeSearch);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !overlay.hidden) closeSearch();
  if (event.repeat || (event.target instanceof HTMLElement && event.target.matches('input, textarea'))) return;
  if (matchesShortcut(event, 'openBlockSearch')) {
    event.preventDefault();
    void openSearch('block-atlas.png');
  } else if (matchesShortcut(event, 'openItemSearch')) {
    event.preventDefault();
    void openSearch('item-atlas.png');
  }
});
