import { loadedObjectGroup } from '../../load-project/display/display-instancing';
import { getActiveProjectId, openProjects } from '../../load-project/pbde/upload-pbde';
import { saveProject } from '../../save/save-project';
import type { DriveFile, DriveState } from '../../save/google-drive';
import { initGoogleLogin } from '../common/google-login';
import { openWithAnimation, closeWithAnimation, closeOnBackdropClick } from '../common/ui-open-close.js';

const dialog = document.createElement('dialog');
dialog.id = 'google-drive-dialog';
dialog.className = 'settings-window summon-command-window';
dialog.setAttribute('aria-labelledby', 'google-drive-title');
dialog.innerHTML = `
  <header><h2 id="google-drive-title">구글 드라이브</h2><button class="settings-close" type="button" aria-label="닫기">×</button></header>
  <div class="summon-command-body">
    <div class="google-drive-row"><span id="google-drive-account"></span><button type="button" class="project-ui-button" id="google-drive-login"></button></div>
    <form class="google-drive-row"><input class="pde-input" aria-label="드라이브에 저장할 파일 이름" maxlength="200"><button class="project-ui-button">현재 프로젝트 저장</button></form>
    <div id="google-drive-list" role="group" aria-label="드라이브의 PDE 폴더"></div>
    <p role="status" aria-live="polite"></p>
  </div>`;
document.body.append(dialog);
const account = dialog.querySelector<HTMLElement>('#google-drive-account')!;
const form = dialog.querySelector('form')!;
const fileName = form.querySelector('input')!;
const list = dialog.querySelector<HTMLElement>('#google-drive-list')!;
const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
const google = initGoogleLogin(dialog.querySelector<HTMLButtonElement>('#google-drive-login')!, setBusy, render, getActiveProjectId);
let closing = false;

function closeGoogleDrive(): void {
  if (!dialog.open || closing) return;
  closing = true;
  google.cancel();
  void closeWithAnimation(dialog).then(() => {
    dialog.close();
    closing = false;
  });
}
dialog.querySelector<HTMLButtonElement>('.settings-close')!.onclick = closeGoogleDrive;
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeGoogleDrive();
});
closeOnBackdropClick(dialog, closeGoogleDrive);
dialog.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    closeGoogleDrive();
  }
  event.stopPropagation();
});

function setBusy(message: string): void {
  status.textContent = message;
  for (const control of dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>('.summon-command-body :is(button, input)')) control.disabled = true;
}

function driveFileName(state: DriveState): string {
  const projectName = (loadedObjectGroup.userData.projectDetails as { name?: string } | undefined)?.name;
  return (state.fileName ?? (projectName || 'project')).replace(/\.pde$/i, '');
}

function render(state: DriveState): void {
  account.textContent = state.email ?? '로그인하면 내 드라이브의 PDE 폴더에 .pde 파일을 저장하고, 다른 PC에서도 불러올 수 있습니다.';
  form.hidden = !state.email;
  fileName.value = driveFileName(state);
  list.replaceChildren(...(state.files ?? []).map(file => {
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'project-ui-button', title: `${file.name} 열기` });
    button.append(Object.assign(document.createElement('span'), { textContent: file.name }),
      Object.assign(document.createElement('time'), { textContent: new Date(file.modifiedTime).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }) }));
    button.onclick = () => { void openFile(file); };
    return button;
  }));
  status.textContent = state.error ?? (state.email && !state.files?.length ? 'PDE 폴더에 저장된 .pde 파일이 없습니다.' : '');
  for (const control of dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement>(':disabled')) control.disabled = false;
}

async function openFile(file: DriveFile): Promise<void> {
  setBusy(`${file.name} 여는 중…`);
  const result = await window.ipcApi.googleDrive.open(file.id, file.name);
  if (!result.success) {
    await google.refresh();
    status.textContent = result.error ?? '파일을 열 수 없습니다.';
    return;
  }
  closeGoogleDrive();
  await openProjects([new File([result.data!], file.name)], false, result.link);
}

form.onsubmit = async event => {
  event.preventDefault();
  setBusy('드라이브에 저장하는 중…');
  const saved = await saveProject(false, fileName.value);
  await google.refresh();
  if (saved) status.textContent = '저장했습니다. 이제 Ctrl + S도 이 드라이브 파일에 저장합니다.';
};

// Ctrl+S+C (save-project.ts): saves without this window, which only opens to log in or show an error.
window.addEventListener('pde:save-to-drive', async () => {
  const id = getActiveProjectId();
  const state = await window.ipcApi.googleDrive.state(id);
  if (id !== getActiveProjectId()) return;
  if (state.success && state.email) await saveProject(false, driveFileName(state));
  else openGoogleDrive();
});

export function openGoogleDrive(): void {
  if (dialog.open) return;
  dialog.showModal();
  openWithAnimation(dialog);
  void google.refresh();
}
