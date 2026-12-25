import { openWithAnimation, closeWithAnimation, closeOnBackdropClick } from '../../ui/common/ui-open-close.js';
import { Group, Object3D } from 'three/webgpu';
import { isObjectBatch, type ObjectBatch } from '../../scene-store/object-access';
import { beginPbdeLoadGeneration, loadAndRenderPbde, loadedObjectGroup, notifyPlayerHeadAtlasesChanged, performSelection, updateGlobalBrightness } from '../display/mesh-builder';
import type { GlobalBrightness, LoadedSelection } from '../display/mesh-builder';
import { isPbdeLogEnabled, pbdeLogNames } from './pbde-log';
import { captureHistoryUiState, recordCreationChange, recordStateChange, refreshHistory } from '../../controls/undo-redo/scene-history.js';
import { deleteSelectedItems } from '../../controls/grouping/delete';
import { clear, deleteHistoryContext, setHistoryContext } from '../../controls/undo-redo/undo-redo.js';
import '../../save/save-project';
import type { DriveLink } from '../../save/google-drive';
import { importMcfunctionFiles, openMcfunctionFile } from '../../controls/input/selection-clipboard';
import { prepareMcfunctionFiles } from '../mcfunction/mcfunction-import';
import { currentLoadGen } from '../display/display-instancing';
import { trackProjectEdit, deferProjectChange, commitFocusedProjectEdit, settleCurrentProjectEdits } from '../../save/pending-edits';
import { autoSave } from '../../save/auto/auto-save';
import { forgetProjectSaveState, isProjectDirty, markProjectSaved } from '../../save/save-state';
import { refreshSaveIndicator } from '../../ui/toolbar/save-indicator';
import { openUnsavedChangesDialog } from '../../ui/dialogs/new-project';
import { encodePdeProjectSteps, validatePdeProjectSteps } from '../../save/pde-format';
import { serializeProjectSteps } from '../../save/project-state';
import { disposeProjectResources } from '../display/project-resources';
import { ensurePlayerHeadAtlas, getProjectPlayerHeadAtlases, setProjectPlayerHeadAtlasSizes } from '../display/player-head-atlas';

type ModalOverlayElement = HTMLDivElement & { escHandler?: (event: KeyboardEvent) => void };
type ScenePrecompileTrace = {
    available: boolean;
    profileEnabled: boolean;
    compileMs: number;
    profileMs: number;
    fullCompileMs: number;
    gpuQueueWaitMs: number;
    pipelineCacheBefore: number;
    pipelineCacheAfter: number;
    objectTraces: ScenePrecompileObjectTrace[];
};
type ScenePrecompileObjectTrace = {
    index: number;
    name: string;
    compileMs: number;
    instanceCount: number;
    materialCount: number;
    attributeKey: string;
    vertexCount: number;
};
type RenderSettledFrameTrace = {
    index: number;
    frameIntervalMs: number;
    renderCpuMs: number;
    gpuQueueWaitMs: number;
    gpuQueueAvailable: boolean;
};
type RenderSettledTrace = {
    requestedFrames: number;
    renderedFrames: number;
    frameWaitMs: number;
    gpuWaitMs: number;
    totalMs: number;
    frameIntervalsMs: number[];
    frameTraces: RenderSettledFrameTrace[];
    gpuQueueAvailable: boolean;
    pipelineCacheBefore: number;
    pipelineCacheAfter: number;
};
type RenderSettledDetail = {
    frames: number;
    traceFrames: boolean;
    waitForGpu: boolean;
    resolve: (trace: RenderSettledTrace) => void;
};
type ScenePrecompileDetail = {
    resolve: (trace: ScenePrecompileTrace) => void;
};
type CameraState = {
    position: [number, number, number];
    target: [number, number, number];
    zoom: number;
};
type ProjectState = {
    id: string;
    autoSaveRevision: number;
    children: Object3D[];
    data: Record<string, unknown>;
    camera?: CameraState;
};

const projects: ProjectState[] = [];
let activeProject = -1;
let projectTabDropMarkerEl: HTMLElement | null = null;
let projectTabDropMarkerClass: 'project-tab-drop-before' | 'project-tab-drop-after' | null = null;

export { loadedObjectGroup, addProject, loadpbde as openProjects };

export function getActiveProjectId(): string | undefined { return projects[activeProject]?.id; }export function hasProject(id: string): boolean { return projects.some(project => project.id === id); }

function registerProjectAutoSave(project: ProjectState): void {
    autoSave.register(project.id, function* () {
        const root = project === projects[activeProject] ? loadedObjectGroup : new Group();
        if (root !== loadedObjectGroup) root.userData = project.data;
        const snapshot = yield* serializeProjectSteps(root);
        yield true; // Scene read; the rest only works on the snapshot.
        yield* validatePdeProjectSteps(snapshot);
        return { name: snapshot.name, data: yield* encodePdeProjectSteps(snapshot) };
    });
}

function syncProjectAutoSaveFolders(): void {
    window.ipcApi.setAutoSaveProjects?.(projects.map(project => ({
        id: project.id, name: (project.data.projectDetails as Record<string, string> | undefined)?.name ?? '', revision: project.autoSaveRevision
    })));
}

function clearProjectTabDropMarker(): void {
    if (projectTabDropMarkerEl && projectTabDropMarkerClass) {
        projectTabDropMarkerEl.classList.remove(projectTabDropMarkerClass);
    }
    projectTabDropMarkerEl = null;
    projectTabDropMarkerClass = null;
}

function applyProjectTabDropMarker(row: HTMLElement, mode: 'before' | 'after'): void {
    const markerClass = mode === 'before' ? 'project-tab-drop-before' : 'project-tab-drop-after';
    if (projectTabDropMarkerEl === row && projectTabDropMarkerClass === markerClass) return;
    clearProjectTabDropMarker();
    row.classList.add(markerClass);
    projectTabDropMarkerEl = row;
    projectTabDropMarkerClass = markerClass;
}

function updateProjectDetails(): void {
    const details = (loadedObjectGroup.userData.projectDetails as Record<string, string> | undefined)
        ?? (loadedObjectGroup.userData.projectDetails = {});
    const panel = document.getElementById('project-details');
    if (!panel) return;

    panel.hidden = false;
    details.parentEntity ??= 'item_display';
    details.summonPosition ??= '~ ~ ~';
    document.title = details?.name ? `PDE - ${details.name}` : 'PDE';
    for (const key of ['name', 'mainNBT', 'nbt', 'parentEntity', 'summonPosition']) {
        const input = document.getElementById(`project-${key}`) as HTMLInputElement | null;
        if (!input) continue;
        input.value = details?.[key] || '';
        let historyBefore: string | null = null;
        let historyInitialValue = '';
        input.onfocus = () => {
            historyBefore = input.value;
            historyInitialValue = input.value;
        };
        input.oninput = () => {
            details[key] = input.value;
            if (key === 'name') {
                document.title = input.value ? `PDE - ${input.value}` : 'PDE';
                saveActiveProject();
                renderProjectTabs();
                window.dispatchEvent(new CustomEvent('pde:project-name-changed', { detail: input.value }));
            }
        };
        input.onblur = () => {
            if (historyBefore !== null && input.value !== historyInitialValue) {
                const before = historyBefore;
                const after = input.value;
                recordStateChange({
                    before,
                    after,
                    apply: value => {
                        const current = (loadedObjectGroup.userData.projectDetails as Record<string, string> | undefined)
                            ?? (loadedObjectGroup.userData.projectDetails = {});
                        current[key] = value;
                    },
                    refresh: () => refreshHistory(loadedObjectGroup)
                });
            }
            historyBefore = null;
        };
    }

    const enabled = document.getElementById('global-brightness-enabled') as HTMLInputElement;
    const sky = document.getElementById('global-brightness-sky') as HTMLSelectElement;
    const block = document.getElementById('global-brightness-block') as HTMLSelectElement;
    const values = Array.from({ length: 16 }, (_, value) => new Option(String(value)));
    if (!sky.length) sky.append(...values.map(option => option.cloneNode(true) as HTMLOptionElement));
    if (!block.length) block.append(...values);
    const brightness = (loadedObjectGroup.userData.globalBrightness as GlobalBrightness | undefined) ?? { enabled: false, sky: 15, block: 0 };
    enabled.checked = brightness.enabled;
    sky.value = String(brightness.sky);
    block.value = String(brightness.block);
    const applyBrightness = () => {
        const before = { ...((loadedObjectGroup.userData.globalBrightness as GlobalBrightness | undefined) ?? brightness) };
        const after = { enabled: enabled.checked, sky: Number(sky.value), block: Number(block.value) };
        updateGlobalBrightness(after);
        if (before.enabled !== after.enabled || before.sky !== after.sky || before.block !== after.block) recordStateChange({
            before,
            after,
            apply: updateGlobalBrightness,
            refresh: () => refreshHistory(loadedObjectGroup)
        });
    };
    enabled.onchange = sky.onchange = block.onchange = applyBrightness;
}

window.addEventListener('pde:history-restored', () => {
    updateProjectDetails();
    saveActiveProject();
    renderProjectTabs();
    notifyPlayerHeadAtlasesChanged();
});

function saveActiveProject(): void {
    if (activeProject < 0) return;
    projects[activeProject].children = [...loadedObjectGroup.children];
    projects[activeProject].data = Object.fromEntries(
        Object.entries(loadedObjectGroup.userData).filter(([, value]) => typeof value !== 'function')
    );
    const detail: { state?: CameraState } = {};
    window.dispatchEvent(new CustomEvent('pde:get-camera-state', { detail }));
    projects[activeProject].camera = detail.state;
}

function switchProject(index: number): void {
    if (index < 0 || index >= projects.length || index === activeProject) return;
    const targetId = projects[index].id;
    if (deferProjectChange(() => switchProject(projects.findIndex(project => project.id === targetId)))) return;
    beginPbdeLoadGeneration();
    autoSave.cancel();
    loadedObjectGroup.userData.resetSelection?.();
    saveActiveProject();
    loadedObjectGroup.clear();
    for (const [key, value] of Object.entries(loadedObjectGroup.userData)) {
        if (typeof value !== 'function') delete loadedObjectGroup.userData[key];
    }
    activeProject = index;
    window.dispatchEvent(new CustomEvent('pde:active-project-changed', { detail: projects[index].id }));
    setHistoryContext(projects[index].id);
    Object.assign(loadedObjectGroup.userData, projects[index].data);
    for (const child of projects[index].children) loadedObjectGroup.add(child);
    if (getProjectPlayerHeadAtlases().length) notifyPlayerHeadAtlasesChanged();
    else {
        // A new tab gets an empty full-size atlas, not the last loaded file's saved sizes/names.
        setProjectPlayerHeadAtlasSizes(undefined);
        ensurePlayerHeadAtlas();
    }
    if (projects[index].camera) {
        window.dispatchEvent(new CustomEvent('pde:set-camera-state', { detail: projects[index].camera }));
    }
    updateProjectDetails();
    renderProjectTabs();
    window.dispatchEvent(new CustomEvent('pde:scene-updated'));
}

function addProject(): void {
    if (deferProjectChange(addProject)) return;
    saveActiveProject();
    projects.push({ id: crypto.randomUUID(), autoSaveRevision: 0, children: [], data: {} });
    switchProject(projects.length - 1);
    registerProjectAutoSave(projects[activeProject]);
}

export function replaceProject(): void {
    const targetId = projects[activeProject]?.id;
    if (deferProjectChange(() => { if (projects[activeProject]?.id === targetId) replaceProject(); })) return;
    if (activeProject < 0) return addProject();
    saveActiveProject();
    const index = activeProject;
    const previous = projects[index];
    const previousId = previous.id;
    autoSave.forget(previousId);
    forgetProjectSaveState(previousId);
    window.ipcApi.forgetProjectSavePath?.(previousId);
    projects[index] = { id: crypto.randomUUID(), autoSaveRevision: 0, children: [], data: {} };
    activeProject = -1;
    switchProject(index);
    deleteHistoryContext(previousId);
    disposeProjectResources(previous, projects);
    registerProjectAutoSave(projects[index]);
}

function deleteProject(index: number): void {
    if (index < 0 || index >= projects.length || projects.length === 1) return;
    const deletedId = projects[index].id;
    if (index === activeProject && deferProjectChange(() => deleteProject(projects.findIndex(project => project.id === deletedId)))) return;
    saveActiveProject();
    const deleted = projects[index];
    autoSave.forget(deletedId);
    forgetProjectSaveState(deletedId);
    window.ipcApi.forgetProjectSavePath?.(deletedId);
    if (index !== activeProject) {
        const activeId = projects[activeProject]?.id;
        projects.splice(index, 1);
        activeProject = projects.findIndex(project => project.id === activeId);
        deleteHistoryContext(deletedId);
        disposeProjectResources(deleted, projects);
        renderProjectTabs();
        return;
    }
    beginPbdeLoadGeneration();
    loadedObjectGroup.userData.resetSelection?.();
    loadedObjectGroup.clear();
    for (const [key, value] of Object.entries(loadedObjectGroup.userData)) {
        if (typeof value !== 'function') delete loadedObjectGroup.userData[key];
    }
    const nextIndex = Math.min(index, projects.length - 2);
    projects.splice(index, 1);
    deleteHistoryContext(deletedId);
    disposeProjectResources(deleted, projects);
    activeProject = -1;
    if (projects.length) switchProject(nextIndex);
    else {
        updateProjectDetails();
        renderProjectTabs();
        window.dispatchEvent(new CustomEvent('pde:scene-updated'));
    }
}

function renderProjectTabs(): void {
    syncProjectAutoSaveFolders();
    clearProjectTabDropMarker();
    const previous = document.getElementById('previous-project') as HTMLButtonElement | null;
    const next = document.getElementById('next-project') as HTMLButtonElement | null;
    const tab = document.getElementById('project-tab') as HTMLButtonElement | null;
    const menu = document.getElementById('project-tab-menu');
    if (!previous || !next || !tab || !menu) return;
    const enabled = projects.length > 1;
    previous.disabled = !enabled;
    next.disabled = !enabled;
    const name = (projects[activeProject]?.data.projectDetails as Record<string, string> | undefined)?.name;
    tab.textContent = name || '프로젝트 탭';
    refreshSaveIndicator();
    menu.replaceChildren(...projects.map((project, index) => {
        const row = document.createElement('div');
        row.className = 'project-tab-row';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'project-tab-option';
        button.draggable = true;
        button.classList.toggle('active', index === activeProject);
        button.textContent = (project.data.projectDetails as Record<string, string> | undefined)?.name || `새 프로젝트 ${index + 1}`;
        button.onclick = () => switchProject(index);
        button.ondragstart = event => {
            event.dataTransfer?.setData('text/project-index', String(index));
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        };
        button.ondragend = clearProjectTabDropMarker;
        row.ondragover = event => {
            const from = Number(event.dataTransfer?.getData('text/project-index'));
            if (!Number.isInteger(from)) return;
            event.preventDefault();
            const rect = row.getBoundingClientRect();
            applyProjectTabDropMarker(row, event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
        };
        row.ondrop = event => {
            event.preventDefault();
            const from = Number(event.dataTransfer?.getData('text/project-index'));
            if (!Number.isInteger(from)) return;
            const rect = row.getBoundingClientRect();
            const mode = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
            clearProjectTabDropMarker();
            saveActiveProject();
            const activeId = projects[activeProject].id;
            const [moved] = projects.splice(from, 1);
            let insertAt = index + (mode === 'after' ? 1 : 0);
            if (from < insertAt) insertAt--;
            projects.splice(insertAt, 0, moved);
            activeProject = projects.findIndex(item => item.id === activeId);
            renderProjectTabs();
        };
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'delete-project';
        remove.innerHTML = '&#xE18E;';
        remove.title = `${button.textContent} 삭제`;
        remove.setAttribute('aria-label', remove.title);
        remove.disabled = projects.length === 1;
        remove.onclick = event => {
            event.stopPropagation();
            deleteProject(index);
        };
        row.append(button, remove);
        return row;
    }), (() => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '+ 추가 프로젝트 창';
        button.onclick = () => addProject();
        return button;
    })());
}

document.addEventListener('DOMContentLoaded', () => {
    const tabs = document.getElementById('project-tabs');
    const menu = document.getElementById('project-tab-menu');
    tabs?.addEventListener('dragstart', event => event.stopPropagation());
    document.getElementById('previous-project')?.addEventListener('click', () => switchProject((activeProject - 1 + projects.length) % projects.length));
    document.getElementById('next-project')?.addEventListener('click', () => switchProject((activeProject + 1) % projects.length));
    document.getElementById('project-tab')?.addEventListener('click', event => {
        event.stopPropagation();
        if (menu) menu.hidden = !menu.hidden;
    });
    document.addEventListener('click', event => {
        if (!menu || !tabs) return;
        if (event.composedPath().includes(tabs)) return;
        menu.hidden = true;
    });
    menu?.addEventListener('dragend', clearProjectTabDropMarker);
    addProject();
});

function waitForScenePrecompiled(): Promise<ScenePrecompileTrace> {
    return new Promise(resolve => {
        window.dispatchEvent(new CustomEvent<ScenePrecompileDetail>('pde:precompile-scene', {
            detail: { resolve }
        }));
    });
}

function waitForRenderSettled(frames = 3, traceFrames = false, waitForGpu = false): Promise<RenderSettledTrace> {
    return new Promise(resolve => {
        window.dispatchEvent(new CustomEvent<RenderSettledDetail>('pde:wait-render-settled', {
            detail: { frames, traceFrames, waitForGpu, resolve }
        }));
    });
}

async function logFinalPbdeLoadTime(startMs: number, mode: 'open' | 'merge', fileCount: number): Promise<void> {
    const logFinalLoadTime = isPbdeLogEnabled(pbdeLogNames.finalLoadTime);
    const logRenderSettleWait = isPbdeLogEnabled(pbdeLogNames.renderSettleWait);
    const logRenderSettleTrace = isPbdeLogEnabled(pbdeLogNames.renderSettleTrace);
    const logRenderSettleFrameTrace = isPbdeLogEnabled(pbdeLogNames.renderSettleFrameTrace);
    if (!logFinalLoadTime && !logRenderSettleWait && !logRenderSettleTrace && !logRenderSettleFrameTrace) return;

    const traceFrames = logRenderSettleTrace || logRenderSettleFrameTrace;
    const waitForGpu = true;
    const renderSettleStartMs = performance.now();
    const settleTrace = await waitForRenderSettled(1, traceFrames, waitForGpu);
    const renderSettleElapsedMs = performance.now() - renderSettleStartMs;
    const firstRenderTrace = settleTrace.frameTraces[0];
    const maxRenderCpuMs = settleTrace.frameTraces.reduce((max, trace) => Math.max(max, trace.renderCpuMs), 0);
    const maxQueueObservedMs = settleTrace.frameTraces.reduce((max, trace) => Math.max(max, trace.gpuQueueWaitMs), 0);

    const elapsedSeconds = (performance.now() - startMs) / 1000;
    if (logRenderSettleWait) {
        console.log(`[PBDE] Render settle wait: ${renderSettleElapsedMs.toFixed(2)}ms (${mode}, ${fileCount} file${fileCount === 1 ? '' : 's'}).`);
    }
    if (logRenderSettleTrace) {
        const pipelineDelta = settleTrace.pipelineCacheBefore >= 0 && settleTrace.pipelineCacheAfter >= 0
            ? `${settleTrace.pipelineCacheBefore}->${settleTrace.pipelineCacheAfter} (${settleTrace.pipelineCacheAfter - settleTrace.pipelineCacheBefore >= 0 ? '+' : ''}${settleTrace.pipelineCacheAfter - settleTrace.pipelineCacheBefore})`
            : 'unavailable';
        console.log(
            `[PBDE][RenderSettleTrace] requestedFrames=${settleTrace.requestedFrames}, renderedFrames=${settleTrace.renderedFrames}, frameWait=${settleTrace.frameWaitMs.toFixed(2)}ms, postLastFrameGpuWait=${settleTrace.gpuWaitMs.toFixed(2)}ms, firstRenderCpu=${(firstRenderTrace?.renderCpuMs ?? 0).toFixed(2)}ms, maxRenderCpu=${maxRenderCpuMs.toFixed(2)}ms, maxQueueObserved=${settleTrace.gpuQueueAvailable ? `${maxQueueObservedMs.toFixed(2)}ms` : 'missing'}, pipelines=${pipelineDelta}, queue=${settleTrace.gpuQueueAvailable ? 'available' : 'missing'}, frameIntervals=${settleTrace.frameIntervalsMs.map(ms => ms.toFixed(2)).join('/') || '-'}.`
        );
    }
    if (logRenderSettleFrameTrace) {
        console.log(
            `[PBDE][RenderSettleFrameTrace] ${settleTrace.frameTraces.map(trace => `#${trace.index}: interval=${trace.frameIntervalMs.toFixed(2)}ms, renderCpu=${trace.renderCpuMs.toFixed(2)}ms, queueSinceSubmit=${trace.gpuQueueAvailable ? `${trace.gpuQueueWaitMs.toFixed(2)}ms` : 'missing'}`).join('; ') || '-'}${settleTrace.gpuQueueAvailable ? ' (queueSinceSubmit values can overlap)' : ''}.`
        );
    }
    if (logFinalLoadTime) {
        console.log(`[PBDE] Final load time: ${elapsedSeconds.toFixed(2)}s (${mode}, ${fileCount} file${fileCount === 1 ? '' : 's'}, after GPU work settled).`);
    }
}

async function precompileLoadedScene(mode: 'open' | 'merge', fileCount: number): Promise<void> {
    if (localStorage.getItem('pdeAwaitScenePrecompile') !== '1') {
        if (isPbdeLogEnabled(pbdeLogNames.scenePrecompileSkipped)) {
            console.log(`[PBDE] Scene precompile skipped: set localStorage.pdeAwaitScenePrecompile='1' to await compileAsync (${mode}, ${fileCount} file${fileCount === 1 ? '' : 's'}).`);
        }
        return;
    }

    const precompileStartMs = performance.now();
    const trace = await waitForScenePrecompiled();
    const elapsedMs = performance.now() - precompileStartMs;
    const topObjectTraces = [...trace.objectTraces]
        .sort((a, b) => b.compileMs - a.compileMs)
        .slice(0, 10);
    const objectCompileSumMs = trace.objectTraces.reduce((sum, item) => sum + item.compileMs, 0);
    const topObjectCompileSumMs = topObjectTraces.reduce((sum, item) => sum + item.compileMs, 0);
    if (isPbdeLogEnabled(pbdeLogNames.scenePrecompile)) {
        const pipelineDelta = trace.pipelineCacheBefore >= 0 && trace.pipelineCacheAfter >= 0
            ? `${trace.pipelineCacheBefore}->${trace.pipelineCacheAfter} (${trace.pipelineCacheAfter - trace.pipelineCacheBefore >= 0 ? '+' : ''}${trace.pipelineCacheAfter - trace.pipelineCacheBefore})`
            : 'unavailable';
        console.log(
            `[PBDE] Scene precompile: total=${elapsedMs.toFixed(2)}ms, compile=${trace.compileMs.toFixed(2)}ms, profile=${trace.profileMs.toFixed(2)}ms, fullCompile=${trace.fullCompileMs.toFixed(2)}ms, gpuWait=${trace.gpuQueueWaitMs.toFixed(2)}ms, pipelines=${pipelineDelta}, profiled=${trace.profileEnabled ? 'yes' : 'no'}, objectProfiles=${trace.objectTraces.length}, objectSum=${objectCompileSumMs.toFixed(2)}ms, top10Sum=${topObjectCompileSumMs.toFixed(2)}ms, available=${trace.available ? 'yes' : 'no'} (${mode}, ${fileCount} file${fileCount === 1 ? '' : 's'}).`
        );
    }
    if (trace.profileEnabled && isPbdeLogEnabled(pbdeLogNames.precompileTrace)) {
        console.log(
            `[PBDE][PrecompileTrace] ${topObjectTraces.map(item => `#${item.index}: compile=${item.compileMs.toFixed(2)}ms, instances=${item.instanceCount}, materials=${item.materialCount}, vertices=${item.vertexCount}, attrs=${item.attributeKey}, name=${item.name}`).join('; ') || '-'}.`
        );
    }
}

async function loadpbde(files: File | File[], reuseCurrentProject = false, driveLink?: DriveLink): Promise<void> {
    const fileList = Array.isArray(files) ? files : [files];
    if (fileList.length === 0) return;
    const initialGeneration = currentLoadGen;
    commitFocusedProjectEdit();
    await settleCurrentProjectEdits();
    if (initialGeneration !== currentLoadGen) return;

    const perceivedLoadStartMs = performance.now();

    try {
        const imports = await prepareMcfunctionFiles(fileList);
        if (initialGeneration !== currentLoadGen || !imports.length) return;
        for (const imported of imports) {
            if (!reuseCurrentProject && (activeProject < 0 || loadedObjectGroup.children.length > 0 || projects[activeProject].children.length > 0 || projects[activeProject].data.projectDetails)) addProject();
            clear();
            const generation = beginPbdeLoadGeneration();
            const project = projects[activeProject];
            autoSave.suspend(project.id);
            project.autoSaveRevision++;
            syncProjectAutoSaveFolders();
            try {
                if (imported.expectedObjects !== undefined) await openMcfunctionFile(imported);
                else await loadAndRenderPbde(imported.file, false, generation);
            } finally { autoSave.resume(project.id); }
            if (generation !== currentLoadGen) return;
            markProjectSaved(project.id);
            // A .pde opened from disk or Google Drive saves back to itself; anything else asks for a path.
            window.ipcApi.rememberProjectSavePath?.(project.id, imported.file, (loadedObjectGroup.userData.projectDetails as { name?: string } | undefined)?.name ?? '', driveLink);
            window.dispatchEvent(new CustomEvent('pde:active-project-changed', { detail: projects[activeProject].id }));
            updateProjectDetails();
            saveActiveProject();
            renderProjectTabs();
            registerProjectAutoSave(project);
            window.dispatchEvent(new CustomEvent('pde:scene-updated'));
        }
    } catch (e) {
        console.error("Error loading project files:", e);
        window.alert(e instanceof Error ? e.message : String(e));
        window.dispatchEvent(new CustomEvent('pde:scene-updated'));
    }
    await precompileLoadedScene('open', fileList.length);
    await logFinalPbdeLoadTime(perceivedLoadStartMs, 'open', fileList.length);
}

async function mergepbde(files: File | File[]): Promise<void> {
    const fileList = Array.isArray(files) ? files : [files];
    if (fileList.length === 0) return;
    const initialGeneration = currentLoadGen;
    commitFocusedProjectEdit();
    await settleCurrentProjectEdits();
    if (initialGeneration !== currentLoadGen) return;

    if (fileList.some(file => /\.mcfunction$/i.test(file.name))) {
        try { await importMcfunctionFiles(fileList); }
        catch (error) { window.alert(error instanceof Error ? error.message : String(error)); }
        return;
    }

    const perceivedLoadStartMs = performance.now();
    const beforeUi = captureHistoryUiState();
    const existingGroupIds = new Set((loadedObjectGroup.userData.groups as Map<string, unknown> | undefined)?.keys());
    let merged = false;

    const batchGen = beginPbdeLoadGeneration(true);
    const allNewMeshes: LoadedSelection = new Map();

    try {
        for (const file of fileList) {
            // Merge always appends (isMerge = true)
            const newMeshes = await loadAndRenderPbde(file, true, batchGen);
            for (const [mesh, instanceIds] of newMeshes) {
                let ids = allNewMeshes.get(mesh);
                if (!ids) allNewMeshes.set(mesh, ids = new Set<number>());
                instanceIds.forEach(id => ids!.add(id));
            }
        }

        // Requirement: Select all newly added objects after all files are loaded.
        performSelection(allNewMeshes);
        merged = true;

    } catch (e) {
        console.error("Error merging project files:", e);
        window.alert(e instanceof Error ? e.message : String(e));
        const newGroupIds = new Set([...(loadedObjectGroup.userData.groups as Map<string, unknown> | undefined)?.keys() ?? []].filter(id => !existingGroupIds.has(id)));
        deleteSelectedItems(loadedObjectGroup, {
            groups: newGroupIds,
            objects: new Map([...allNewMeshes].filter(([mesh]) => isObjectBatch(mesh))) as Map<ObjectBatch, Set<number>>
        }, { resetSelectionAndDeselect: () => {} })?.dispose();
    }
    window.dispatchEvent(new CustomEvent('pde:scene-updated'));
    if (merged) {
        const newGroupIds = new Set([...(loadedObjectGroup.userData.groups as Map<string, unknown> | undefined)?.keys() ?? []].filter(id => !existingGroupIds.has(id)));
        recordCreationChange(loadedObjectGroup, {
            groups: newGroupIds,
            objects: new Map([...allNewMeshes].filter(([mesh]) => isObjectBatch(mesh))) as Map<ObjectBatch, Set<number>>
        }, beforeUi);
    }
    await precompileLoadedScene('merge', fileList.length);
    await logFinalPbdeLoadTime(perceivedLoadStartMs, 'merge', fileList.length);
}


// 파일 드래그 앤 드롭 처리 로직

function createDropModal(files?: File[]) {
    const existingModal = document.getElementById('drop-modal-overlay') as ModalOverlayElement | null;
    if (existingModal) {
        if (existingModal.escHandler) document.removeEventListener('keydown', existingModal.escHandler);
        existingModal.remove();
    }
    const modalOverlay = document.createElement('div') as ModalOverlayElement;
    modalOverlay.id = 'drop-modal-overlay';
    Object.assign(modalOverlay.style, {
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        background: 'rgba(0, 0, 0, 0.6)',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 10000
    });

    const modalContent = document.createElement('div');
    Object.assign(modalContent.style, {
        background: '#2a2a2e',
        padding: '30px',
        borderRadius: '12px',
        border: '1px solid #3a3a3e',
        textAlign: 'center',
        boxShadow: '0 5px 15px rgba(0,0,0,0.3)',
    });
    
    openWithAnimation(modalContent);

    modalContent.innerHTML = `
        <h3 style="margin: 0 0 4px; color: #f0f0f0;">프로젝트 파일 감지됨</h3>
        <p style="color: #aaa; margin: 0 0 6px; font-size: 16px;">어떻게 열건가요?</p>
        <label style="display: flex; align-items: center; justify-content: center; gap: 5px; margin-bottom: 15px; color: #ccc; cursor: pointer; font-size: 14px;">
            <input id="reuse-current-project" type="checkbox">
            현재 프로젝트에서 열기
        </label>
        <div style="display: flex; gap: 15px;">
            <button id="new-project-btn" class="project-ui-button">프로젝트 열기</button>
            <button id="merge-project-btn" class="project-ui-button">프로젝트 합치기</button>
        </div>
    `;

    modalOverlay.appendChild(modalContent);
    document.body.appendChild(modalOverlay);

    closeOnBackdropClick(modalOverlay, closeDropModal);
    const handleEscKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
            closeDropModal();
        }
    };
    modalOverlay.escHandler = handleEscKey;
    document.addEventListener('keydown', handleEscKey);

    const reuseCurrentProject = document.getElementById('reuse-current-project') as HTMLInputElement | null;
    if (reuseCurrentProject) {
        reuseCurrentProject.checked = localStorage.getItem('pdeReuseCurrentProject') === '1';
        reuseCurrentProject.addEventListener('change', () => {
            localStorage.setItem('pdeReuseCurrentProject', reuseCurrentProject.checked ? '1' : '0');
        });
    }

    const newProjectBtn = document.getElementById('new-project-btn') as HTMLButtonElement | null;
    if (newProjectBtn) {
        newProjectBtn.addEventListener('click', () => {
            if (files && files.length > 0) {
                const reuse = reuseCurrentProject?.checked;
                const open = () => { void trackProjectEdit(loadpbde(files, reuse)); };
                const id = getActiveProjectId();
                if (reuse && id && isProjectDirty(id)) openUnsavedChangesDialog('현재 프로젝트를 대체하시겠습니까?', open);
                else open();
            }
            closeDropModal();
        });
    }

    const mergeProjectBtn = document.getElementById('merge-project-btn') as HTMLButtonElement | null;
    if (mergeProjectBtn) {
        mergeProjectBtn.addEventListener('click', () => {
            if (files && files.length > 0) {
                void trackProjectEdit(mergepbde(files));
            }
            closeDropModal();
        });
    }
}

function closeDropModal() {
    const modal = document.getElementById('drop-modal-overlay') as ModalOverlayElement | null;
    if (modal) {
        if (modal.escHandler) {
            document.removeEventListener('keydown', modal.escHandler);
        }

        const modalContent = modal.querySelector('div');
        if (modalContent) {
            closeWithAnimation(modalContent).then(() => {
                modal.remove();
            });
        } else {
            modal.remove();
        }
    }
}

window.addEventListener('dragover', (e) => {
    e.preventDefault();
});

window.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!e.dataTransfer) return;
    
    const validFiles: File[] = [];
    
    if (e.dataTransfer.items) {
        for (const item of e.dataTransfer.items) {
            if (item.kind === 'file') {
                const file = item.getAsFile();
                if (file) {
                    const extension = file.name.split('.').pop()?.toLowerCase();
                    if (['bdengine', 'pde', 'mcfunction', 'schem', 'schematic'].includes(extension!)) {
                        validFiles.push(file);
                    }
                }
            }
        }
    } else {
        for (const file of e.dataTransfer.files) {  
            const extension = file.name.split('.').pop()?.toLowerCase();
            if (['bdengine', 'pde', 'mcfunction', 'schem', 'schematic'].includes(extension!)) {
                validFiles.push(file);
            }
        }
    }

    if (validFiles.length) createDropModal(validFiles);
});

