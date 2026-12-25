import { blockbenchScaleMode, toggleBlockbenchScaleMode } from '../../controls/gizmo/blockbench-scale';
import { closeOnBackdropClick, closeWithAnimation, openWithAnimation } from '../common/ui-open-close.js';
import { handleExpandCollapseShortcut } from '../common/expand-collapse';
import { initDragAlignInput, initDragValueInput } from '../common/drag-value-input';
import { loadedObjectGroup } from '../../load-project/pbde/upload-pbde';
import { applyStoredPlayerHeadAtlasLayout, getPlayerHeadAtlasLayout, isPlayerHeadAtlasLayoutInUse } from '../../load-project/display/player-head-atlas';
import { cleanLabel } from '../scene-panel/scene-panel-model';
import { getShortcutConflictDetails, getShortcutMapping, getShortcuts, matchesShortcut, normalizeShortcutKey, resetShortcutMapping, resetShortcuts, setShortcutMapping, setShortcuts, shortcutDefinitions, shortcutFromKeys } from '../../controls/input/shortcuts';
import { autoSaveStorageKey, readAutoSaveSettings, updateAutoSaveSettings } from '../../save/auto/auto-save-settings';
import { autoSaveError } from '../../save/auto/auto-save';
import { initHeadAccountSettings } from './head-account-settings';
import { initMineSkinSettings } from './head-mineskin-settings';
import { initGoogleLogin } from '../common/google-login';
import { initTransformToolbarSettings } from './transform-toolbar-settings';
import { setSceneToolbarPosition } from '../toolbar/transform-toolbar';
import type { SceneVertexCounts } from '../../gpu-draw/vertex-counts';

const settingsButton = document.getElementById('settings-button')!;
const toolbar = document.getElementById('scene-toolbar')!;
const overlay = document.createElement('div');
overlay.className = 'settings-overlay';
overlay.hidden = true;
overlay.innerHTML = `
  <section class="settings-window" role="dialog" aria-modal="true" aria-labelledby="settings-title">
    <header><h2 id="settings-title">설정</h2><button class="settings-close" type="button" aria-label="닫기">×</button></header>
    <div class="settings-body">
      <nav class="settings-nav" aria-label="설정 메뉴">
        <button class="active" type="button" data-settings-page="general"><span class="lucide-icon">&#xE30B;</span>일반 설정</button>
        <button type="button" data-settings-page="shortcuts"><span class="lucide-icon">&#xE284;</span>단축키</button>
        <button type="button" data-settings-page="scene"><span class="lucide-icon">&#xE06A;</span>씬 현황</button>
        <button class="settings-reset" type="button" data-settings-page="reset"><span class="lucide-icon">&#xE666;</span>PDE 초기화</button>
      </nav>
      <main class="settings-content">
        <section class="settings-page" data-settings-content="general">
          <h3>일반 설정</h3>
          <input id="settings-search" class="settings-search" type="search" placeholder="설정 검색" aria-label="설정 검색" autocomplete="off" spellcheck="false">
          <fieldset>
            <legend>인터페이스</legend>
            <label class="settings-row"><span>도구 패널</span><span class="settings-select"><select id="toolbar-position"><option value="top">위</option><option value="bottom">아래</option></select><span class="lucide-icon">&#xE06D;</span></span></label>
            <div id="transform-toolbar-settings"></div>
            <label class="settings-row"><span>카메라</span><span class="settings-select"><select id="camera-type"><option value="perspective">원근</option><option value="orthographic">직교</option></select><span class="lucide-icon">&#xE06D;</span></span></label>
            <label class="settings-row"><span>카메라 FOV</span><span class="settings-range"><input id="camera-fov" type="range" min="20" max="120" value="80"><output>80°</output></span></label>
            <label class="settings-row"><span>렌더 해상도</span><span class="settings-select"><select id="render-scale"><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="2">200%</option></select><span class="lucide-icon">&#xE06D;</span></span></label>
            <label class="settings-row"><span>텍스쳐 추가방식</span><span class="settings-select"><select id="head-atlas-layout"><option value="default">기본</option><option value="blockbench">블록벤치식 박스 배치</option></select><span class="lucide-icon">&#xE06D;</span></span></label>
            <label class="settings-row" title="블록·아이템 창 위에 마인크래프트 크리에이티브 인벤토리처럼 탭을 표시합니다"><span>크리에이티브 인벤토리</span><span class="settings-row-toggle"><input id="creative-inventory" type="checkbox"></span></label>
            <label class="settings-row"><span>격자/XYZ축 높이</span><span class="settings-row-toggle"><input id="grid-axes-visible" type="checkbox" checked><input id="grid-height" type="text" inputmode="decimal" value="0"></span></label>
          </fieldset>
          <fieldset>
            <legend>조작</legend>
            <label class="settings-row"><span>스케일 조작 모드</span><span class="settings-select"><select id="scale-mode"><option value="default">기본</option><option value="blockbench">블록벤치 스케일 모드</option></select><span class="lucide-icon">&#xE06D;</span></span></label>
            <label class="settings-row"><span>오브젝트 교체 모드</span><span class="settings-select"><select id="object-replace-mode"><option value="default">기본</option><option value="preserve-visible-size">보이는 크기 유지</option></select><span class="lucide-icon">&#xE06D;</span></span></label>
            <label class="settings-row"><span>드래그 정렬</span><span class="settings-row-toggle"><input id="drag-align" type="checkbox"></span></label>
            <label class="settings-row" title="끄면 카메라와의 거리에 상관없이 기즈모가 같은 월드 크기로 표시됩니다"><span>멀어질수록 기즈모 확대</span><span class="settings-row-toggle"><input id="gizmo-distance-scale" type="checkbox"></span></label>
            <label class="settings-row"><span>회전 민감도</span><span class="settings-row-toggle"><input id="rotation-sensitivity" type="text" inputmode="decimal" value="1"></span></label>
            <label class="settings-row"><span>위치 드래그값</span><span class="settings-drag-value" data-values="0,1,0.5,0.25,0.125,0.0625,0.0001"><input type="text" inputmode="decimal" value="0.0001" data-storage-key="pdePositionDragValue"><button type="button" aria-label="위치 드래그값 메뉴" aria-expanded="false"><span class="lucide-icon">&#xE06D;</span></button><span class="settings-drag-menu" hidden></span></span></label>
            <label class="settings-row"><span>각도 드래그값</span><span class="settings-drag-value" data-values="0,180,90,45,30,15,10,5,2,1,0.0001"><input type="text" inputmode="decimal" value="0.0001" data-storage-key="pdeRotationDragValue"><button type="button" aria-label="각도 드래그값 메뉴" aria-expanded="false"><span class="lucide-icon">&#xE06D;</span></button><span class="settings-drag-menu" hidden></span></span></label>
            <label class="settings-row"><span>스케일 드래그값</span><span class="settings-drag-value" data-values="0,1,0.5,0.25,0.125,0.0625,0.0001"><input type="text" inputmode="decimal" value="0.0001" data-storage-key="pdeScaleDragValue"><button type="button" aria-label="스케일 드래그값 메뉴" aria-expanded="false"><span class="lucide-icon">&#xE06D;</span></button><span class="settings-drag-menu" hidden></span></span></label>
            <label class="settings-row"><span>미세조정 위치 드래그값</span><span class="settings-drag-value" data-values="0,1,0.5,0.25,0.125,0.0625,0.0001"><input type="text" inputmode="decimal" value="0" data-storage-key="pdeFinePositionDragValue"><button type="button" aria-label="미세조정 위치 드래그값 메뉴" aria-expanded="false"><span class="lucide-icon">&#xE06D;</span></button><span class="settings-drag-menu" hidden></span></span></label>
            <label class="settings-row"><span>미세조정 각도 드래그값</span><span class="settings-drag-value" data-values="0,180,90,45,30,15,10,5,2,1,0.0001"><input type="text" inputmode="decimal" value="0" data-storage-key="pdeFineRotationDragValue"><button type="button" aria-label="미세조정 각도 드래그값 메뉴" aria-expanded="false"><span class="lucide-icon">&#xE06D;</span></button><span class="settings-drag-menu" hidden></span></span></label>
            <label class="settings-row"><span>미세조정 스케일 드래그값</span><span class="settings-drag-value" data-values="0,1,0.5,0.25,0.125,0.0625,0.0001"><input type="text" inputmode="decimal" value="0" data-storage-key="pdeFineScaleDragValue"><button type="button" aria-label="미세조정 스케일 드래그값 메뉴" aria-expanded="false"><span class="lucide-icon">&#xE06D;</span></button><span class="settings-drag-menu" hidden></span></span></label>
          </fieldset>
          <fieldset>
            <legend>자동저장</legend>
            <div class="settings-row"><label for="auto-save-enabled">자동저장</label><span class="settings-row-toggle"><input id="auto-save-enabled" type="checkbox"><button id="auto-save-open-folder" type="button">파일위치 열기</button></span></div>
            <div class="settings-row"><label for="auto-save-time">시간설정</label><span class="settings-auto-save-time"><input id="auto-save-time" type="text" inputmode="decimal"><span class="settings-select"><select id="auto-save-unit" aria-label="자동저장 시간 단위"><option value="hours">시</option><option value="minutes">분</option><option value="seconds">초</option></select><span class="lucide-icon">&#xE06D;</span></span></span></div>
            <div class="settings-row"><label for="auto-save-maximum">파일 최대 갯수</label><div class="settings-auto-save-files"><input id="auto-save-maximum" type="text" inputmode="numeric"><p class="settings-auto-save-warning">⚠️ 주의 갯수를 초과한 파일은 제거됩니다 ⚠️</p><p>저장 위치: <span id="auto-save-directory"></span></p></div></div>
            <p id="auto-save-error" role="status" aria-live="polite" hidden></p>
          </fieldset>
          <fieldset class="settings-google-account">
            <legend>구글 계정</legend>
            <span class="settings-account-name"></span>
            <button class="settings-login" type="button"></button>
            <p class="settings-account-status" role="status" aria-live="polite"></p>
          </fieldset>
          <fieldset class="settings-head-accounts">
            <legend>헤드 페인트 계정</legend>
            <section class="settings-minecraft-accounts" aria-labelledby="settings-minecraft-title">
              <h4 id="settings-minecraft-title">Minecraft</h4>
              <div class="settings-account-list"></div>
              <button class="settings-login" type="button" aria-label="Minecraft 계정 로그인 및 추가">로그인하기</button>
              <p class="settings-account-status" role="status" aria-live="polite"></p>
            </section>
            <section class="settings-mineskin-accounts" aria-labelledby="settings-mineskin-title">
              <h4 id="settings-mineskin-title">MineSkin</h4>
              <div class="settings-mineskin-list"></div>
              <button type="button" class="settings-mineskin-add" aria-label="MineSkin API 키 추가">＋</button>
              <p class="settings-mineskin-status" role="status" aria-live="polite"></p>
            </section>
          </fieldset>
        </section>
        <section class="settings-page" data-settings-content="shortcuts" hidden>
          <h3>단축키</h3>
          <input id="shortcut-search" class="settings-search" type="search" placeholder="동작 또는 키 검색" aria-label="단축키 검색" autocomplete="off" spellcheck="false">
          <div class="settings-shortcut-header"><span>동작</span><span>현재 키</span></div>
          <div id="settings-shortcut-list"></div>
          <div class="settings-shortcut-presets">
            <button id="shortcut-preset-toggle" type="button" aria-expanded="false">프리셋 <span class="lucide-icon">&#xE06D;</span></button>
            <div id="shortcut-preset-menu" hidden></div>
          </div>
        </section>
        <section class="settings-page" data-settings-content="scene" hidden>
          <h3>씬 현황</h3>
          <fieldset>
            <legend>PDE</legend>
            <div class="settings-row"><span>RAM 사용량</span><output id="scene-memory">-</output></div>
          </fieldset>
          <fieldset>
            <legend>현재 프로젝트</legend>
            <div class="settings-row"><span>프로젝트 이름</span><output id="scene-project-name">-</output></div>
            <div class="settings-row"><span>총 정점 수</span><output id="scene-vertex-count">0</output></div>
            <div class="settings-row" title="화면 밖·뒷면·숨김으로 GPU 컬링에서 제외된 정점 수"><span>컬링된 정점 수</span><output id="scene-culled-vertex-count">0</output></div>
            <div class="settings-row"><span>총 오브젝트 수</span><output id="scene-object-count">0</output></div>
            <div class="settings-row"><span>그룹</span><output id="scene-group-count">0</output></div>
            <div class="settings-row"><span>블록</span><output id="scene-block-count">0</output></div>
            <div class="settings-row"><span>아이템</span><output id="scene-item-count">0</output></div>
            <div class="settings-row"><span>텍스트</span><output id="scene-text-count">0</output></div>
            <div class="settings-row"><span>오브젝트 종류</span><output id="scene-object-type-count">0</output></div>
            <ul id="scene-object-types"></ul>
          </fieldset>
        </section>
        <section class="settings-page settings-danger-page" data-settings-content="reset" hidden>
          <h3>PDE 초기화</h3>
          <fieldset>
            <legend>캐시 초기화</legend>
            <p>PDE의 네트워크 캐시, UI 배치·설정, 단축키 프리셋, 구글 로그인, skin-generator의 Minecraft 계정·MineSkin 키·생성 텍스처 캐시를 삭제하고 재시작합니다.</p>
            <p class="settings-danger-text">설정이나 UI 배치가 손상됐거나 캐시 오류가 의심될 때만 사용하세요. 저장하지 않은 작업은 먼저 저장해야 합니다.</p>
            <button type="button" data-reset-scope="cache">캐시 초기화</button>
          </fieldset>
          <fieldset>
            <legend>에셋 초기화</legend>
            <p>pde-asset-cache-v1 폴더를 삭제하고 PDE를 재시작합니다. 에셋은 다시 다운로드됩니다.</p>
            <p class="settings-danger-text">텍스처가 깨졌거나 에셋 다운로드·캐시 오류가 반복될 때만 사용하세요.</p>
            <button type="button" data-reset-scope="assets">에셋 초기화</button>
          </fieldset>
          <fieldset>
            <legend>메모리 정리</legend>
            <p>사용하지 않는 메모리를 정리하고, Windows에서는 RAM 점유량도 줄입니다.</p>
            <p>이후 작업이 잠시 느려질 수 있으며, 작업을 계속하면 메모리 사용량이 다시 늘어날 수 있습니다.</p>
            <button type="button" id="force-gc">메모리 정리</button>
            <p id="memory-cleanup-status" role="status" hidden></p>
          </fieldset>
        </section>
      </main>
    </div>
  </section>
`;
document.body.appendChild(overlay);
initTransformToolbarSettings(overlay.querySelector<HTMLElement>('#transform-toolbar-settings')!);

let autoSaveSettings = readAutoSaveSettings(localStorage);
const autoSaveEnabled = overlay.querySelector<HTMLInputElement>('#auto-save-enabled')!;
const autoSaveTime = overlay.querySelector<HTMLInputElement>('#auto-save-time')!;
const autoSaveUnit = overlay.querySelector<HTMLSelectElement>('#auto-save-unit')!;
const autoSaveMaximum = overlay.querySelector<HTMLInputElement>('#auto-save-maximum')!;
const autoSaveStatus = overlay.querySelector<HTMLElement>('#auto-save-error')!;
const autoSaveFolderButton = overlay.querySelector<HTMLButtonElement>('#auto-save-open-folder')!;
function renderAutoSaveSettings(): void {
  autoSaveEnabled.checked = autoSaveSettings.enabled;
  autoSaveTime.value = String(autoSaveSettings.time);
  autoSaveUnit.value = autoSaveSettings.unit;
  autoSaveMaximum.value = String(autoSaveSettings.maximum);
}
function commitAutoSaveSettings(values: Parameters<typeof updateAutoSaveSettings>[1]): void {
  autoSaveSettings = updateAutoSaveSettings(autoSaveSettings, values);
  renderAutoSaveSettings();
  localStorage.setItem(autoSaveStorageKey, JSON.stringify(autoSaveSettings));
  window.dispatchEvent(new Event('pde:auto-save-settings-changed'));
}
function renderAutoSaveError(error: string): void {
  autoSaveStatus.textContent = error;
  autoSaveStatus.hidden = !error;
}
renderAutoSaveSettings();
renderAutoSaveError(autoSaveError);
void window.ipcApi.getAutoSaveDirectory().then(directory => {
  overlay.querySelector<HTMLElement>('#auto-save-directory')!.textContent = directory;
}).catch(error => renderAutoSaveError(String(error)));
autoSaveFolderButton.addEventListener('click', async () => {
  autoSaveFolderButton.disabled = true;
  try {
    const result = await window.ipcApi.openAutoSaveDirectory();
    renderAutoSaveError(result.success ? autoSaveError : `폴더를 열지 못했습니다: ${result.error ?? '알 수 없는 오류'}`);
  } catch (error) { renderAutoSaveError(String(error)); }
  finally { autoSaveFolderButton.disabled = false; }
});
autoSaveEnabled.addEventListener('change', () => commitAutoSaveSettings({ enabled: autoSaveEnabled.checked }));
autoSaveTime.addEventListener('blur', () => commitAutoSaveSettings({ time: autoSaveTime.value }));
autoSaveUnit.addEventListener('change', () => commitAutoSaveSettings({ unit: autoSaveUnit.value }));
autoSaveMaximum.addEventListener('blur', () => commitAutoSaveSettings({ maximum: autoSaveMaximum.value }));
for (const input of [autoSaveTime, autoSaveMaximum]) input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
window.addEventListener('pde:auto-save-error', (event: CustomEvent<string>) => renderAutoSaveError(event.detail));

const googleEmail = overlay.querySelector<HTMLElement>('.settings-google-account .settings-account-name')!;
const googleStatus = overlay.querySelector<HTMLElement>('.settings-google-account [role="status"]')!;
const googleLogin = initGoogleLogin(overlay.querySelector<HTMLButtonElement>('.settings-google-account .settings-login')!,
  message => { googleStatus.textContent = message; },
  state => {
    googleEmail.textContent = state.email ?? '로그인하지 않음';
    googleStatus.textContent = state.error ?? (state.email ? '파일 → 구글 드라이브에서 .pde 파일을 저장하고 불러옵니다.' : '');
  });
initHeadAccountSettings(overlay.querySelector<HTMLElement>('.settings-head-accounts')!);
initMineSkinSettings(overlay.querySelector<HTMLElement>('.settings-mineskin-accounts')!);

const settingsWindow = overlay.querySelector<HTMLElement>('.settings-window')!;
const closeButton = overlay.querySelector<HTMLButtonElement>('.settings-close')!;
let openedFromWelcome = false;
let settingsClosing = false;
let onSettingsClose: (() => void) | undefined;
let cancelShortcutCapture: (() => void) | undefined;
const toolbarPosition = overlay.querySelector<HTMLSelectElement>('#toolbar-position')!;
const cameraType = overlay.querySelector<HTMLSelectElement>('#camera-type')!;
const fovInput = overlay.querySelector<HTMLInputElement>('#camera-fov')!;
const fovOutput = fovInput.nextElementSibling as HTMLOutputElement;
const renderScale = overlay.querySelector<HTMLSelectElement>('#render-scale')!;
const gridAxesVisibleInput = overlay.querySelector<HTMLInputElement>('#grid-axes-visible')!;
const gridHeightInput = overlay.querySelector<HTMLInputElement>('#grid-height')!;
const scaleMode = overlay.querySelector<HTMLSelectElement>('#scale-mode')!;
const objectReplaceMode = overlay.querySelector<HTMLSelectElement>('#object-replace-mode')!;
const headAtlasLayout = overlay.querySelector<HTMLSelectElement>('#head-atlas-layout')!;
const shortcutList = overlay.querySelector<HTMLElement>('#settings-shortcut-list')!;
const presetToggle = overlay.querySelector<HTMLButtonElement>('#shortcut-preset-toggle')!;
const presetMenu = overlay.querySelector<HTMLElement>('#shortcut-preset-menu')!;
const activePresetStorageKey = 'pdeActiveShortcutPreset';
const customPresetPrefix = 'custom:';
const defaultShortcutMapping = Object.fromEntries(shortcutDefinitions.map(shortcut => [shortcut.id, [...shortcut.defaults]]));
let presetSaveQueue = Promise.resolve();

function isCurrentShortcutMapping(mapping: Record<string, readonly string[]>): boolean {
  const current = getShortcutMapping();
  return shortcutDefinitions.every(({ id }) => JSON.stringify([...current[id]].sort()) === JSON.stringify([...(mapping[id] ?? [])].sort()));
}

function activePresetId(): string {
  return localStorage.getItem(activePresetStorageKey) ?? (isCurrentShortcutMapping(defaultShortcutMapping) ? 'default' : 'none');
}

function clearPresetDropMarkers(): void {
  presetMenu.querySelectorAll('.settings-preset-drop-before, .settings-preset-drop-after')
    .forEach(element => element.classList.remove('settings-preset-drop-before', 'settings-preset-drop-after'));
}

function clearPresetDragState(): void {
  clearPresetDropMarkers();
  presetMenu.querySelector('.settings-preset-dragging')?.classList.remove('settings-preset-dragging');
}

window.addEventListener('pde:shortcuts-changed', () => {
  const activePreset = activePresetId();
  if (!activePreset.startsWith(customPresetPrefix)) return;
  const name = activePreset.slice(customPresetPrefix.length);
  const mapping = getShortcutMapping();
  presetSaveQueue = presetSaveQueue.then(async () => {
    const saved = await window.ipcApi.saveKeyMappingPreset(name, mapping).catch(error => ({ success: false, error: String(error) }));
    if (!saved.success) alert(`프리셋을 저장하지 못했습니다: ${saved.error ?? '알 수 없는 오류'}`);
  });
});

// Spaces are ignored so "ctrl+d" finds "Ctrl + D" and "실행취소" finds "실행 취소".
const searchText = (text: string) => text.toLowerCase().replace(/\s+/g, '');
const settingsSearch = overlay.querySelector<HTMLInputElement>('#settings-search')!;
const shortcutSearch = overlay.querySelector<HTMLInputElement>('#shortcut-search')!;

// A matching legend keeps its whole fieldset; otherwise only matching rows stay.
function filterSettings(): void {
  const query = searchText(settingsSearch.value);
  const has = (element: Element | null) => !!element && searchText(element.textContent!).includes(query);
  overlay.querySelectorAll<HTMLFieldSetElement>('[data-settings-content="general"] fieldset').forEach(fieldset => {
    const whole = has(fieldset.querySelector('legend'));
    const rows = [...fieldset.querySelectorAll<HTMLElement>('.settings-row')];
    rows.forEach(row => { row.hidden = !whole && !has(row); });
    fieldset.hidden = !whole && (rows.length ? rows.every(row => row.hidden) : !has(fieldset));
  });
}

// A matching category keeps all its shortcuts; rows match on their label and current keys.
function filterShortcuts(): void {
  const query = searchText(shortcutSearch.value);
  let category: HTMLElement | undefined;
  let wholeCategory = false;
  for (const element of shortcutList.children as HTMLCollectionOf<HTMLElement>) {
    const match = searchText(element.dataset.search ?? element.textContent!).includes(query);
    if (element.classList.contains('settings-shortcut-category')) {
      category = element;
      wholeCategory = match;
      element.hidden = true;
    } else {
      element.hidden = !wholeCategory && !match;
      if (!element.hidden && category) category.hidden = false;
    }
  }
}

settingsSearch.addEventListener('input', filterSettings);
shortcutSearch.addEventListener('input', filterShortcuts);

function renderShortcuts(): void {
  const rows: HTMLElement[] = [];
  let currentCategory = '';
  shortcutDefinitions.forEach(shortcut => {
    if (shortcut.category !== currentCategory) {
      currentCategory = shortcut.category;
      rows.push(Object.assign(document.createElement('h4'), { className: 'settings-shortcut-category', textContent: currentCategory }));
    }
    const row = document.createElement('div');
    const keyButton = document.createElement('button');
    const addButton = document.createElement('button');
    const clearButton = document.createElement('button');
    const resetButton = document.createElement('button');
    row.className = 'settings-shortcut-row';
    row.dataset.shortcutId = shortcut.id;
    keyButton.type = addButton.type = clearButton.type = resetButton.type = 'button';
    keyButton.textContent = getShortcuts(shortcut.id).map(key => key.split('+').join(' + ')).join(', ') || '지정 안 함';
    const conflicts = getShortcutConflictDetails(shortcut.id);
    if (conflicts.length) {
      keyButton.classList.add('settings-shortcut-conflict');
      keyButton.title = `겹치는 조작키\n${conflicts.join('\n')}`;
    }
    addButton.className = 'settings-shortcut-add';
    addButton.textContent = '+';
    addButton.ariaLabel = `${shortcut.label} 단축키 추가`;
    clearButton.className = 'settings-shortcut-clear';
    clearButton.textContent = '×';
    clearButton.ariaLabel = `${shortcut.label} 단축키 해제`;
    resetButton.className = 'settings-shortcut-reset lucide-icon';
    resetButton.textContent = '\uE145';
    resetButton.ariaLabel = `${shortcut.label} 단축키 기본값 복원`;

    const captureShortcut = (append: boolean): void => {
      cancelShortcutCapture?.();
      keyButton.textContent = '키 입력…';
      const capturedKeys = new Set<string>();
      const activeKeys = new Set<string>();
      const finish = (value?: string): void => {
        window.removeEventListener('keydown', keydown, true);
        window.removeEventListener('keyup', keyup, true);
        cancelShortcutCapture = undefined;
        if (value) setShortcuts(shortcut.id, [...new Set(append ? [...getShortcuts(shortcut.id), value] : [value])]);
        renderShortcuts();
        shortcutList.querySelector<HTMLButtonElement>(`[data-shortcut-id="${shortcut.id}"] > button`)?.focus();
      };
      const stop = (event: KeyboardEvent): void => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const keydown = (event: KeyboardEvent): void => {
        stop(event);
        if (event.key === 'Escape') return finish();
        const key = normalizeShortcutKey(event.key);
        capturedKeys.add(key);
        activeKeys.add(key);
      };
      const keyup = (event: KeyboardEvent): void => {
        stop(event);
        // Ignore the Enter/Space release that activated the capture button.
        if (!capturedKeys.size) return;
        activeKeys.delete(normalizeShortcutKey(event.key));
        if (!activeKeys.size) finish(shortcutFromKeys(capturedKeys));
      };
      window.addEventListener('keydown', keydown, true);
      window.addEventListener('keyup', keyup, true);
      cancelShortcutCapture = () => finish();
    };
    keyButton.addEventListener('click', () => captureShortcut(false));
    addButton.addEventListener('click', () => captureShortcut(true));
    clearButton.addEventListener('click', () => {
      setShortcuts(shortcut.id, []);
      renderShortcuts();
    });
    resetButton.addEventListener('click', () => {
      resetShortcuts(shortcut.id);
      renderShortcuts();
    });
    row.dataset.search = `${shortcut.label} ${keyButton.textContent}`;
    row.append(Object.assign(document.createElement('span'), { textContent: shortcut.label }), keyButton, addButton, clearButton, resetButton);
    rows.push(row);
  });
  shortcutList.replaceChildren(...rows);
  filterShortcuts();
  if (!presetMenu.hidden) void refreshPresetMenu();
}

renderShortcuts();
if (import.meta.env.DEV) console.assert(!shortcutList.querySelector('[hidden]'), 'Empty shortcut search hid rows.');

async function refreshPresetMenu(): Promise<void> {
  const defaultButton = Object.assign(document.createElement('button'), { type: 'button', textContent: '기본' });
  const addButton = Object.assign(document.createElement('button'), { type: 'button', textContent: '+' });
  defaultButton.classList.toggle('settings-preset-active', activePresetId() === 'default');
  defaultButton.addEventListener('click', () => {
    localStorage.setItem(activePresetStorageKey, 'default');
    resetShortcutMapping();
    renderShortcuts();
  });
  addButton.ariaLabel = '현재 단축키를 프리셋으로 저장';
  addButton.addEventListener('click', () => {
    const input = Object.assign(document.createElement('input'), { type: 'text', placeholder: '프리셋 이름', maxLength: 100 });
    input.ariaLabel = '프리셋 이름';
    input.addEventListener('blur', () => input.replaceWith(addButton));
    input.addEventListener('keydown', async event => {
      if (!['Escape', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') return void refreshPresetMenu();
      const name = input.value.trim();
      if (!name) return;
      const saved = await window.ipcApi.saveKeyMappingPreset(name, getShortcutMapping());
      if (!saved.success) return alert(`프리셋을 저장하지 못했습니다: ${saved.error ?? '알 수 없는 오류'}`);
      localStorage.setItem(activePresetStorageKey, customPresetPrefix + name);
      await refreshPresetMenu();
    });
    addButton.replaceWith(input);
    input.focus();
  });

  const result = await window.ipcApi.listKeyMappingPresets();
  const presetButtons = result.presets.map((name, index) => {
    const row = document.createElement('div');
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: name });
    const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'settings-preset-delete', title: `${name} 삭제` });
    button.draggable = true;
    button.classList.toggle('settings-preset-active', activePresetId() === customPresetPrefix + name);
    remove.innerHTML = '&#xE18E;';
    remove.ariaLabel = remove.title;
    button.addEventListener('click', async () => {
      const loaded = await window.ipcApi.loadKeyMappingPreset(name);
      if (!loaded.success || !loaded.mapping) return alert(`프리셋을 불러오지 못했습니다: ${loaded.error ?? '알 수 없는 오류'}`);
      localStorage.setItem(activePresetStorageKey, customPresetPrefix + name);
      setShortcutMapping(loaded.mapping);
      renderShortcuts();
    });
    button.addEventListener('dragstart', event => {
      event.dataTransfer?.setData('text/preset-index', String(index));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      row.classList.add('settings-preset-dragging');
    });
    button.addEventListener('dragend', clearPresetDragState);
    row.addEventListener('dragover', event => {
      const from = Number(event.dataTransfer?.getData('text/preset-index'));
      if (!Number.isInteger(from)) return;
      event.preventDefault();
      clearPresetDropMarkers();
      const rect = row.getBoundingClientRect();
      row.classList.add(event.clientY < rect.top + rect.height / 2 ? 'settings-preset-drop-before' : 'settings-preset-drop-after');
    });
    row.addEventListener('drop', async event => {
      event.preventDefault();
      const from = Number(event.dataTransfer?.getData('text/preset-index'));
      if (!Number.isInteger(from)) return;
      const rect = row.getBoundingClientRect();
      const after = event.clientY >= rect.top + rect.height / 2;
      clearPresetDragState();
      const order = [...result.presets];
      const [moved] = order.splice(from, 1);
      let insertAt = index + Number(after);
      if (from < insertAt) insertAt--;
      order.splice(insertAt, 0, moved);
      const reordered = await window.ipcApi.reorderKeyMappingPresets(order);
      if (!reordered.success) return alert(`프리셋 순서를 저장하지 못했습니다: ${reordered.error ?? '알 수 없는 오류'}`);
      await refreshPresetMenu();
    });
    remove.addEventListener('click', async () => {
      await presetSaveQueue;
      const deleted = await window.ipcApi.deleteKeyMappingPreset(name);
      if (!deleted.success) return alert(`프리셋을 제거하지 못했습니다: ${deleted.error ?? '알 수 없는 오류'}`);
      if (activePresetId() === customPresetPrefix + name) localStorage.setItem(activePresetStorageKey, 'none');
      await refreshPresetMenu();
    });
    row.append(button, remove);
    return row;
  });
  presetMenu.replaceChildren(defaultButton, ...presetButtons, addButton);
}

presetToggle.addEventListener('click', async () => {
  presetMenu.hidden = !presetMenu.hidden;
  presetToggle.setAttribute('aria-expanded', String(!presetMenu.hidden));
  if (!presetMenu.hidden) {
    await refreshPresetMenu();
    presetMenu.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
});

async function refreshSceneStatus(): Promise<void> {
  if (openedFromWelcome) return;
  const data = loadedObjectGroup.userData;
  const objects = data.objectUuidToInstance as Map<string, { mesh: { userData: { displayType?: string } } }> | undefined;
  const items = data.objectIsItemDisplay as Set<string> | undefined;
  const names = data.objectNames as Map<string, string> | undefined;
  // Every text display has an options entry; walking all objects instead stalls large scenes.
  const textIds = new Set([...(data.objectTextDisplayOptions as Map<string, unknown> | undefined)?.keys() ?? []]
    .filter(uuid => objects?.get(uuid)?.mesh.userData.displayType === 'text_display'));
  const labels = new Map<string, string>();
  const objectTypes = new Map<string, number>();
  for (const [uuid, name] of names ?? []) {
    const raw = textIds.has(uuid) ? 'text_display' : name;
    let type = labels.get(raw);
    if (type === undefined) labels.set(raw, type = cleanLabel(raw));
    if (type) objectTypes.set(type, (objectTypes.get(type) ?? 0) + 1);
  }

  overlay.querySelector<HTMLOutputElement>('#scene-project-name')!.value = data.projectDetails?.name || '새 프로젝트';
  overlay.querySelector<HTMLOutputElement>('#scene-object-count')!.value = String(objects?.size ?? 0);
  overlay.querySelector<HTMLOutputElement>('#scene-group-count')!.value = String(data.groups?.size ?? 0);
  overlay.querySelector<HTMLOutputElement>('#scene-item-count')!.value = String(items?.size ?? 0);
  overlay.querySelector<HTMLOutputElement>('#scene-text-count')!.value = String(textIds.size);
  overlay.querySelector<HTMLOutputElement>('#scene-block-count')!.value = String((objects?.size ?? 0) - (items?.size ?? 0) - textIds.size);
  overlay.querySelector<HTMLOutputElement>('#scene-object-type-count')!.value = String(objectTypes.size);
  overlay.querySelector<HTMLUListElement>('#scene-object-types')!.replaceChildren(...[...objectTypes]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => Object.assign(document.createElement('li'), { textContent: `${name} (${count})` })));
  if (import.meta.env.DEV) console.assert(overlay.querySelector('#scene-object-types')!.childElementCount === Number(overlay.querySelector<HTMLOutputElement>('#scene-object-type-count')!.value), 'Scene object types are incomplete.');
  void refreshSceneVertices();
  await refreshSceneMemory();
}

let sceneVerticesPending = false;
async function refreshSceneVertices(): Promise<void> {
  if (!sceneStatusVisible() || openedFromWelcome || sceneVerticesPending) return;
  sceneVerticesPending = true;
  const data = loadedObjectGroup.userData;
  const total = overlay.querySelector<HTMLOutputElement>('#scene-vertex-count')!;
  const culled = overlay.querySelector<HTMLOutputElement>('#scene-culled-vertex-count')!;
  try {
    const detail: { counts?: Promise<SceneVertexCounts> } = {};
    window.dispatchEvent(new CustomEvent('pde:get-scene-vertex-counts', { detail }));
    const counts = await detail.counts;
    if (data !== loadedObjectGroup.userData || !sceneStatusVisible()) return;
    total.value = String(counts?.total ?? '-');
    culled.value = String(counts?.culled ?? '-');
  } catch {
    total.value = culled.value = '-';
  } finally {
    sceneVerticesPending = false;
  }
}

async function refreshSceneMemory(): Promise<void> {
  const bytes = await window.ipcApi.getPdeMemoryUsage().catch(() => 0);
  overlay.querySelector<HTMLOutputElement>('#scene-memory')!.value = bytes ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : '-';
}

const sceneStatusVisible = () => !overlay.hidden && !overlay.querySelector<HTMLElement>('[data-settings-content="scene"]')!.hidden;

toolbarPosition.value = localStorage.getItem('pdeToolbarPosition') === 'bottom' ? 'bottom' : 'top';
cameraType.value = localStorage.getItem('pdeCameraType') === 'orthographic' ? 'orthographic' : 'perspective';
toolbar.classList.toggle('toolbar-bottom', toolbarPosition.value === 'bottom');
fovInput.value = localStorage.getItem('pdeCameraFov') ?? '80';
fovOutput.value = `${fovInput.value}°`;
renderScale.value = localStorage.getItem('pdeRenderScale') ?? '1';
if (!renderScale.value) renderScale.value = '1';
const savedGridHeight = Number(localStorage.getItem('pdeGridHeight'));
gridAxesVisibleInput.checked = localStorage.getItem('pdeGridAxesVisible') !== 'false';
gridHeightInput.value = String(Number.isFinite(savedGridHeight) ? savedGridHeight : 0);
localStorage.setItem('pdeGridHeight', gridHeightInput.value);
const savedScaleMode = localStorage.getItem('pdeScaleMode') === 'blockbench';
if (savedScaleMode !== blockbenchScaleMode) toggleBlockbenchScaleMode();
scaleMode.value = blockbenchScaleMode ? 'blockbench' : 'default';
objectReplaceMode.value = localStorage.getItem('pdeObjectReplaceMode') === 'preserve-visible-size' ? 'preserve-visible-size' : 'default';
headAtlasLayout.value = localStorage.getItem('pdeHeadAtlasLayout') === 'blockbench' ? 'blockbench' : 'default';
// Heads already in any open project fix the layout, so the select locks and its row explains why.
function syncHeadAtlasLayoutLock(): void {
  const locked = isPlayerHeadAtlasLayoutInUse();
  headAtlasLayout.disabled = locked;
  if (locked) headAtlasLayout.value = getPlayerHeadAtlasLayout();
  headAtlasLayout.closest('label')!.title = locked
    ? '헤드 텍스쳐가 있는 프로젝트가 열려 있어 바꿀 수 없습니다. 헤드를 모두 지우거나 해당 프로젝트를 닫으면 바꿀 수 있습니다.'
    : '이후에 추가하는 헤드 텍스쳐부터 적용됩니다';
}

function selectSettingsPage(selectedPage: string): void {
  if (openedFromWelcome && selectedPage !== 'general' && selectedPage !== 'shortcuts') return;
  overlay.querySelectorAll<HTMLButtonElement>('[data-settings-page]').forEach(button => {
    button.classList.toggle('active', button.dataset.settingsPage === selectedPage);
  });
  overlay.querySelectorAll<HTMLElement>('[data-settings-content]').forEach(page => {
    page.hidden = page.dataset.settingsContent !== selectedPage;
  });
}

export function openSettings(options: {
  initialPage?: 'general' | 'shortcuts' | 'scene' | 'reset';
  fromWelcome?: boolean;
  onClose?: () => void;
} = {}): HTMLElement {
  if (!overlay.hidden) return overlay;
  openedFromWelcome = options.fromWelcome ?? false;
  onSettingsClose = options.onClose;
  overlay.querySelectorAll<HTMLButtonElement>('[data-settings-page]').forEach(button => {
    button.disabled = openedFromWelcome && (button.dataset.settingsPage === 'scene' || button.dataset.settingsPage === 'reset');
  });
  overlay.querySelectorAll<HTMLElement>('[data-settings-content]').forEach(page => {
    page.inert = openedFromWelcome && (page.dataset.settingsContent === 'scene' || page.dataset.settingsContent === 'reset');
  });
  selectSettingsPage(openedFromWelcome && options.initialPage !== 'shortcuts' ? 'general'
    : options.initialPage ?? overlay.querySelector<HTMLButtonElement>('.settings-nav .active')!.dataset.settingsPage!);
  overlay.hidden = false;
  if (!openedFromWelcome) void refreshSceneStatus();
  void googleLogin.refresh();
  syncHeadAtlasLayoutLock();
  openWithAnimation(settingsWindow);
  closeButton.focus();
  return overlay;
}

function closeSettings(): void {
  if (overlay.hidden || settingsClosing) return;
  cancelShortcutCapture?.();
  googleLogin.cancel();
  settingsClosing = true;
  void closeWithAnimation(settingsWindow).then(() => {
    overlay.hidden = true;
    settingsClosing = false;
    const onClose = onSettingsClose;
    onSettingsClose = undefined;
    if (onClose) onClose();
    else settingsButton.focus();
  });
}

overlay.querySelectorAll<HTMLButtonElement>('[data-settings-page]').forEach(button => {
  button.addEventListener('click', () => {
    if (button.disabled) return;
    selectSettingsPage(button.dataset.settingsPage!);
    if (button.dataset.settingsPage === 'scene') void refreshSceneStatus();
  });
});

window.addEventListener('pde:scene-updated', event => {
  if (sceneStatusVisible() && !(event as CustomEvent<{ texturesOnly?: boolean } | null>).detail?.texturesOnly) void refreshSceneStatus();
});
window.addEventListener('pde:project-name-changed', event => {
  overlay.querySelector<HTMLOutputElement>('#scene-project-name')!.value = (event as CustomEvent<string>).detail || '새 프로젝트';
});
// Object counts follow scene events; GPU culling and memory can change without scene edits.
setInterval(() => {
  if (sceneStatusVisible() && !openedFromWelcome) {
    void refreshSceneMemory();
    void refreshSceneVertices();
  }
}, 1000);

toolbarPosition.addEventListener('change', () => {
  setSceneToolbarPosition(toolbarPosition.value);
});
window.addEventListener('pde:toolbar-settings-changed', () => {
  toolbarPosition.value = localStorage.getItem('pdeToolbarPosition') === 'bottom' ? 'bottom' : 'top';
});
cameraType.addEventListener('change', () => {
  localStorage.setItem('pdeCameraType', cameraType.value);
  window.dispatchEvent(new CustomEvent('pde:camera-type-changed', { detail: cameraType.value }));
});
window.addEventListener('pde:camera-type-applied', (event: Event) => {
  cameraType.value = (event as CustomEvent<string>).detail === 'orthographic' ? 'orthographic' : 'perspective';
});
fovInput.addEventListener('input', () => {
  fovOutput.value = `${fovInput.value}°`;
  localStorage.setItem('pdeCameraFov', fovInput.value);
  window.dispatchEvent(new CustomEvent('pde:camera-fov-changed', { detail: fovInput.valueAsNumber }));
});
renderScale.addEventListener('change', () => {
  localStorage.setItem('pdeRenderScale', renderScale.value);
  window.dispatchEvent(new CustomEvent('pde:render-scale-changed', { detail: Number(renderScale.value) }));
});
gridAxesVisibleInput.addEventListener('change', () => {
  localStorage.setItem('pdeGridAxesVisible', String(gridAxesVisibleInput.checked));
  window.dispatchEvent(new CustomEvent('pde:grid-axes-visibility-changed', { detail: gridAxesVisibleInput.checked }));
});
gridHeightInput.addEventListener('change', () => {
  const value = Number(gridHeightInput.value);
  if (!Number.isFinite(value)) {
    gridHeightInput.value = localStorage.getItem('pdeGridHeight') ?? '0';
    return;
  }
  gridHeightInput.value = String(value);
  localStorage.setItem('pdeGridHeight', gridHeightInput.value);
  window.dispatchEvent(new CustomEvent('pde:grid-height-changed', { detail: value }));
});
scaleMode.addEventListener('change', () => {
  if ((scaleMode.value === 'blockbench') !== blockbenchScaleMode) toggleBlockbenchScaleMode();
  localStorage.setItem('pdeScaleMode', scaleMode.value);
});
objectReplaceMode.addEventListener('change', () => localStorage.setItem('pdeObjectReplaceMode', objectReplaceMode.value));
headAtlasLayout.addEventListener('change', () => {
  localStorage.setItem('pdeHeadAtlasLayout', headAtlasLayout.value);
  applyStoredPlayerHeadAtlasLayout();
});
window.addEventListener('pde:blockbench-scale-mode-changed', () => {
  scaleMode.value = blockbenchScaleMode ? 'blockbench' : 'default';
});
const rotationSensitivityInput = overlay.querySelector<HTMLInputElement>('#rotation-sensitivity')!;
rotationSensitivityInput.value = localStorage.getItem('pdeRotationSensitivity') ?? '1';
rotationSensitivityInput.addEventListener('change', () => {
  const value = Number(rotationSensitivityInput.value);
  if (!Number.isFinite(value) || value <= 0) {
    rotationSensitivityInput.value = localStorage.getItem('pdeRotationSensitivity') ?? '1';
    return;
  }
  rotationSensitivityInput.value = String(value);
  localStorage.setItem('pdeRotationSensitivity', rotationSensitivityInput.value);
  window.dispatchEvent(new Event('pde:gizmo-drag-values-changed'));
});
rotationSensitivityInput.addEventListener('keydown', event => { if (event.key === 'Enter') rotationSensitivityInput.blur(); });
const gizmoDistanceScaleInput = overlay.querySelector<HTMLInputElement>('#gizmo-distance-scale')!;
gizmoDistanceScaleInput.checked = localStorage.getItem('pdeGizmoDistanceScale') !== 'false';
gizmoDistanceScaleInput.addEventListener('change', () => {
  localStorage.setItem('pdeGizmoDistanceScale', String(gizmoDistanceScaleInput.checked));
  window.dispatchEvent(new Event('pde:gizmo-drag-values-changed'));
});
const creativeInventoryInput = overlay.querySelector<HTMLInputElement>('#creative-inventory')!;
creativeInventoryInput.checked = localStorage.getItem('pdeCreativeInventory') === 'true';
creativeInventoryInput.addEventListener('change', () => {
  localStorage.setItem('pdeCreativeInventory', String(creativeInventoryInput.checked));
});
initDragAlignInput(overlay.querySelector<HTMLInputElement>('#drag-align')!);
overlay.querySelectorAll<HTMLElement>('.settings-drag-value').forEach(initDragValueInput);

overlay.querySelectorAll<HTMLButtonElement>('[data-reset-scope]').forEach(button => {
  button.addEventListener('click', async () => {
    if (openedFromWelcome) return;
    const scope = button.dataset.resetScope as 'cache' | 'assets';
    const label = scope === 'cache' ? 'PDE 캐시' : '에셋 캐시';
    if (!confirm(`${label}를 삭제하고 PDE를 재시작할까요?`)) return;
    button.disabled = true;
    const result = await window.ipcApi.resetPdeData(scope).catch(error => ({ success: false, error: String(error) }));
    if (!result.success) {
      button.disabled = false;
      alert(`초기화하지 못했습니다: ${result.error ?? '알 수 없는 오류'}`);
    }
  });
});

overlay.querySelector<HTMLButtonElement>('#force-gc')!.addEventListener('click', async event => {
  if (openedFromWelcome) return;
  const button = event.currentTarget as HTMLButtonElement;
  const status = overlay.querySelector<HTMLElement>('#memory-cleanup-status')!;
  button.disabled = true;
  button.textContent = '정리 중…';
  status.hidden = true;
  try {
    const result = await window.ipcApi.forceGarbageCollection();
    await refreshSceneMemory();
    status.textContent = result.success ? '메모리 정리를 완료했습니다.' : `메모리를 정리하지 못했습니다: ${result.error ?? '알 수 없는 오류'}`;
  } catch (error) {
    status.textContent = `메모리를 정리하지 못했습니다: ${String(error)}`;
  } finally {
    button.disabled = false;
    button.textContent = '메모리 정리';
    status.hidden = false;
  }
});

settingsButton.addEventListener('click', () => { openSettings(); });
closeButton.addEventListener('click', closeSettings);
closeOnBackdropClick(overlay, closeSettings);
overlay.addEventListener('keydown', event => {
  if (handleExpandCollapseShortcut(event, () => false)) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeSettings();
  }
  if (!openedFromWelcome) event.stopPropagation();
});
document.addEventListener('keydown', event => {
  const target = event.target;
  if (matchesShortcut(event, 'openSettings') && overlay.hidden && !(target instanceof HTMLElement && (target.matches('input, textarea') || target.isContentEditable))) {
    event.preventDefault();
    openSettings();
  } else if (event.key === 'Escape') closeSettings();
});
