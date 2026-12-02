import { loadedObjectGroup } from '../../load-project/display/display-instancing';
import { isProjectDirty } from '../../save/save-state';

let activeProjectId: string | undefined;
const indicator = document.getElementById('project-save-state');

export function refreshSaveIndicator(): void {
    if (!indicator) return;
    const name = (loadedObjectGroup.userData.projectDetails as { name?: string } | undefined)?.name || '새 프로젝트';
    indicator.textContent = name;
    if (activeProjectId === undefined || !isProjectDirty(activeProjectId)) return;
    const dot = document.createElement('span');
    dot.className = 'menu-bar-project-dirty';
    dot.title = '저장되지 않은 변경 사항';
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', '저장되지 않음');
    indicator.append(dot);
}

window.addEventListener('pde:active-project-changed', (event: CustomEvent<string>) => {
    activeProjectId = event.detail;
    refreshSaveIndicator();
});
for (const type of ['pde:history-recorded', 'pde:after-history-change', 'pde:project-saved']) window.addEventListener(type, refreshSaveIndicator);
