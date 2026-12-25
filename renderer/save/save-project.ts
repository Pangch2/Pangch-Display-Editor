import { loadedObjectGroup } from '../load-project/display/display-instancing';
import { encodePdeProject } from './pde-format';
import { serializeProject } from './project-state';
import { commitFocusedProjectEdit, flushProjectEdits } from './pending-edits';
import { markProjectSaved } from './save-state';
import { historyHead } from '../controls/undo-redo/undo-redo';

let activeProjectId: string | undefined;
let projectRevision = 0;
let saving = false;

window.addEventListener('pde:active-project-changed', (event: CustomEvent<string>) => {
    activeProjectId = event.detail;
    projectRevision++;
    window.ipcApi.setActiveProject?.(activeProjectId);
});

/** driveName saves to that file in the Google Drive PDE folder instead of the project's current place. */
export async function saveProject(saveAs = false, driveName?: string): Promise<boolean> {
    if (saving || !activeProjectId) return false;
    saving = true;
    const id = activeProjectId;
    const revision = projectRevision;
    try {
        commitFocusedProjectEdit();
        await flushProjectEdits();
        if (revision !== projectRevision) return false;
        const project = serializeProject(loadedObjectGroup);
        const head = historyHead(id);
        const data = encodePdeProject(project);
        const result = driveName === undefined ? await window.ipcApi.saveProject(id, project.name, data, saveAs)
            : await window.ipcApi.googleDrive.save(id, data, driveName);
        if (!result.success && !result.canceled) throw new Error(result.error ?? '파일을 저장할 수 없습니다.');
        if (result.success) markProjectSaved(id, head);
        return result.success && revision === projectRevision;
    } catch (error) {
        window.alert(`프로젝트 저장 실패: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    } finally { saving = false; }
}

window.addEventListener('keydown', event => {
    if (document.querySelector('dialog[open], .settings-overlay:not([hidden])')) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat && !event.isComposing) void saveProject(event.shiftKey);
}, true);
