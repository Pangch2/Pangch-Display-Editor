import { loadedObjectGroup as root } from '../../load-project/display/display-instancing';
import { animationClips } from '../../animation/animation-data';
import { animationProjectData } from '../../animation/animation-state';
import { animationCameraObject } from '../../animation/animation-camera';
import { exportAnimationDatapack } from '../../animation/export/animation-export';
import { bakeQualities, type BakeQuality } from '../../animation/export/animation-bake';
import { animationNamespace, clipFunctionNames, type SeatLayout } from '../../animation/export/animation-datapack';
import { openWithAnimation, closeWithAnimation, closeOnBackdropClick } from '../common/ui-open-close.js';

// Slider stops; custom keeps whatever the options below are set to.
const presets: (BakeQuality | undefined)[] = [undefined, bakeQualities.performance, bakeQualities.balanced, bakeQualities.quality];

const dialog = document.createElement('dialog');
dialog.id = 'animation-export-dialog';
dialog.className = 'settings-window summon-command-window';
dialog.setAttribute('aria-labelledby', 'animation-export-title');
dialog.innerHTML = `
  <header><h2 id="animation-export-title">애니메이션 내보내기</h2><button class="settings-close" type="button" aria-label="닫기">×</button></header>
  <div class="summon-command-body">
    <div class="animation-export-options">
      <section class="animation-settings-section">
        <strong>저장</strong>
        <label class="settings-row"><span>데이터팩 이름</span><input id="animation-export-name" type="text" maxlength="64" spellcheck="false"></label>
        <div class="settings-row"><span id="animation-export-format-label">저장 형식</span>
          <div class="summon-command-modes" role="group" aria-labelledby="animation-export-format-label">
            <button type="button" data-folder="false" aria-pressed="true">zip</button><button type="button" data-folder="true" aria-pressed="false">폴더</button>
          </div>
        </div>
        <label class="settings-row"><span>저장 폴더 경로</span><input id="animation-export-directory" type="text" placeholder="비워 두면 저장할 때 선택" spellcheck="false"></label>
      </section>
      <section class="animation-settings-section">
        <strong>움직임</strong>
        <div class="settings-row"><span id="animation-export-quality-label">애니메이션 품질</span>
          <div class="animation-export-quality">
            <input id="animation-export-quality" type="range" min="0" max="3" step="1" value="2" aria-labelledby="animation-export-quality-label">
            <div class="animation-export-stops">
              <button type="button" data-stop="0">커스텀</button>
              <button type="button" data-stop="1" title="같은 움직임을 합치고, 2틱 단위로 자세를 보내 그 사이는 보간으로 잇습니다">성능 우선</button>
              <button type="button" data-stop="2" title="같은 움직임은 합치고, 멈춰 있던 파츠가 움직이기 1틱 전에 자세를 다시 보냅니다">균형</button>
              <button type="button" data-stop="3" title="움직이는 모든 틱을 내보냅니다">품질 우선</button>
            </div>
          </div>
        </div>
        <details class="animation-export-details"><summary>세부 설정</summary>
          <div class="settings-row" title="이전 프레임과 같은 움직임(같은 직선 경로)이 이어지는 프레임은 내보내지 않습니다"><span id="animation-export-merge-label">같은 움직임 합치기</span><input id="animation-export-merge" type="checkbox" aria-labelledby="animation-export-merge-label"></div>
          <div class="settings-row" title="움직임이 바뀌는 틱에 그 파츠만 다시 보냅니다. 다른 파츠 때문에 모든 파츠를 같이 다시 보내지 않아 NBT 쓰기와 MSPT가 크게 줄지만, 서버가 느릴 때 파츠끼리 어긋날 수 있습니다. (같은 움직임 합치기가 켜져 있고 공유 틱 오차가 0일 때만)"><span id="animation-export-independent-label">파츠별 따로 갱신</span><input id="animation-export-independent" type="checkbox" aria-labelledby="animation-export-independent-label"></div>
          <label class="settings-row" title="이 틱 간격으로만 자세를 보내고, 보간 시간을 그 간격에 맞춰 사이를 잇습니다. 1이면 매 틱입니다. 모델·엔티티 교체는 정확한 틱에 유지됩니다."><span>양자화 (틱)</span><input id="animation-export-quantize" type="number" min="1" step="1" value="1"></label>
          <label class="settings-row" title="파츠들의 갱신 틱을 함께 골라 NBT 쓰기를 줄입니다. 값이 클수록 덜 씁니다. 허용 오차는 자동으로 바뀝니다. 속도나 방향이 갑자기 튀거나 맞닿은 파츠끼리 벌어져 눈에 띌 곳은 촘촘히 갱신하고, 티가 거의 안 나는 곳은 드물게 갱신합니다. 눈꺼풀처럼 얇게 겹친 파츠는 앞뒤 순서를 지켜 가려지지 않게 합니다. 어디서도 원래 자세에서 이 거리(블록)의 두 배를 넘게 벗어나지 않습니다. 0이면 끕니다. 옆의 픽셀은 1080p 화면, 시야 70 기준이며 거리가 두 배면 절반이 됩니다. (같은 움직임 합치기가 켜져 있을 때만)"><span>공유 틱 오차 (블록)</span><span class="animation-export-error"><input id="animation-export-pose-error" type="number" min="0" step="0.001" value="0"><output id="animation-export-pose-pixels"></output></span></label>
          <div class="settings-row" title="멈춰 있던 파츠가 움직이기 1틱 전에 자세를 다시 보냅니다 (같은 움직임 합치기가 켜져 있을 때만)"><span id="animation-export-preroll-label">이동 1틱 전 보정</span><input id="animation-export-preroll" type="checkbox" aria-labelledby="animation-export-preroll-label"></div>
        </details>
      </section>
      <section class="animation-settings-section">
        <strong>서버 부하</strong>
        <div class="settings-row" title="루트와 디스플레이 사이에 두는 보조 부모(item_display)입니다. play/stop/remove는 루트·보조 부모·파츠 어디서 실행해도 루트로 전달됩니다. 이 옵션을 바꿔 내보내면 모델을 다시 소환해 주세요."><span id="animation-export-seats-label">좌석</span>
          <div class="summon-command-modes" role="group" aria-labelledby="animation-export-seats-label">
            <button type="button" data-seats="none" title="디스플레이를 모두 루트에 바로 태웁니다. 디스플레이가 수백 개면 MSPT가 급증합니다.">사용 안 함</button>
            <button type="button" data-seats="order" title="소환 순서대로 50개씩 나눠 태웁니다 (예전의 루트 확장).">소환 순서</button>
            <button type="button" data-seats="motion" title="같은 틱에 움직이는 디스플레이끼리 태우고 필요한 좌석만 찾아가서 재생이 가장 가볍습니다. 디스플레이의 소환 순서가 바뀌고, 애니메이션을 고쳐 다시 내보내면 모델을 다시 소환해야 합니다.">움직임별</button>
          </div>
        </div>
      </section>
    </div>
    <div class="summon-command-toolbar"><output></output><button type="button" id="animation-export-save">데이터팩 저장</button></div>
    <textarea id="animation-export-text" class="pde-input" aria-label="데이터팩 함수" wrap="off" readonly spellcheck="false"></textarea>
    <p role="status" aria-live="polite"></p>
  </div>`;
document.body.append(dialog);
const summary = dialog.querySelector<HTMLOutputElement>('.summon-command-toolbar output')!;
const text = dialog.querySelector('textarea')!;
const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
const save = dialog.querySelector<HTMLButtonElement>('#animation-export-save')!;
const nameInput = dialog.querySelector<HTMLInputElement>('#animation-export-name')!;
const directoryInput = dialog.querySelector<HTMLInputElement>('#animation-export-directory')!;
const formatButtons = [...dialog.querySelectorAll<HTMLButtonElement>('[data-folder]')];
const range = dialog.querySelector<HTMLInputElement>('#animation-export-quality')!;
const stops = [...dialog.querySelectorAll<HTMLButtonElement>('[data-stop]')];
const merge = dialog.querySelector<HTMLInputElement>('#animation-export-merge')!;
const independent = dialog.querySelector<HTMLInputElement>('#animation-export-independent')!;
const quantize = dialog.querySelector<HTMLInputElement>('#animation-export-quantize')!;
const poseError = dialog.querySelector<HTMLInputElement>('#animation-export-pose-error')!;
const posePixels = dialog.querySelector<HTMLOutputElement>('#animation-export-pose-pixels')!;
const preroll = dialog.querySelector<HTMLInputElement>('#animation-export-preroll')!;
const details = dialog.querySelector('details')!;
const seatButtons = [...dialog.querySelectorAll<HTMLButtonElement>('[data-seats]')];
let running: AbortController | undefined;
let closing = false;

// Export options and the last saved path are saved with the project; localStorage holds the defaults for projects without them.
const storageKey = 'pdeAnimationExport';
type StoredOptions = { folder?: boolean; quality?: string; merge?: boolean; independent?: boolean; quantize?: string; poseError?: string; preroll?: boolean; seats?: string; path?: string; directory?: string;
  /** Older versions: seats 'order' when true. */
  expandRoot?: boolean };
let stored: StoredOptions = {};
try { stored = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {}; } catch { /* unreadable: defaults */ }

const projectDetails = () => root.userData.projectDetails as { name?: string; datapackName?: string; animationExport?: StoredOptions } | undefined;
const projectName = () => projectDetails()?.name || 'project';
const exportName = () => nameInput.value.trim() || projectName();
const validTicks = (value: string) => Number.isSafeInteger(Number(value)) && Number(value) >= 1;
const validError = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
// Minecraft's default 70° vertical view on a 1080-pixel screen: a block 3 blocks away is 1080 / (6 tan 35°) ≈ 257 pixels tall.
const pixels = (blocks: number) => Number((blocks * 1080 / (6 * Math.tan(35 * Math.PI / 180))).toPrecision(2));
const pressed = (button: HTMLButtonElement) => button.getAttribute('aria-pressed') === 'true';
const chosen = (group: HTMLButtonElement[]) => group.find(pressed) ?? group[0];
const press = (group: HTMLButtonElement[], button: HTMLButtonElement | undefined) => button && group.forEach(other => other.setAttribute('aria-pressed', String(other === button)));

function storeOptions(path = stored.path): void {
  stored = { folder: pressed(formatButtons[1]), directory: directoryInput.value.trim(), quality: range.value,
    merge: merge.checked, independent: independent.checked, quantize: quantize.value, poseError: poseError.value, preroll: preroll.checked, seats: chosen(seatButtons).dataset.seats, path };
  localStorage.setItem(storageKey, JSON.stringify(stored));
  const details = projectDetails();
  if (details) details.animationExport = { ...stored };
}

function showQuality(): void {
  const preset = presets[Number(range.value)];
  if (preset) {
    merge.checked = preset.merge;
    independent.checked = preset.independent === true;
    preroll.checked = preset.preroll;
    quantize.value = String(preset.quantize);
    poseError.value = String(preset.poseError ?? 0);
  }
  // Preroll, independent restarts and the shared ticks only apply to merged motion.
  if (!merge.checked) preroll.checked = independent.checked = false;
  preroll.disabled = independent.disabled = poseError.disabled = !merge.checked;
  const blocks = Number(poseError.value);
  posePixels.value = !validError(poseError.value) ? '' : poseError.disabled || !blocks ? '꺼짐' : `3블록에서 최대 ${pixels(blocks * 2)}px, 맞닿은 곳 보통 ${pixels(blocks / 2)}px 이하`;
  stops.forEach((stop, index) => stop.setAttribute('aria-pressed', String(index === Number(range.value))));
  if (!preset) details.open = true;
}

function showFunctions(): void {
  const data = animationProjectData(root), ns = animationNamespace(exportName());
  const clips = data ? animationClips(data).map(clip => clip.name ?? '기본') : [];
  const names = clipFunctionNames(clips);
  summary.value = `네임스페이스 ${ns} · 동작 ${clips.length}개`;
  const cutscenes = animationCameraObject(root) ? names.map((name, index) => `execute as <부모 엔티티> run function ${ns}:cutscene/${name}   # ${clips[index]} 컷씬 (가장 가까운 플레이어가 카메라 관전)`) : [];
  text.value = [`function ${ns}:summon`, ...names.map((name, index) => `execute as <부모 엔티티> run function ${ns}:play/${name}   # ${clips[index]}`), ...cutscenes,
    `execute as <부모 엔티티> run function ${ns}:stop`, `execute as <부모 엔티티> run function ${ns}:remove`].join('\n');
}

range.addEventListener('input', showQuality);
stops.forEach((stop, index) => stop.onclick = () => {
  range.value = String(index);
  showQuality();
});
// Changing an option by hand leaves the presets.
for (const input of [merge, independent, quantize, poseError, preroll]) input.addEventListener('input', () => {
  range.value = '0';
  showQuality();
});
for (const group of [formatButtons, seatButtons]) for (const button of group) button.onclick = () => press(group, button);
nameInput.addEventListener('input', () => {
  // Empty follows the project name.
  const details = projectDetails();
  if (details) details.datapackName = nameInput.value.trim();
  showFunctions();
});
function applyOptions(options: StoredOptions): void {
  stored = { ...options, path: typeof options.path === 'string' ? options.path : undefined };
  press(formatButtons, formatButtons.find(button => button.dataset.folder === String(options.folder === true)));
  directoryInput.value = typeof options.directory === 'string' ? options.directory : '';
  range.value = stops.some(stop => stop.dataset.stop === options.quality) ? options.quality! : '2';
  // Only the custom stop keeps these; a preset overwrites them in showQuality.
  merge.checked = options.merge === true;
  independent.checked = options.independent === true;
  preroll.checked = options.preroll === true;
  // Older versions stored an error limit such as 0.01 here.
  quantize.value = typeof options.quantize === 'string' && validTicks(options.quantize) ? options.quantize : '1';
  poseError.value = typeof options.poseError === 'string' && validError(options.poseError) ? options.poseError : '0';
  const seats = options.seats ?? (options.expandRoot === true ? 'order' : 'none');
  press(seatButtons, seatButtons.find(button => button.dataset.seats === seats) ?? seatButtons[0]);
  showQuality();
}
applyOptions(stored);

function closeAnimationExport(): void {
  if (!dialog.open || closing) return;
  closing = true;
  running?.abort();
  storeOptions();
  void closeWithAnimation(dialog).then(() => {
    dialog.close();
    closing = false;
  });
}
dialog.querySelector<HTMLButtonElement>('.settings-close')!.onclick = closeAnimationExport;
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeAnimationExport();
});
closeOnBackdropClick(dialog, closeAnimationExport);
dialog.addEventListener('keydown', event => {
  // Prevent native Esc closing before the animation, including noncancelable dialog cancel events.
  if (event.key === 'Escape') {
    event.preventDefault();
    closeAnimationExport();
  }
  event.stopPropagation();
});

save.onclick = async () => {
  if (!validTicks(quantize.value)) {
    status.textContent = '양자화 값은 1 이상의 정수(틱)여야 합니다.';
    details.open = true;
    quantize.focus();
    return;
  }
  if (!validError(poseError.value)) {
    status.textContent = '공유 틱 오차는 0 이상의 숫자(블록)여야 합니다.';
    details.open = true;
    poseError.focus();
    return;
  }
  const current = running = new AbortController();
  save.disabled = true;
  status.textContent = '애니메이션을 굽는 중…';
  try {
    const { seats } = chosen(seatButtons).dataset;
    const path = await exportAnimationDatapack(root, { name: exportName(), folder: pressed(formatButtons[1]), directory: directoryInput.value.trim(),
      quality: { merge: merge.checked, independent: independent.checked, preroll: preroll.checked, quantize: Number(quantize.value), poseError: Number(poseError.value) }, seats: seats === 'none' ? undefined : seats as SeatLayout, lastPath: stored.path }, current.signal);
    if (path) storeOptions(path);
    if (!current.signal.aborted) status.textContent = path ? `저장했습니다: ${path}` : '';
  } catch (error) {
    if (!current.signal.aborted) status.textContent = `내보내기 실패: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    if (running === current) running = undefined;
    save.disabled = false;
    // Baking scrubs through every clip and restores the tick it started on.
    window.dispatchEvent(new CustomEvent('pde:animation-preview'));
  }
};

/** The shared-tick error (blocks; 0 when it is off) and the sample grid the next export uses. Only the custom quality keeps an error. */
export function exportSharedTicks(): { poseError: number; quantize: number } {
  const options = projectDetails()?.animationExport ?? stored;
  return { poseError: options.quality === '0' && options.merge === true && typeof options.poseError === 'string' && validError(options.poseError) ? Number(options.poseError) : 0,
    quantize: typeof options.quantize === 'string' && validTicks(options.quantize) ? Number(options.quantize) : 1 };
}

export function openAnimationExport(): void {
  if (dialog.open) return;
  nameInput.value = projectDetails()?.datapackName || projectName();
  applyOptions(projectDetails()?.animationExport ?? stored);
  showFunctions();
  status.textContent = '';
  dialog.showModal();
  openWithAnimation(dialog);
  save.focus();
}
