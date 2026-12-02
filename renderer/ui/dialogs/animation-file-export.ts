import { loadedObjectGroup as root } from '../../load-project/display/display-instancing';
import { animationClips } from '../../animation/animation-data';
import { animationData, animationProjectData } from '../../animation/animation-state';
import { exportAnimationFile } from '../../animation/animation-retarget';
import { openWithAnimation, closeWithAnimation } from '../common/ui-open-close.js';

const dialog = document.createElement('dialog');
dialog.id = 'animation-file-export-dialog';
dialog.className = 'settings-window summon-command-window';
dialog.setAttribute('aria-labelledby', 'animation-file-export-title');
dialog.innerHTML = `
  <header><h2 id="animation-file-export-title">애니메이션 내보내기</h2><button class="settings-close" type="button" aria-label="닫기">×</button></header>
  <div class="summon-command-body">
    <p>체크한 동작의 본(그룹) 키프레임과 IK를 .pdeanim 파일로 저장합니다.</p>
    <div id="animation-file-export-list" role="group" aria-label="내보낼 동작"></div>
    <button type="button" id="animation-file-export-save">저장</button>
    <p role="status" aria-live="polite"></p>
  </div>`;
document.body.append(dialog);
const list = dialog.querySelector<HTMLElement>('#animation-file-export-list')!;
const save = dialog.querySelector<HTMLButtonElement>('#animation-file-export-save')!;
const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
let closing = false;

function closeAnimationFileExport(): void {
  if (!dialog.open || closing) return;
  closing = true;
  void closeWithAnimation(dialog).then(() => {
    dialog.close();
    closing = false;
  });
}
dialog.querySelector<HTMLButtonElement>('.settings-close')!.onclick = closeAnimationFileExport;
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeAnimationFileExport();
});
dialog.addEventListener('click', event => {
  if (event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeAnimationFileExport();
});
dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeAnimationFileExport();
  }
  event.stopPropagation();
});

save.onclick = () => {
  const project = animationProjectData(root);
  const checked = new Set([...list.querySelectorAll<HTMLInputElement>('input:checked')].map(input => input.value));
  const clips = project ? animationClips(project).filter(clip => checked.has(clip.id ?? 'default')) : [];
  if (!clips.length) {
    status.textContent = '내보낼 동작을 하나 이상 체크해 주세요.';
    return;
  }
  try {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([exportAnimationFile(root, clips)], { type: 'application/json' }));
    link.download = `${clips.length === 1 ? clips[0].name ?? '기본' : 'animation'}.pdeanim`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    status.textContent = '저장했습니다.';
  } catch (error) { status.textContent = `내보내기 실패: ${error instanceof Error ? error.message : String(error)}`; }
};

export function openAnimationFileExport(): void {
  if (dialog.open) return;
  const project = animationProjectData(root), current = animationData(root);
  list.replaceChildren(...(project ? animationClips(project) : []).map(clip => {
    const label = document.createElement('label');
    label.className = 'settings-row-toggle';
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', value: clip.id ?? 'default', checked: clip === current });
    label.append(input, Object.assign(document.createElement('span'), { textContent: clip.name ?? '기본' }));
    return label;
  }));
  status.textContent = project ? '' : '애니메이션 동작이 없습니다.';
  save.disabled = !project;
  dialog.showModal();
  openWithAnimation(dialog);
  save.focus();
}
