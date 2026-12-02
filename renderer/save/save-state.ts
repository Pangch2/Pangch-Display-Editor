import { historyHead } from '../controls/undo-redo/undo-redo';

// Undo stack head at the last save/open; a project is dirty while its head differs.
const savedHeads = new Map<string, unknown>();

export function markProjectSaved(id: string, head: unknown = historyHead(id)): void {
    savedHeads.set(id, head);
    window.dispatchEvent(new Event('pde:project-saved'));
}

export function isProjectDirty(id: string): boolean {
    return historyHead(id) !== savedHeads.get(id);
}

export function forgetProjectSaveState(id: string): void {
    savedHeads.delete(id);
}
