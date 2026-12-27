import { currentSelection } from '../../controls/selection/select';
import { isPbdeLogEnabled } from '../../load-project/pbde/pbde-log';
import { loadedObjectGroup } from '../../load-project/pbde/upload-pbde';
import { getLinkedMirrorUuid, getMirrorPairs, isMirrorModelingEnabled } from '../../controls/transform/mirroring';
import { recordStateChange, refreshHistory } from '../../controls/undo-redo/scene-history';
import { record } from '../../controls/undo-redo/undo-redo';
import { handleSceneItemClick, syncScenePanelSelection } from './scene-panel-selection';
import { handleSceneItemPointerDown } from './scene-panel-dnd';
import { ELLIPSIS, scenePanelState } from './scene-panel-state';
import type {
    LoadedObjectUserData,
    ScenePanelRow,
    ScenePanelSelectionState
} from './scene-panel-types';
import {
    cleanLabel,
    getObjectLabel,
    hasRenderableObject,
    isObjectUuidGrouped,
    resolveChildObjectUuid
} from './scene-panel-model';
import { isAnimationCameraHidden, isSceneItemEnabled, setSceneItemEnabled } from '../../controls/scene-visibility';
import { objectDisplayType } from '../../scene-store/object-access';
import { animationCameraObject } from '../../animation/animation-camera';

const selectedRowsEl = document.getElementById('scene-selected-list');
// shortcut: lists the first 100 selected rows and counts the rest; page the list if huge selections need picking.
const maxSelectedRows = 100;
let selectedRows: ScenePanelRow[] = [];
/** The tree rows selectedRows was collected from; null collects it again. */
let selectedRowsSource: ScenePanelRow[] | null = null;
let pinnedRowsKey = '';

/** Tree rows in the viewport and the pinned selected rows. */
function sceneRowEls(): HTMLElement[] {
    return [...scenePanelState.renderedRowEls.values(), ...(selectedRowsEl?.children ?? []) as Iterable<HTMLElement>];
}

function updateVisibilityToggle(icon: HTMLElement, type: 'group' | 'object', id: string): void {
    const enabled = isSceneItemEnabled(loadedObjectGroup, type, id);
    icon.innerHTML = enabled ? '&#xE0BA;' : '&#xE0BB;';
    icon.style.color = enabled ? '' : '#666';
    icon.title = enabled ? '숨기기' : '보이기';
}

function bindVisibilityToggle(icon: HTMLElement, type: 'group' | 'object', id: string): void {
    updateVisibilityToggle(icon, type, id);
    icon.addEventListener('pointerdown', event => event.stopPropagation());
    icon.addEventListener('click', event => {
        event.stopPropagation();
        const next = !isSceneItemEnabled(loadedObjectGroup, type, id);
        const apply = (value: boolean) => setSceneItemEnabled(loadedObjectGroup, type, id, value);
        apply(next);
        record({ undo: () => apply(!next), redo: () => apply(next) });
    });
}

window.addEventListener('pde:scene-visibility-changed', event => {
    const { type, id } = (event as CustomEvent<{ type: 'group' | 'object'; id: string }>).detail;
    for (const row of sceneRowEls()) {
        if ((type === 'group' ? row.dataset.groupId : row.dataset.uuid) !== id) continue;
        const icon = row.querySelector<HTMLElement>('.scene-icon-right');
        if (icon) updateVisibilityToggle(icon, type, id);
    }
});

function getRowKey(row: ScenePanelRow): string {
    return `${row.type}:${row.id}:${row.type === 'group' && scenePanelState.expandedGroupIds.has(row.id)}`;
}

function setRowPosition(el: HTMLElement, row: ScenePanelRow): void {
    el.dataset.visibleIndex = String(row.visibleIndex);
    el.dataset.parentGroupId = row.parentGroupId ?? '';
    el.style.top = `${row.visibleIndex * scenePanelState.rowHeight}px`;
    el.style.height = `${scenePanelState.rowHeight}px`;
    el.style.paddingLeft = `${12 + row.depth * 16}px`;
}

function updateObjectIcon(icon: HTMLElement, uuid: string): void {
    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const rawName = getObjectLabel(ud, uuid) ?? ud.objectNames?.get(uuid) ?? uuid.slice(0, 8);
    const isItemDisplay = ud.objectIsItemDisplay?.has(uuid) ?? false;
    const isTextDisplay = objectDisplayType(loadedObjectGroup, uuid) === 'text_display';
    const texture = ud.objectTextures?.get(uuid);
    const isPaintedHead = rawName.startsWith('player_head') && (
        texture?.startsWith('data:image/png;base64') || texture === 'pde:deferred-player-head-texture'
    );
    icon.className = `scene-icon ${isTextDisplay ? 'icon-text' : isItemDisplay ? 'icon-item' : 'icon-box'}`;
    // The camera keeps its icon whatever display it is replaced with.
    const text = uuid === animationCameraObject(loadedObjectGroup) ? '\uE064'
        : isTextDisplay ? '\uE198' : isPaintedHead ? '\uE1D3' : isItemDisplay ? '\uE5C6' : '\uE061';
    if (icon.textContent !== text) icon.textContent = text;
}

function makeObjectRow(row: ScenePanelRow): HTMLElement {
    const uuid = row.id;
    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const rawName = getObjectLabel(ud, uuid) ?? ud.objectNames?.get(uuid) ?? uuid.slice(0, 8);
    const isItemDisplay = ud.objectIsItemDisplay?.has(uuid) ?? false;
    const isTextDisplay = objectDisplayType(loadedObjectGroup, uuid) === 'text_display';

    let extraInfo = '';
    if (isItemDisplay) {
        const dType = ud.objectDisplayTypes?.get(uuid);
        if (dType) extraInfo = `display=${dType}`;
    } else {
        const props = ud.objectBlockProps?.get(uuid);
        if (props) {
            const propStrings = Object.entries(props).map(([k, v]) => `${k}=${v}`);
            if (propStrings.length > 0) extraInfo = propStrings.join(' ');
        }
    }

    const el = document.createElement('div');
    el.className = 'scene-object-item scene-virtual-row';
    el.dataset.uuid = uuid;
    el.dataset.displayType = isTextDisplay ? 'text_display' : isItemDisplay ? 'item_display' : 'block_display';
    setRowPosition(el, row);

    const leftIcon = document.createElement('span');
    updateObjectIcon(leftIcon, uuid);

    const nameEl = document.createElement('span');
    nameEl.className = 'scene-name';
    const cleanName = cleanLabel(rawName);
    nameEl.dataset.fullText = cleanName;

    const nameTextEl = document.createElement('span');
    nameTextEl.className = 'scene-name-text';
    nameTextEl.textContent = cleanName;

    const nameDotsEl = document.createElement('span');
    nameDotsEl.className = 'scene-name-dots';
    nameDotsEl.textContent = ELLIPSIS;

    nameEl.appendChild(nameTextEl);
    nameEl.appendChild(nameDotsEl);
    el.appendChild(leftIcon);
    el.appendChild(nameEl);

    if (extraInfo) {
        const extraEl = document.createElement('span');
        extraEl.className = 'scene-extra';
        extraEl.dataset.fullText = extraInfo;
        extraEl.textContent = extraInfo;
        el.classList.add('scene-extra-active');
        scenePanelState.extraTokenCache.set(extraEl, extraInfo.split(/\s+/).filter(Boolean));
        el.appendChild(extraEl);
    }

    const rightIcon = document.createElement('span');
    rightIcon.className = 'scene-icon-right';
    bindVisibilityToggle(rightIcon, 'object', uuid);
    el.appendChild(rightIcon);

    el.addEventListener('click', (e) => handleSceneItemClick(e, el));
    el.addEventListener('pointerdown', (e) => handleSceneItemPointerDown(e, { type: 'object', id: uuid }, el));

    return el;
}

function makeGroupRow(row: ScenePanelRow): HTMLElement {
    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const group = ud.groups?.get(row.id);
    const isExpanded = scenePanelState.expandedGroupIds.has(row.id);

    const header = document.createElement('div');
    header.className = `scene-tree-group scene-virtual-row${isExpanded ? ' expanded' : ''}`;
    header.dataset.groupId = row.id;
    header.dataset.displayType = 'group';
    setRowPosition(header, row);

    const toggleEl = document.createElement('span');
    toggleEl.className = 'scene-toggle';
    toggleEl.innerHTML = isExpanded ? '&#xE06D;' : '&#xE06F;';
    toggleEl.draggable = false;

    const nameEl = document.createElement('span');
    nameEl.className = 'scene-name';
    const cleanGroupName = group?.name || '';
    nameEl.dataset.fullText = cleanGroupName;

    const nameTextEl = document.createElement('span');
    nameTextEl.className = 'scene-name-text';
    nameTextEl.textContent = cleanGroupName;

    const nameDotsEl = document.createElement('span');
    nameDotsEl.className = 'scene-name-dots';
    nameDotsEl.textContent = ELLIPSIS;

    nameEl.appendChild(nameTextEl);
    nameEl.appendChild(nameDotsEl);

    const rightIconEl = document.createElement('span');
    rightIconEl.className = 'scene-icon-right';
    bindVisibilityToggle(rightIconEl, 'group', row.id);

    header.appendChild(toggleEl);
    header.appendChild(nameEl);
    header.appendChild(rightIconEl);

    toggleEl.addEventListener('click', (e) => {
        e.stopPropagation();
        setSceneGroupsExpanded([row.id], !scenePanelState.expandedGroupIds.has(row.id));
    });

    header.addEventListener('click', (e) => handleSceneItemClick(e, header));
    header.addEventListener('pointerdown', (e) => handleSceneItemPointerDown(e, { type: 'group', id: row.id }, header));

    return header;
}

function makeRowElement(row: ScenePanelRow): HTMLElement {
    return row.type === 'group' ? makeGroupRow(row) : makeObjectRow(row);
}

/** The selection in tree order, then the part inside collapsed groups, which has no tree row (index -1). */
function collectSelectedRows(): ScenePanelRow[] {
    const { groups, objects } = currentSelection;
    if (!groups.size && !objects.size) return [];
    const rows = scenePanelState.visibleRows.filter(row => (row.type === 'group' ? groups : objects).has(row.id));
    if (rows.length === groups.size + objects.size) return rows;
    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const listed = new Set(rows.map(row => row.id));
    const add = (type: ScenePanelRow['type'], id: string) => rows.push({ type, id, depth: 0, parentGroupId: null, visibleIndex: -1 });
    for (const id of groups) if (!listed.has(id) && ud.groups?.has(id)) add('group', id);
    for (const id of objects) {
        if (!listed.has(id) && hasRenderableObject(id, ud) && !isAnimationCameraHidden(loadedObjectGroup, id)) add('object', id);
    }
    return rows;
}

export function refreshSelectedSceneRows(): void {
    selectedRowsSource = null;
    scheduleScenePanelRender();
}

/** Pins the selected groups and objects the tree does not show, so a deep or scrolled-away selection can be picked from the top. */
function renderPinnedSceneRows(list: HTMLElement): void {
    if (!selectedRowsEl) return;
    if (selectedRowsSource !== scenePanelState.visibleRows) {
        selectedRowsSource = scenePanelState.visibleRows;
        selectedRows = collectSelectedRows();
        pinnedRowsKey = '';
    }
    // A row counts as shown while its middle is inside the tree viewport.
    const first = Math.ceil(list.scrollTop / scenePanelState.rowHeight - 0.5);
    const last = Math.floor((list.scrollTop + list.clientHeight) / scenePanelState.rowHeight - 0.5);
    const rows: ScenePanelRow[] = [];
    let count = 0;
    for (const row of selectedRows) {
        if (row.visibleIndex >= first && row.visibleIndex <= last) continue;
        if (count++ < maxSelectedRows) rows.push(row);
    }
    const key = `${count}:${rows.map(getRowKey).join()}`;
    if (key === pinnedRowsKey) return;
    pinnedRowsKey = key;
    const elements = rows.map(row => {
        const el = makeRowElement(row);
        el.classList.replace('scene-virtual-row', 'selected');
        el.style.top = '';
        el.style.paddingLeft = '';
        return el;
    });
    if (count > maxSelectedRows) {
        elements.push(Object.assign(document.createElement('div'), { className: 'scene-selected-more', textContent: `외 ${count - maxSelectedRows}개` }));
    }
    const previousHeight = selectedRowsEl.offsetHeight;
    selectedRowsEl.replaceChildren(...elements);
    selectedRowsEl.hidden = !elements.length;
    // The tree rows stay where they are on screen while the pins above them come and go.
    list.scrollTop += selectedRowsEl.offsetHeight - previousHeight;
    scheduleSceneExtraFit();
}

export function setSceneGroupsExpanded(groupIds: Iterable<string>, expanded: boolean): boolean {
    const groups = (loadedObjectGroup.userData as LoadedObjectUserData).groups;
    let handled = false;
    let changed = false;
    for (const id of groupIds) {
        if (!groups?.has(id)) continue;
        handled = true;
        if (scenePanelState.expandedGroupIds.has(id) === expanded) continue;
        if (expanded) scenePanelState.expandedGroupIds.add(id);
        else scenePanelState.expandedGroupIds.delete(id);
        changed = true;
    }
    if (changed) {
        rebuildSceneRows();
        syncScenePanelSpacerHeight();
        renderVisibleSceneRows();
        syncScenePanelSelection(currentSelection as unknown as ScenePanelSelectionState, false);
        scheduleSceneExtraFit();
    }
    return handled;
}

export function beginScenePanelRename(): void {
    const row = scenePanelState.lastClickedItem;
    if (!row || !scenePanelState.scenePanelList) return;
    const selector = row.type === 'group'
        ? `.scene-tree-group[data-group-id="${row.id}"]`
        : `.scene-object-item[data-uuid="${row.id}"]`;
    const rowEl = scenePanelState.scenePanelList.querySelector<HTMLElement>(selector);
    const nameEl = rowEl?.querySelector<HTMLElement>('.scene-name');
    if (!rowEl || !nameEl || nameEl.querySelector('input')) return;

    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const current = row.type === 'group'
        ? ud.groups?.get(row.id)?.name ?? ''
        : getObjectLabel(ud, row.id) ?? cleanLabel(ud.objectNames?.get(row.id) ?? row.id.slice(0, 8));
    const input = document.createElement('input');
    const partnerId = isMirrorModelingEnabled()
        ? row.type === 'group'
            ? getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs').get(row.id)
            : getLinkedMirrorUuid(loadedObjectGroup, row.id)
        : undefined;
    const readName = (id: string) => row.type === 'group'
        ? ud.groups?.get(id)?.name ?? ''
        : getObjectLabel(ud, id) ?? cleanLabel(ud.objectNames?.get(id) ?? id.slice(0, 8));
    const before = new Map([row.id, partnerId].filter((id): id is string => !!id).map(id => [id, readName(id)]));
    input.type = 'text';
    input.className = 'scene-name-input';
    input.value = current;
    const applyName = (value: string): void => {
        if (row.type === 'group') {
            const group = ud.groups?.get(row.id);
            if (group) group.name = value;
            const partnerId = isMirrorModelingEnabled() ? getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs').get(row.id) : undefined;
            const partner = partnerId ? ud.groups?.get(partnerId) : undefined;
            if (partner) {
                partner.name = value;
                window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `group:${partnerId}`, value } }));
            }
        } else {
            (ud.objectLabels ??= new Map()).set(row.id, value);
            const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, row.id) : undefined;
            if (partnerUuid) {
                ud.objectLabels.set(partnerUuid, value);
                window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `object:${partnerUuid}`, value } }));
            }
        }
        window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `${row.type}:${row.id}`, value } }));
    };
    let finished = false;
    const finish = (save: boolean): void => {
        if (finished) return;
        finished = true;
        if (!save) applyName(current);
        else if (input.value !== current) {
            const after = new Map([...before.keys()].map(id => [id, readName(id)]));
            recordStateChange({
                before,
                after,
                apply: values => values.forEach((value, id) => {
                    if (row.type === 'group') {
                        const group = ud.groups?.get(id);
                        if (group) group.name = value;
                    } else (ud.objectLabels ??= new Map()).set(id, value);
                    window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `${row.type}:${id}`, value } }));
                }),
                refresh: () => refreshHistory(loadedObjectGroup)
            });
        }
        window.dispatchEvent(new CustomEvent('pde:scene-updated'));
    };
    input.addEventListener('input', () => applyName(input.value));
    input.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Enter') finish(true);
        else if (event.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true), { once: true });
    rowEl.draggable = false;
    nameEl.replaceChildren(input);
    input.focus();
    input.select();
}

function appendGroupRows(rows: ScenePanelRow[], groupId: string, depth: number, parentGroupId: string | null): void {
    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const group = ud.groups?.get(groupId);
    if (!group) return;

    rows.push({ type: 'group', id: groupId, depth, parentGroupId, visibleIndex: rows.length });
    if (!scenePanelState.expandedGroupIds.has(groupId)) return;

    const stack = [{ group, depth, index: 0 }];
    const path = new Set([groupId]);
    while (stack.length) {
        const frame = stack[stack.length - 1];
        if (frame.index >= (frame.group.children?.length ?? 0)) {
            path.delete(frame.group.id);
            stack.pop();
            continue;
        }
        const child = frame.group.children[frame.index++];
        const childDepth = frame.depth + 1;
        if (child.type === 'group') {
            const childGroup = ud.groups?.get(child.id);
            if (!childGroup || path.has(child.id)) continue;
            rows.push({ type: 'group', id: child.id, depth: childDepth, parentGroupId: frame.group.id, visibleIndex: rows.length });
            if (scenePanelState.expandedGroupIds.has(child.id)) {
                path.add(child.id);
                stack.push({ group: childGroup, depth: childDepth, index: 0 });
            }
            continue;
        }

        const objectUuid = resolveChildObjectUuid(child, ud);
        if (objectUuid && hasRenderableObject(objectUuid, ud) && !isAnimationCameraHidden(loadedObjectGroup, objectUuid)) {
            rows.push({ type: 'object', id: objectUuid, depth: childDepth, parentGroupId: frame.group.id, visibleIndex: rows.length });
        }
    }
}

function rebuildSceneRows(): void {
    const ud = loadedObjectGroup.userData as LoadedObjectUserData;
    const rows: ScenePanelRow[] = [];
    const renderedRootGroups = new Set<string>();
    const renderedRootObjects = new Set<string>();

    const appendRootGroup = (groupId: string): void => {
        if (!groupId || renderedRootGroups.has(groupId)) return;
        const group = ud.groups?.get(groupId);
        if (!group || group.parent !== null) return;
        renderedRootGroups.add(groupId);
        appendGroupRows(rows, groupId, 0, null);
    };

    const appendRootObject = (uuid: string): void => {
        if (!uuid || renderedRootObjects.has(uuid)) return;
        if (!hasRenderableObject(uuid, ud) || isAnimationCameraHidden(loadedObjectGroup, uuid)) return;
        if (isObjectUuidGrouped(uuid, ud)) return;
        renderedRootObjects.add(uuid);
        rows.push({ type: 'object', id: uuid, depth: 0, parentGroupId: null, visibleIndex: rows.length });
    };

    if (ud.sceneOrder && ud.sceneOrder.length > 0) {
        for (const entry of ud.sceneOrder) {
            if (entry.type === 'group') appendRootGroup(entry.id);
            else appendRootObject(entry.id);
        }
    }

    if (ud.groups) {
        for (const group of ud.groups.values()) {
            if (group.parent === null) appendRootGroup(group.id);
        }
    }

    // Group membership and rendered roots already account for every live object on normal loads.
    const accountedObjects = (ud.objectToGroup?.size ?? 0) + renderedRootObjects.size;
    if (ud.objectNames && accountedObjects !== ud.objectUuidToInstance?.size) {
        for (const [uuid] of ud.objectNames) appendRootObject(uuid);
    }

    scenePanelState.visibleRows = rows;
}

function syncScenePanelSpacerHeight(): void {
    if (!scenePanelState.scenePanelSpacerEl) return;
    scenePanelState.scenePanelSpacerEl.style.height = `${scenePanelState.visibleRows.length * scenePanelState.rowHeight}px`;
    // Deep nesting widens rows past the panel so the list scrolls horizontally instead of clipping.
    const maxDepth = scenePanelState.visibleRows.reduce((max, row) => Math.max(max, row.depth), 0);
    if (scenePanelState.scenePanelContentEl) scenePanelState.scenePanelContentEl.style.minWidth = `${12 + maxDepth * 16 + 180}px`;
}

function fitSceneExtraBlocks(): void {
    if (!scenePanelState.scenePanelContentEl?.offsetParent) return;

    for (const row of sceneRowEls()) {
        const nameEl = row.querySelector('.scene-name') as HTMLElement | null;
        const nameTextEl = row.querySelector('.scene-name-text') as HTMLElement | null;
        const nameDotsEl = row.querySelector('.scene-name-dots') as HTMLElement | null;
        const extraEl = row.querySelector('.scene-extra') as HTMLElement | null;
        if (!nameEl || !nameTextEl || !nameDotsEl) continue;

        const fullName = nameEl.dataset.fullText || '';
        const setNameByCount = (count: number, showDots = true) => {
            const safeCount = Math.max(0, Math.min(count, fullName.length));
            if (safeCount >= fullName.length) {
                nameTextEl.textContent = fullName;
                nameDotsEl.style.display = 'none';
                return;
            }

            nameTextEl.textContent = fullName.slice(0, safeCount);
            nameDotsEl.style.display = showDots ? 'inline' : 'none';
        };

        const isOverflow = () => row.scrollWidth > row.clientWidth + 1;

        setNameByCount(fullName.length);

        if (!extraEl) {
            if (!isOverflow()) continue;

            let lowNameOnly = 0;
            let highNameOnly = fullName.length;
            let bestNameOnly = -1;

            while (lowNameOnly <= highNameOnly) {
                const mid = (lowNameOnly + highNameOnly) >> 1;
                setNameByCount(mid, true);
                if (isOverflow()) highNameOnly = mid - 1;
                else {
                    bestNameOnly = mid;
                    lowNameOnly = mid + 1;
                }
            }

            if (bestNameOnly >= 0) setNameByCount(bestNameOnly, true);
            continue;
        }

        const fullText = (extraEl.dataset.fullText || '').trim();
        if (!fullText) {
            extraEl.textContent = '';
            row.classList.remove('scene-extra-active');
            row.classList.remove('scene-extra-ellipsis');
            continue;
        }

        let tokens = scenePanelState.extraTokenCache.get(extraEl);
        if (!tokens) {
            tokens = fullText.split(/\s+/).filter(Boolean);
            scenePanelState.extraTokenCache.set(extraEl, tokens);
        }

        const setExtraByCount = (count: number) => {
            if (!tokens) return;
            if (count <= 0) {
                extraEl.textContent = '';
                return;
            }
            if (count >= tokens.length) {
                extraEl.textContent = fullText;
                return;
            }
            extraEl.textContent = `${tokens.slice(0, count).join(' ')}${ELLIPSIS}`;
        };

        row.classList.add('scene-extra-active');
        row.classList.remove('scene-extra-ellipsis');
        extraEl.textContent = fullText;

        if (!isOverflow()) continue;

        let lowExtra = 1;
        let highExtra = tokens.length - 1;
        let bestExtraFit = 0;

        while (lowExtra <= highExtra) {
            const mid = (lowExtra + highExtra) >> 1;
            setExtraByCount(mid);
            if (isOverflow()) highExtra = mid - 1;
            else {
                bestExtraFit = mid;
                lowExtra = mid + 1;
            }
        }

        if (bestExtraFit > 0) {
            row.classList.add('scene-extra-active');
            row.classList.remove('scene-extra-ellipsis');
            setExtraByCount(bestExtraFit);
        } else {
            extraEl.textContent = ELLIPSIS;
            row.classList.remove('scene-extra-active');
            row.classList.add('scene-extra-ellipsis');
        }

        if (!isOverflow()) {
            setNameByCount(fullName.length, false);
            continue;
        }

        let lowNameAfterExtra = 0;
        let highNameAfterExtra = fullName.length;
        let bestNameAfterExtra = -1;

        while (lowNameAfterExtra <= highNameAfterExtra) {
            const mid = (lowNameAfterExtra + highNameAfterExtra) >> 1;
            setNameByCount(mid, false);
            if (isOverflow()) highNameAfterExtra = mid - 1;
            else {
                bestNameAfterExtra = mid;
                lowNameAfterExtra = mid + 1;
            }
        }

        if (bestNameAfterExtra >= 0) setNameByCount(bestNameAfterExtra, false);
    }
}

export function scheduleSceneExtraFit(): void {
    if (scenePanelState.sceneExtraFitRaf) return;
    scenePanelState.sceneExtraFitRaf = requestAnimationFrame(() => {
        scenePanelState.sceneExtraFitRaf = 0;
        fitSceneExtraBlocks();
    });
}

export function renderVisibleSceneRows(): void {
    const list = scenePanelState.scenePanelList;
    const content = scenePanelState.scenePanelContentEl;
    const spacer = scenePanelState.scenePanelSpacerEl;
    if (!list || !content || !spacer || !list.offsetParent) return;

    const renderStartMs = performance.now();
    const rowHeight = scenePanelState.rowHeight;
    const rows = scenePanelState.visibleRows;
    const scrollTop = list.scrollTop;
    const viewportHeight = list.clientHeight;
    const firstIndex = Math.max(0, Math.floor(scrollTop / rowHeight) - scenePanelState.rowOverscan);
    const lastIndex = Math.min(rows.length - 1, Math.ceil((scrollTop + viewportHeight) / rowHeight) + scenePanelState.rowOverscan);
    const wanted = new Set<number>();

    for (let i = firstIndex; i <= lastIndex; i++) wanted.add(i);

    for (const [index, el] of scenePanelState.renderedRowEls) {
        const row = rows[index];
        if (wanted.has(index) && row && el.dataset.rowKey === getRowKey(row)) continue;
        el.remove();
        scenePanelState.renderedRowEls.delete(index);
    }

    const fragment = document.createDocumentFragment();
    for (let i = firstIndex; i <= lastIndex; i++) {
        const row = rows[i];
        if (!row || scenePanelState.renderedRowEls.has(i)) continue;
        const el = makeRowElement(row);
        el.dataset.rowKey = getRowKey(row);
        scenePanelState.renderedRowEls.set(i, el);
        fragment.appendChild(el);
    }

    content.appendChild(fragment);
    // Scrolling must not revisit every selected object's ancestors.
    syncScenePanelSelection(currentSelection as unknown as ScenePanelSelectionState, false);
    renderPinnedSceneRows(list);

    const elapsed = performance.now() - renderStartMs;
    if (elapsed > 8 && isPbdeLogEnabled('Scene panel viewport render')) {
        console.log(`[PBDE] Scene panel viewport render=${elapsed.toFixed(2)}ms, rows=${scenePanelState.renderedRowEls.size}/${rows.length}.`);
    }
}

export function scheduleScenePanelRender(refresh = false): void {
    if (refresh) {
        // Texture changes only affect icons; preserve rows and their fitted labels.
        for (const el of sceneRowEls()) {
            const icon = el.querySelector<HTMLElement>('.scene-icon');
            if (icon && el.dataset.uuid) updateObjectIcon(icon, el.dataset.uuid);
        }
    }
    if (scenePanelState.scenePanelRenderRaf) return;
    scenePanelState.scenePanelRenderRaf = requestAnimationFrame(() => {
        scenePanelState.scenePanelRenderRaf = 0;
        renderVisibleSceneRows();
    });
}

export function refreshScenePanel(): void {
    const list = scenePanelState.scenePanelList;
    const content = scenePanelState.scenePanelContentEl;
    const spacer = scenePanelState.scenePanelSpacerEl;
    if (!list || !content || !spacer || !list.offsetParent) return;

    const totalStartMs = performance.now();
    const previousScrollTop = list.scrollTop;

    scenePanelState.renderedRowEls.clear();
    content.textContent = '';

    const modelStartMs = performance.now();
    rebuildSceneRows();
    const modelElapsedMs = performance.now() - modelStartMs;

    syncScenePanelSpacerHeight();
    list.scrollTop = Math.min(previousScrollTop, Math.max(0, spacer.offsetHeight - list.clientHeight));

    const domStartMs = performance.now();
    renderVisibleSceneRows();
    syncScenePanelSelection(currentSelection as unknown as ScenePanelSelectionState);
    scheduleSceneExtraFit();
    const domElapsedMs = performance.now() - domStartMs;
    const totalElapsedMs = performance.now() - totalStartMs;

    if (isPbdeLogEnabled('Scene panel timings')) {
        console.log(
            `[PBDE] Scene panel timings: rows=${scenePanelState.visibleRows.length}, model=${modelElapsedMs.toFixed(2)}ms, viewport=${domElapsedMs.toFixed(2)}ms, total=${totalElapsedMs.toFixed(2)}ms.`
        );
    }
}
