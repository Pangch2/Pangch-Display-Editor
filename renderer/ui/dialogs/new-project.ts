import { getActiveProjectId, replaceProject } from '../../load-project/pbde/upload-pbde';
import { saveProject } from '../../save/save-project';
import { isProjectDirty } from '../../save/save-state';
import { openWithAnimation, closeWithAnimation } from '../common/ui-open-close.js';

export function openNewProjectDialog(): void {
    const projectId = getActiveProjectId();
    if (!projectId || !isProjectDirty(projectId)) return replaceProject();
    openUnsavedChangesDialog('정말 새 프로젝트를 생성하시겠습니까?', replaceProject);
}

/** Save / discard prompt for the active project; proceed runs only if that project is still active. */
export function openUnsavedChangesDialog(title: string, proceed: () => void): void {
    if (document.getElementById('new-project-dialog')) return;
    const projectId = getActiveProjectId();
    const dialog = document.createElement('dialog');
    dialog.id = 'new-project-dialog';
    dialog.className = 'settings-window new-project-window';
    dialog.setAttribute('aria-labelledby', 'new-project-title');
    dialog.setAttribute('aria-describedby', 'new-project-warning');
    dialog.innerHTML = `
        <h2 id="new-project-title"></h2>
        <footer>
            <button type="button" class="project-ui-button" data-save autofocus>저장</button>
            <button type="button" class="project-ui-button" data-discard>저장하지 않기</button>
        </footer>
        <p id="new-project-warning">주의: 저장하지 않으면 현재 작업을 되돌릴 수 없습니다.</p>`;
    dialog.querySelector('h2')!.textContent = title;
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')];
    let busy = false;
    const close = async () => {
        busy = true;
        await closeWithAnimation(dialog);
        dialog.close();
        dialog.remove();
    };
    const finish = async (save: boolean) => {
        if (busy) return;
        busy = true;
        buttons.forEach(button => { button.disabled = true; });
        if (save && !await saveProject()) {
            busy = false;
            buttons.forEach(button => { button.disabled = false; });
            buttons[0].focus();
            return;
        }
        if (getActiveProjectId() === projectId) proceed();
        await close();
    };
    buttons[0].onclick = () => { void finish(true); };
    buttons[1].onclick = () => { void finish(false); };
    const cancel = (event: Event) => {
        event.preventDefault();
        if (!busy) void close();
    };
    dialog.addEventListener('cancel', cancel);
    dialog.addEventListener('click', event => {
        const rect = dialog.getBoundingClientRect();
        if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) cancel(event);
    });
    dialog.addEventListener('keydown', event => {
        if (event.key === 'Escape') cancel(event);
        event.stopPropagation();
    });
    document.body.append(dialog);
    dialog.showModal();
    openWithAnimation(dialog);
}
