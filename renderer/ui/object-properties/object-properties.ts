import { Euler, Matrix4, Quaternion, Vector3 } from 'three/webgpu';
import type { SelectedItem, SelectionState } from '../../controls/selection/select';
import { loadedObjectGroup } from '../../load-project/pbde/upload-pbde';
import { getPlayerHeadTexture, replaceDisplayObject, updateDisplayObjectMatrix, updateObjectBrightness, updatePlayerHeadTexture, updateTextDisplay } from '../../load-project/display/mesh-builder';
import type { DisplayReplacementResult } from '../../load-project/display/mesh-builder';
import { DEFAULT_PLAYER_HEAD_TEXTURE } from '../../load-project/display/player-head-atlas';
import type { TextDisplayContentType, TextDisplayOptions } from '../../load-project/display/text-display';
import { defaultTextDisplayOptions } from '../../load-project/display/text-display';
import { queueProjectEdit, startProjectEdit, trackProjectEdit, trackProjectInputEdit } from '../../save/pending-edits';
import { getBlockPropertyOptions } from '../../load-project/pbde/pbde-assets';
import type { GroupData } from '../scene-panel/scene-panel-types';
import { cleanLabel, getObjectLabel } from '../scene-panel/scene-panel-model';
import * as GroupUtils from '../../controls/grouping/group';
import * as Overlay from '../../controls/selection/overlay';
import { applyDeltaToSelection } from '../../controls/selection/drag';
import { blockbenchScaleMode } from '../../controls/gizmo/blockbench-scale';
import {
    applyLinkedMirrorDelta,
    getLinkedMirrorSelection,
    getLinkedMirrorUuid,
    getMirrorPairs,
    isMirrorModelingEnabled,
    syncLinkedMirrorGroupPivot,
    syncLinkedMirrorPivot
} from '../../controls/transform/mirroring';
import {
    captureHistoryUiState,
    captureSelectionTransformState,
    recordReplacementChange,
    recordStateChange,
    recordTransformChange,
    refreshHistory,
    setHistoryMultiSelectionFrame,
    type TransformHistoryState
} from '../../controls/undo-redo/scene-history';
import { getHeadGridValue, setHeadGridOverride } from '../head-editor/head-painter';
import { hexToRgb, openColorPicker, rgbToHex } from '../common/color-picker';
import { isValidSpriteReference, openSpriteAtlasPicker, openSpritePicker, resolveSpriteReference } from '../common/sprite-atlas-picker';
import { evaluateMathExpression } from '../../math-expression';
import { normalizeTransformInput, turnMatrix } from './transform-input-value';
import { pseudoInvert } from '../../controls/transform/pseudo-invert';
import { isRigJointLocked, rigJointLockEvents } from '../../rig/rig-joint-preview';
import { initDragAlignInput, initDragValueInput } from '../common/drag-value-input';
import { renderModelTransform } from '../../animation/animation-state';
import { getInstancePivot, hasInstanceHatData, objectRef, objectSlots, objectUuidAt, objectWorldMatrix, setInstanceMatrix, setInstancePivot, type ObjectBatch } from '../../scene-store/object-access';

const title = document.getElementById('details-title')!;
const tabs = document.getElementById('project-tabs')!;
const projectProperties = document.getElementById('project-properties')!;
const multiSelectionPivot = document.getElementById('multi-selection-pivot')!;
const objectProperties = document.getElementById('object-properties')!;
const propertyDetails = document.getElementById('project-details')!;
const fineAdjustValues = document.getElementById('fine-adjust-values')!;
fineAdjustValues.querySelectorAll<HTMLElement>('.settings-drag-value').forEach(initDragValueInput);
initDragAlignInput(fineAdjustValues.querySelector<HTMLInputElement>('.fine-adjust-align input')!);
const propertySectionEstimate = 250;
const propertySectionSpacer = document.createElement('div');
const propertySectionContent = document.createElement('div');
const matrix = new Matrix4();
const position = new Vector3();
const rotation = new Euler();
const quaternion = new Quaternion();
const scale = new Vector3();
const itemDisplayValues = ['none', 'thirdperson_lefthand', 'thirdperson_righthand', 'firstperson_lefthand', 'firstperson_righthand', 'head', 'gui', 'ground', 'fixed', 'on_shelf'];
const textAlignValues = ['left', 'center', 'right'];
const textDisplayContentTypes: TextDisplayContentType[] = ['text', 'sprite', 'player', 'translate', 'keybind', 'score', 'selector', 'nbt'];
type TextDisplayExtraKey = 'fallback' | 'scoreboard' | 'separator';
const textDisplayContentFields: Partial<Record<TextDisplayContentType, { primaryLabel: string; extra?: [TextDisplayExtraKey, string] }>> = {
    translate: { primaryLabel: '값', extra: ['fallback', '대체 문자'] },
    keybind: { primaryLabel: '값' },
    score: { primaryLabel: '플레이어', extra: ['scoreboard', '스코어보드'] },
    selector: { primaryLabel: '값', extra: ['separator', '중간 글자'] }
};
const metadataOrderKey = 'pde-object-metadata-order';
const matrixInputModeKey = 'pde-matrix-input-mode';
const propertySectionOrderKey = 'pde-object-property-section-order';
const textDisplayColorModeKey = 'pde-text-display-color-mode';
let metadataOrder: string[] = JSON.parse(localStorage.getItem(metadataOrderKey) ?? '["texture","brightness","display"]');
let compactMatrixInput = localStorage.getItem(matrixInputModeKey) === 'text';
let propertySectionOrder: string[] = JSON.parse(localStorage.getItem(propertySectionOrderKey) ?? '["transform","matrix","nbt","metadata"]');
let draggedMetadataKey: string | null = null;
let metadataDropRow: HTMLElement | null = null;
let draggedPropertySection: HTMLElement | null = null;
let propertySectionDropTarget: HTMLElement | null = null;
type PropertySelection = { key: string; groupId: string; group: GroupData } | { key: string; uuid: string; mesh: ObjectBatch; instanceId: number };
let selectionOrder: PropertySelection[] = [];
let multiSelectionKey = '';
const multiSelectionMatrix = new Matrix4();
setHistoryMultiSelectionFrame(() => multiSelectionMatrix, frame => { multiSelectionMatrix.copy(frame); });
const dragPreviewDelta = new Matrix4();
const renderedSections = new Map<number, HTMLElement>();
const propertySectionHeights = new Map<string, number>();
let propertySectionOffsets = [0];
let renderedSelectionKeys: string[] = [];
let propertySectionRenderFrame = 0;
let propertyDetailsScrolling = false;
let propertySectionOffsetsDirty = false;
const sectionInputs = new WeakMap<Element, {
    transform: HTMLInputElement[];
    matrix: HTMLInputElement[];
    matrixText: HTMLInputElement | null;
}>();
const groupMatrices = new WeakMap<Element, Matrix4>();
let multiSelectionInputs: {
    transform: HTMLInputElement[];
    pivot: HTMLInputElement[];
    matrix: HTMLInputElement[];
    matrixText: HTMLInputElement | null;
    pivotLocal: Vector3;
} | null = null;
let currentPivotWorld: Vector3 | undefined;
let currentPivotMode = 'origin';
const propertySectionResizeObserver = new ResizeObserver(handlePropertySectionResize);

propertySectionSpacer.className = 'object-properties-spacer';
propertySectionContent.className = 'object-properties-content';
objectProperties.replaceChildren(propertySectionSpacer, propertySectionContent);
propertySectionResizeObserver.observe(propertyDetails);
propertySectionResizeObserver.observe(multiSelectionPivot);
propertySectionResizeObserver.observe(fineAdjustValues);
const getPropertyScroller = (): HTMLElement => propertyDetails.closest('.panel-group')
    ? propertyDetails : propertyDetails.closest<HTMLElement>('.panel-dock:not(.single-panel)') ?? propertyDetails;
const handlePropertyScroll = (event: Event): void => {
    if (event.currentTarget !== getPropertyScroller()) return;
    propertyDetailsScrolling = true;
    schedulePropertySectionRender();
};
const handlePropertyScrollEnd = (event: Event): void => {
    if (event.currentTarget !== getPropertyScroller()) return;
    propertyDetailsScrolling = false;
    if (!propertySectionOffsetsDirty) return;
    propertySectionOffsetsDirty = false;
    syncPropertySectionOffsets(getPropertyViewportAnchorIndex());
    schedulePropertySectionRender();
};
[propertyDetails, ...document.querySelectorAll<HTMLElement>('.panel-dock')].forEach(scroller => {
    scroller.addEventListener('scroll', handlePropertyScroll, { passive: true });
    scroller.addEventListener('scrollend', handlePropertyScrollEnd, { passive: true });
});

function format(value: number): string {
    return Number(value.toFixed(6)).toString();
}

function propertyAnimation(control: HTMLElement) {
    if (control.dataset.renameKey) return undefined;
    const id = control.closest<HTMLElement>('[data-animation-id]')?.dataset.animationId;
    if (!id) return undefined;
    const partner = isMirrorModelingEnabled()
        ? getMirrorPairs(loadedObjectGroup, loadedObjectGroup.userData.groups?.has(id) ? 'groupMirrorPairs' : 'objectMirrorPairs').get(id)
        : undefined;
    return { root: loadedObjectGroup, targets: partner ? [id, partner] : [id] };
}

function trackHistoryInput(
    input: HTMLInputElement | HTMLTextAreaElement,
    settle?: () => Promise<void>,
    capture?: () => TransformHistoryState
): void {
    let before: TransformHistoryState | null = null;
    let editing = false;
    const read = () => input instanceof HTMLInputElement && input.type === 'checkbox' ? String(input.checked) : input.value;
    let initialValue = read();
    const captureBeforeChange = () => {
        if (before || editing) return;
        initialValue = read();
        editing = true;
        before = capture?.() ?? null;
    };
    input.addEventListener('focus', () => {
        if (input instanceof HTMLInputElement && (input.type === 'range' || input.type === 'checkbox')) captureBeforeChange();
        else if (!before && !editing) initialValue = read();
    });
    input.addEventListener('beforeinput', captureBeforeChange);
    input.addEventListener('pointerdown', () => {
        if (input instanceof HTMLInputElement && (input.type === 'range' || input.type === 'checkbox')) captureBeforeChange();
    });
    input.addEventListener('keydown', event => {
        if (!(input instanceof HTMLInputElement)) return;
        if ((input.type === 'number' || input.type === 'range') && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) captureBeforeChange();
        if (input.type === 'checkbox' && (event.key === ' ' || event.key === 'Enter')) captureBeforeChange();
    });
    input.addEventListener('blur', () => {
        if (!editing && read() === initialValue) return;
        const changeBefore = before;
        const changeInitialValue = initialValue;
        const animation = propertyAnimation(input);
        before = null;
        editing = false;
        void trackProjectInputEdit((settle?.() ?? Promise.resolve()).then(() => {
            const after = read();
            if (after === changeInitialValue) return;
            if (changeBefore) {
                recordTransformChange(loadedObjectGroup, changeBefore);
                return;
            }
            recordStateChange({
                before: changeInitialValue,
                after,
                animation,
                apply: async value => {
                    if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = value === 'true';
                    else input.value = value;
                    input.oninput?.call(input, new InputEvent('input'));
                    await settle?.();
                },
                refresh: () => refreshHistory(loadedObjectGroup)
            });
        }));
    });
}

function updateInputValue(input: HTMLInputElement, value: number, activeElement: Element | null): void {
    if (input === activeElement) return;
    const next = format(value);
    if (input.value !== next) input.value = next;
}

function numberInput(value: number, onChange: (value: number) => void, capture?: () => TransformHistoryState, kind: 'transform' | 'rotation' | 'matrix' = 'transform'): HTMLInputElement {
    const expressions = kind !== 'matrix';
    const normalize = (next: number) => expressions ? normalizeTransformInput(next, kind === 'rotation') : next;
    const input = document.createElement('input');
    input.type = expressions ? 'text' : 'number';
    input.step = 'any';
    let current = normalize(value);
    input.value = format(current);
    input.oninput = () => {
        const next = expressions ? Number(input.value) : input.valueAsNumber;
        if (!Number.isFinite(next) || (expressions && evaluateMathExpression(input.value) === null)) return;
        current = normalize(next);
        onChange(current);
    };
    if (expressions) {
        input.maxLength = 1024;
        input.title = '수식 입력 가능: +, -, *, /, 괄호, pi, sin/cos/tan(라디안) (Enter로 적용)';
        input.addEventListener('focus', () => { current = normalize(Number(input.value)); });
        input.onchange = input.onblur = () => {
            const result = evaluateMathExpression(input.value);
            const next = result === null ? null : normalize(result);
            if (next !== null && next !== current) {
                current = next;
                onChange(next);
            }
            input.value = format(current);
        };
        input.onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                input.blur();
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault();
                const next = evaluateMathExpression(input.value);
                if (next === null) return;
                input.dispatchEvent(new InputEvent('beforeinput'));
                input.value = format(normalize(next + (event.key === 'ArrowUp' ? 1 : -1)));
                input.oninput?.call(input, new InputEvent('input'));
            }
        };
    }
    trackHistoryInput(input, undefined, capture);
    return input;
}

function scaleNumberInput(value: number, onChange: (value: number) => void, capture?: () => TransformHistoryState): HTMLInputElement {
    const input = numberInput(value, next => {
        onChange(next === 0 ? 0.0001 : next);
    }, capture);
    return input;
}

function matrixInput(value: Matrix4, onChange: (value: Matrix4) => Matrix4, capture?: () => TransformHistoryState): HTMLElement[] {
    let current = value.clone();
    const heading = document.createElement('h3');
    heading.className = 'object-matrix-heading';
    heading.append('행렬');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'object-matrix-toggle';
    toggle.textContent = compactMatrixInput ? '▶' : '▼';
    toggle.title = compactMatrixInput ? '4×4 입력으로 전환' : '한 줄 입력으로 전환';
    toggle.setAttribute('aria-label', toggle.title);
    heading.append(toggle);

    const grid = document.createElement('div');
    const gridInputs: HTMLInputElement[] = [];
    for (let rowIndex = 0; rowIndex < 4; rowIndex++) {
        const row = document.createElement('div');
        row.className = 'object-property-row matrix';
        for (let column = 0; column < 4; column++) {
            const elementIndex = column * 4 + rowIndex;
            const input = numberInput(current.elements[elementIndex], () => {
                const nextMatrix = new Matrix4();
                gridInputs.forEach((gridInput, index) => {
                    nextMatrix.elements[(index % 4) * 4 + Math.floor(index / 4)] = gridInput.valueAsNumber;
                });
                current = onChange(nextMatrix);
            }, capture, 'matrix');
            input.disabled = rowIndex === 3;
            gridInputs.push(input);
            row.append(input);
        }
        grid.append(row);
    }
    grid.hidden = compactMatrixInput;

    const textRow = document.createElement('div');
    textRow.className = 'object-matrix-text';
    textRow.hidden = !compactMatrixInput;
    const text = document.createElement('input');
    trackHistoryInput(text, undefined, capture);
    text.setAttribute('aria-label', '행렬 한 줄 입력');
    const fixedText = document.createElement('span');
    fixedText.style.whiteSpace = 'pre';
    fixedText.textContent = ' 0, 0, 0, 1';
    textRow.append(text, fixedText);
    const syncText = () => {
        text.value = Array.from({ length: 12 }, (_, index) =>
            format(current.elements[(index % 4) * 4 + Math.floor(index / 4)]))
            .join(', ');
    };
    const syncGrid = () => gridInputs.forEach((input, index) => {
        input.value = format(current.elements[(index % 4) * 4 + Math.floor(index / 4)]);
    });
    const parseText = (): number[] | null => {
        const values = text.value.trim().split(/[,\s]+/).map(entry => Number(entry.replace(/f$/i, '')));
        const validLength = values.length === 12 || values.length === 16;
        return validLength
            && values.every(Number.isFinite)
            ? [...values.slice(0, 12), 0, 0, 0, 1]
            : null;
    };
    text.onchange = () => {
        const values = parseText();
        if (!values) {
            syncText();
            return;
        }
        const next = new Matrix4();
        values.forEach((entry, index) => { next.elements[(index % 4) * 4 + Math.floor(index / 4)] = entry; });
        current = onChange(next);
        syncGrid();
        syncText();
    };
    text.onkeydown = event => { if (event.key === 'Enter') text.blur(); };
    toggle.onclick = () => {
        textRow.hidden = !textRow.hidden;
        grid.hidden = !grid.hidden;
        compactMatrixInput = !textRow.hidden;
        localStorage.setItem(matrixInputModeKey, compactMatrixInput ? 'text' : 'grid');
        toggle.textContent = textRow.hidden ? '▼' : '▶';
        toggle.title = textRow.hidden ? '한 줄 입력으로 전환' : '4×4 입력으로 전환';
        toggle.setAttribute('aria-label', toggle.title);
        if (!textRow.hidden) {
            current = new Matrix4();
            gridInputs.forEach((input, index) => {
                current.elements[(index % 4) * 4 + Math.floor(index / 4)] = input.valueAsNumber;
            });
            syncText();
        } else {
            const values = parseText();
            if (values) {
                current = new Matrix4();
                values.forEach((entry, index) => { current.elements[(index % 4) * 4 + Math.floor(index / 4)] = entry; });
                syncGrid();
            }
        }
    };
    if (!textRow.hidden) syncText();
    return [heading, grid, textRow];
}

function propertySelect(value: string, values: string[], onChange: (value: string) => void | DisplayReplacementResult | Promise<void | DisplayReplacementResult>): HTMLSelectElement {
    const select = document.createElement('select');
    const optionValues = values.includes(value) ? values : [value, ...values];
    [...new Set(optionValues)].forEach(optionValue => select.add(new Option(optionValue, optionValue)));
    select.value = value;
    select.onchange = () => trackProjectEdit((async () => {
        const beforeUi = captureHistoryUiState();
        const before = value;
        const after = select.value;
        if (before === after) return;
        const animation = propertyAnimation(select);
        select.disabled = true;
        try {
            const result = await onChange(after);
            if (result && result.history) recordReplacementChange(
                loadedObjectGroup, result.history, beforeUi
            );
            else recordStateChange({
                before,
                after,
                animation,
                apply: async state => { await onChange(state); },
                refresh: () => refreshHistory(loadedObjectGroup)
            });
            value = after;
        } catch (error) {
            console.error(error);
            select.value = value;
            window.alert(error instanceof Error ? error.message : '오브젝트 변경에 실패했습니다.');
        } finally {
            select.disabled = false;
        }
    })());
    return select;
}

function propertyValueControl<T extends HTMLInputElement | HTMLTextAreaElement>(
    control: T,
    onChange: (value: string) => void | Promise<void>,
    live: boolean | number = false,
    silent = false
): T {
    const read = () => control instanceof HTMLInputElement && control.type === 'checkbox' ? String(control.checked) : control.value;
    const write = (value: string) => {
        if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = value === 'true';
        else control.value = value;
    };
    let committed = read();
    if (live) {
        let queuedValue: string | null = null;
        let updating = false;
        let debounceTimer = 0;
        let flushPromise: Promise<void> | null = null;
        const flushLive = () => {
            startProjectEdit(flushLive);
            window.clearTimeout(debounceTimer);
            if (updating) return flushPromise!;
            updating = true;
            flushPromise = trackProjectEdit((async () => {
                while (queuedValue !== null) {
                    const next = queuedValue;
                    queuedValue = null;
                    if (next === committed) continue;
                    try {
                        await onChange(next);
                        committed = next;
                    } catch (error) {
                        console.error(error);
                        write(committed);
                        queuedValue = null;
                    }
                }
                updating = false;
            })());
            return flushPromise;
        };
        const updateLive = () => {
            queuedValue = read();
            queueProjectEdit(flushLive);
            window.clearTimeout(debounceTimer);
            if (typeof live === 'number') debounceTimer = window.setTimeout(flushLive, live);
            else void flushLive();
        };
        control.oninput = control.onchange = updateLive;
        trackHistoryInput(control, () => {
            window.clearTimeout(debounceTimer);
            return flushLive();
        });
        return control;
    }
    control.onchange = () => trackProjectEdit((async () => {
        const before = committed;
        const next = read();
        if (before === next) return;
        const animation = propertyAnimation(control);
        control.disabled = true;
        try {
            await onChange(next);
            committed = next;
            if (before !== next) recordStateChange({
                before,
                after: next,
                animation,
                apply: onChange,
                refresh: () => refreshHistory(loadedObjectGroup)
            });
        } catch (error) {
            console.error(error);
            write(committed);
            if (!silent) window.alert(error instanceof Error ? error.message : '오브젝트 변경에 실패했습니다.');
        } finally {
            control.disabled = false;
        }
    })());
    return control;
}

function metadataProperty(key: string, labelText: string, control: HTMLElement): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'object-metadata-row';
    row.dataset.metadataKey = key;
    const label = document.createElement('label');
    label.textContent = labelText;
    label.draggable = true;
    row.append(label, control);
    label.ondragstart = event => {
        draggedMetadataKey = key;
        event.dataTransfer?.setData('text/plain', key);
    };
    const clearDropPreview = () => {
        metadataDropRow?.classList.remove('object-metadata-drop-before', 'object-metadata-drop-after');
        metadataDropRow = null;
    };
    label.ondragend = () => {
        draggedMetadataKey = null;
        clearDropPreview();
        schedulePropertySectionRender();
    };
    row.addEventListener('dragover', event => {
        if (!draggedMetadataKey || draggedMetadataKey === key) return;
        event.preventDefault();
        clearDropPreview();
        metadataDropRow = row;
        row.classList.add(event.clientY < row.getBoundingClientRect().top + row.offsetHeight / 2
            ? 'object-metadata-drop-before'
            : 'object-metadata-drop-after');
    }, true);
    row.addEventListener('dragleave', event => {
        if (!row.contains(event.relatedTarget as Node | null)) clearDropPreview();
    });
    row.addEventListener('drop', event => {
        event.preventDefault();
        const source = draggedMetadataKey ?? event.dataTransfer?.getData('text/plain');
        if (!source || source === key) return;
        const visibleKeys = [...row.parentElement!.querySelectorAll<HTMLElement>(':scope > .object-metadata-row')]
            .map(item => item.dataset.metadataKey!);
        const keys = [...new Set([...metadataOrder, ...visibleKeys])];
        const after = row.classList.contains('object-metadata-drop-after');
        clearDropPreview();
        const [moved] = keys.splice(keys.indexOf(source), 1);
        keys.splice(keys.indexOf(key) + (after ? 1 : 0), 0, moved);
        metadataOrder = keys;
        localStorage.setItem(metadataOrderKey, JSON.stringify(keys));
        document.querySelectorAll<HTMLElement>('[data-property-section="metadata"]').forEach(sortMetadataRows);
    }, true);
    return row;
}

function metadataRank(key: string, order = metadataOrder): number {
    const index = order.indexOf(key);
    if (index >= 0) return index * 10;
    if (key === 'hat' || key === 'fallback' || key === 'scoreboard' || key === 'separator'
        || key === 'nbtValue' || key === 'nbtPreview' || key === 'nbtEntity' || key === 'nbtBlock' || key === 'nbtStorage' || key === 'interpret') {
        const textIndex = order.indexOf('text');
        return textIndex < 0 ? Infinity : textIndex * 10 + 1;
    }
    const textureIndex = order.indexOf('texture');
    if (textureIndex < 0) return Infinity;
    if (key === 'headGridHorizontal') return textureIndex * 10 + 1;
    if (key === 'headGridVertical') return textureIndex * 10 + 2;
    return Infinity;
}

function sortMetadataRows(section: HTMLElement): void {
    [...section.querySelectorAll<HTMLElement>(':scope > .object-metadata-row')]
        .sort((a, b) => metadataRank(a.dataset.metadataKey ?? '') - metadataRank(b.dataset.metadataKey ?? ''))
        .forEach(row => section.append(row));
}

if (import.meta.env.DEV) {
    const order = ['text', 'nbtEntity', 'nbtPreview'];
    console.assert(metadataRank('nbtEntity', order) < metadataRank('nbtPreview', order), 'NBT metadata rows must follow their independent saved order.');
}

function propertySection(key: string, label: string | HTMLElement, ...children: (Node | string)[]): HTMLDivElement {
    const wrapper = document.createElement('div');
    wrapper.className = 'object-property-section';
    wrapper.dataset.propertySection = key;
    const heading = typeof label === 'string' ? document.createElement('h3') : label;
    if (typeof label === 'string') heading.textContent = label;
    heading.draggable = true;
    wrapper.append(heading, ...children);
    const clearDropPreview = () => {
        propertySectionDropTarget?.classList.remove('object-property-section-drop-before', 'object-property-section-drop-after');
        propertySectionDropTarget = null;
    };
    heading.ondragstart = event => {
        draggedPropertySection = wrapper;
        event.dataTransfer?.setData('text/plain', key);
    };
    heading.ondragend = () => {
        draggedPropertySection = null;
        clearDropPreview();
        schedulePropertySectionRender();
    };
    wrapper.ondragover = event => {
        if (!draggedPropertySection || draggedPropertySection === wrapper) return;
        event.preventDefault();
        clearDropPreview();
        propertySectionDropTarget = wrapper;
        wrapper.classList.add(event.clientY < wrapper.getBoundingClientRect().top + wrapper.offsetHeight / 2
            ? 'object-property-section-drop-before'
            : 'object-property-section-drop-after');
    };
    wrapper.ondragleave = event => {
        if (!wrapper.contains(event.relatedTarget as Node | null)) clearDropPreview();
    };
    wrapper.ondrop = event => {
        event.preventDefault();
        if (!draggedPropertySection || draggedPropertySection === wrapper) return;
        const source = draggedPropertySection.dataset.propertySection!;
        const after = wrapper.classList.contains('object-property-section-drop-after');
        clearDropPreview();
        const keys = propertySectionOrder.filter(item => item !== source);
        keys.splice(keys.indexOf(key) + (after ? 1 : 0), 0, source);
        propertySectionOrder = keys;
        localStorage.setItem(propertySectionOrderKey, JSON.stringify(keys));
        document.querySelectorAll<HTMLElement>('.object-property').forEach(sortPropertySections);
    };
    return wrapper;
}

function sortPropertySections(section: HTMLElement): void {
    [...section.querySelectorAll<HTMLElement>(':scope > .object-property-section')]
        .sort((a, b) => propertySectionOrder.indexOf(a.dataset.propertySection!) - propertySectionOrder.indexOf(b.dataset.propertySection!))
        .forEach(item => section.append(item));
}

function brightnessProperty(brightness: { sky?: number; block?: number }, onChange: (brightness: { sky: number; block: number }) => Promise<void>): HTMLDivElement {
    const valuesList = Array.from({ length: 16 }, (_, value) => String(value));
    const values = document.createElement('span');
    values.style.cssText = 'display:grid;grid-template-columns:auto minmax(0,1fr) auto minmax(0,1fr);gap:4px;align-items:center';
    const sky = propertySelect(String(brightness.sky ?? 15), valuesList, value => onChange({ sky: Number(value), block: brightness.block ?? 0 }));
    const block = propertySelect(String(brightness.block ?? 0), valuesList, value => onChange({ sky: brightness.sky ?? 15, block: Number(value) }));
    values.append('하늘', sky, '블럭', block);
    return metadataProperty('brightness', '밝기', values);
}

function textureUrl(value: string): string {
    if (!value) return DEFAULT_PLAYER_HEAD_TEXTURE;
    try {
        return JSON.parse(atob(value)).textures.SKIN.url;
    } catch {
        return value;
    }
}

function replaceNameProperties(name: string, props: Record<string, string>): string {
    return `${name.replace(/\[[^\]]*\]$/, '')}[${Object.entries(props).map(([key, value]) => `${key}=${value}`).join(',')}]`;
}

function replaceNameDisplay(name: string, display: string): string {
    const baseName = name.replace(/\[[^\]]*\]$/, '');
    return display === 'none' ? baseName : `${baseName}[display=${display}]`;
}

function nameHeading(index: number, value: string, key: string, onChange: (value: string) => void): HTMLElement {
    const heading = document.createElement('h3');
    heading.className = 'object-name-heading';
    heading.append(`${index + 1}. `);
    const input = document.createElement('input');
    input.type = 'text';
    input.value = value;
    input.dataset.renameKey = key;
    input.oninput = () => {
        const next = input.value;
        onChange(next);
        window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key, value: next } }));
    };
    trackHistoryInput(input);
    heading.append(input);
    return heading;
}

function scaleInput(
    value: number,
    onChange: (value: number, direction: '+' | '-') => void,
    capture?: () => TransformHistoryState
): HTMLElement {
    let direction: '+' | '-' = '+';
    const wrapper = document.createElement('span');
    wrapper.className = 'object-scale-input';
    const input = scaleNumberInput(value, next => onChange(next, direction), capture);
    const arrow = document.createElement('button');
    arrow.type = 'button';
    arrow.className = 'object-scale-direction';
    arrow.hidden = !blockbenchScaleMode;
    arrow.textContent = '▶';
    arrow.title = '+축 방향 조작';
    arrow.onclick = () => {
        direction = direction === '+' ? '-' : '+';
        arrow.textContent = direction === '-' ? '◀' : '▶';
        arrow.title = `${direction}축 방향 조작`;
    };
    wrapper.append(input, arrow);
    return wrapper;
}

function capturePropertyTransformState(items: SelectedItem[], groupIds: Set<string>): TransformHistoryState {
    const objects = new Map<ObjectBatch, Set<number>>();
    items.forEach(({ mesh, instanceId }) => {
        const ids = objects.get(mesh) ?? new Set<number>();
        ids.add(instanceId);
        objects.set(mesh, ids);
    });
    const linked = getLinkedMirrorSelection(loadedObjectGroup, items, groupIds);
    linked.objects.forEach((ids, mesh) => {
        const affectedIds = objects.get(mesh) ?? new Set<number>();
        ids.forEach(id => affectedIds.add(id));
        objects.set(mesh, affectedIds);
    });
    return captureSelectionTransformState(
        loadedObjectGroup,
        objects,
        new Set([...groupIds, ...linked.groups])
    );
}

function renderMultiSelectionProperties(selection?: SelectionState, pivotWorld?: Vector3, pivotLocal?: Vector3): void {
    multiSelectionPivot.hidden = !pivotLocal;
    if (!selection || !pivotLocal) {
        multiSelectionKey = '';
        multiSelectionInputs = null;
        return;
    }
    const applyDelta = (deltaMatrix: Matrix4): void => {
        const meshToInstanceIds = new Map<ObjectBatch, number[]>();
        const add = (mesh: ObjectBatch, instanceId: number): void => {
            const ids = meshToInstanceIds.get(mesh) ?? [];
            if (!ids.includes(instanceId)) ids.push(instanceId);
            meshToInstanceIds.set(mesh, ids);
        };
        objectSlots(loadedObjectGroup, selection.objects).forEach((ids, mesh) => ids.forEach(instanceId => add(mesh, instanceId)));
        selection.groups.forEach(groupId => GroupUtils.getAllGroupChildren(loadedObjectGroup, groupId)
            .forEach(child => add(child.mesh, child.instanceId)));
        applyDeltaToSelection({ deltaMatrix, meshToInstanceIds, selectedGroupIds: selection.groups, loadedObjectGroup });
        applyLinkedMirrorDelta(
            loadedObjectGroup,
            deltaMatrix,
            Array.from(objectSlots(loadedObjectGroup, selection.objects), ([mesh, ids]) => [...ids].map(instanceId => ({ type: 'object' as const, mesh, instanceId }))).flat(),
            selection.groups
        );
        window.dispatchEvent(new CustomEvent('pde:scene-updated'));
    };

    const key = [
        ...selection.groups,
        ...selection.objects
    ].sort().join('|');
    const pivot = pivotWorld?.clone() ?? pivotLocal.clone();
    const directItems = Array.from(objectSlots(loadedObjectGroup, selection.objects), ([mesh, ids]) =>
        [...ids].map(instanceId => ({ type: 'object' as const, mesh, instanceId }))
    ).flat();
    const captureTransformHistory = () => capturePropertyTransformState(directItems, new Set(selection.groups));
    if (multiSelectionKey === key && multiSelectionPivot.contains(document.activeElement)) return;
    if (multiSelectionKey === key) {
        multiSelectionInputs!.pivotLocal.copy(pivotLocal);
        updateMultiSelectionValues(pivot, pivotLocal);
        return;
    }
    multiSelectionKey = key;
    multiSelectionMatrix.identity().setPosition(pivot);
    const selectionMatrix = multiSelectionMatrix;
    const applyMatrix = (next: Matrix4): Matrix4 => {
        const delta = next.clone().multiply(pseudoInvert(selectionMatrix.clone()));
        selectionMatrix.copy(next);
        applyDelta(delta);
        return selectionMatrix.clone();
    };
    const transformSection = propertySection('transform', '변환');
    selectionMatrix.decompose(position, quaternion, scale);
    const values = [position.clone(), new Euler().setFromQuaternion(quaternion), scale.clone()];
    ['위치', '회전', '크기'].forEach((label, rowIndex) => {
        const row = document.createElement('div');
        row.className = 'object-property-row';
        const rowLabel = document.createElement('label');
        rowLabel.textContent = label;
        row.append(rowLabel);
        (['x', 'y', 'z'] as const).forEach(axis => {
            const value = rowIndex === 1 ? values[rowIndex][axis] * 180 / Math.PI : values[rowIndex][axis];
            row.append((rowIndex === 2 ? scaleNumberInput : numberInput)(value, next => {
                selectionMatrix.decompose(position, quaternion, scale);
                const previousScale = scale[axis];
                rotation.setFromQuaternion(quaternion);
                if (rowIndex === 0) position[axis] = next;
                else if (rowIndex === 1) rotation[axis] = next * Math.PI / 180;
                else scale[axis] = next;
                applyMatrix(rowIndex === 2 && previousScale !== 0
                    ? selectionMatrix.clone().scale(new Vector3(1, 1, 1).setComponent('xyz'.indexOf(axis), next / previousScale))
                    : rowIndex === 0 ? selectionMatrix.clone().setPosition(position)
                    : rowIndex === 1 ? turnMatrix(selectionMatrix, new Euler().setFromQuaternion(quaternion), rotation)
                    : new Matrix4().compose(position, quaternion.setFromEuler(rotation), scale));
            }, captureTransformHistory, rowIndex === 1 ? 'rotation' : 'transform'));
        });
        transformSection.append(row);
    });

    const row = document.createElement('div');
    row.className = 'object-property-row';
    const label = document.createElement('label');
    label.textContent = '피벗';
    row.append(label);
    (['x', 'y', 'z'] as const).forEach(axis => {
        const input = numberInput(pivotLocal[axis], next => {
            pivotLocal[axis] = next;
            const primaryMatrix = new Matrix4();
            if (selection.primary?.type === 'group') {
                const group = (loadedObjectGroup.userData.groups as Map<string, GroupData> | undefined)?.get(selection.primary.id);
                if (!group) return;
                primaryMatrix.copy(group.matrix ?? new Matrix4().compose(
                    new Vector3(group.position.x, group.position.y, group.position.z),
                    new Quaternion(group.quaternion.x, group.quaternion.y, group.quaternion.z, group.quaternion.w),
                    new Vector3(group.scale.x, group.scale.y, group.scale.z)
                ));
            } else if (selection.primary?.type !== 'object' || !objectWorldMatrix(loadedObjectGroup, selection.primary.uuid, primaryMatrix)) {
                return;
            }
            window.dispatchEvent(new CustomEvent('pde:multi-selection-pivot-change', {
                detail: pivotLocal.clone().applyMatrix4(primaryMatrix)
            }));
        }, captureTransformHistory);
        row.append(input);
    });
    const pivotSection = propertySection('pivot', '다중 선택', row);
    const matrixParts = matrixInput(selectionMatrix, applyMatrix, captureTransformHistory);
    multiSelectionPivot.replaceChildren(pivotSection, transformSection, propertySection('matrix', matrixParts[0], ...matrixParts.slice(1)));
    sortPropertySections(multiSelectionPivot);
    multiSelectionInputs = {
        transform: [...transformSection.querySelectorAll<HTMLInputElement>('input')],
        pivot: [...pivotSection.querySelectorAll<HTMLInputElement>('input')],
        matrix: [...multiSelectionPivot.querySelectorAll<HTMLInputElement>('[data-property-section="matrix"] input[type="number"]')],
        matrixText: multiSelectionPivot.querySelector<HTMLInputElement>('.object-matrix-text input'),
        pivotLocal
    };
}

function updateMultiSelectionValues(pivotWorld?: Vector3, pivotLocal?: Vector3): void {
    if (!multiSelectionInputs) return;
    if (pivotWorld) multiSelectionMatrix.setPosition(pivotWorld);
    multiSelectionMatrix.decompose(position, quaternion, scale);
    rotation.setFromQuaternion(quaternion);
    const transformValues = [
        position.x, position.y, position.z,
        rotation.x * 180 / Math.PI, rotation.y * 180 / Math.PI, rotation.z * 180 / Math.PI,
        scale.x, scale.y, scale.z
    ];
    const activeElement = document.activeElement;
    multiSelectionInputs.transform.forEach((input, index) => updateInputValue(input, transformValues[index], activeElement));
    if (pivotLocal) {
        multiSelectionInputs.pivot.forEach((input, index) => updateInputValue(input, pivotLocal.getComponent(index), activeElement));
    }
    if (multiSelectionInputs.matrixText?.parentElement!.hidden) {
        multiSelectionInputs.matrix.forEach((input, index) => updateInputValue(
            input,
            multiSelectionMatrix.elements[(index % 4) * 4 + Math.floor(index / 4)],
            activeElement
        ));
    } else if (multiSelectionInputs.matrixText && multiSelectionInputs.matrixText !== activeElement) {
        const next = Array.from({ length: 12 }, (_, index) => format(
            multiSelectionMatrix.elements[(index % 4) * 4 + Math.floor(index / 4)]
        )).join(', ');
        if (multiSelectionInputs.matrixText.value !== next) multiSelectionInputs.matrixText.value = next;
    }
}

function keepPivotFixed(current: Matrix4, next: Matrix4, localPivot: Vector3, preserveTranslation = false): Matrix4 {
    const offset = localPivot.clone().applyMatrix4(current).sub(localPivot.clone().applyMatrix4(next));
    if (preserveTranslation) {
        offset.add(new Vector3().setFromMatrixPosition(next).sub(new Vector3().setFromMatrixPosition(current)));
    }
    next.elements[12] += offset.x;
    next.elements[13] += offset.y;
    next.elements[14] += offset.z;
    return next;
}

function getScalePivot(localPivot: Vector3, localBox: { min: Vector3; max: Vector3 } | null, axis: 'x' | 'y' | 'z', direction: '+' | '-'): Vector3 {
    const pivot = localPivot.clone();
    if (blockbenchScaleMode && localBox) pivot[axis] = localBox[direction === '+' ? 'min' : 'max'][axis];
    return pivot;
}

function applySelectionDelta(deltaMatrix: Matrix4, target: PropertySelection, instanceMatrix?: Matrix4): void {
    const meshToInstanceIds = new Map<ObjectBatch, number[]>();
    const add = (mesh: ObjectBatch, instanceId: number): void => {
        const ids = meshToInstanceIds.get(mesh) ?? [];
        if (!ids.includes(instanceId)) ids.push(instanceId);
        meshToInstanceIds.set(mesh, ids);
    };
    if ('group' in target) {
        GroupUtils.getAllGroupChildren(loadedObjectGroup, target.groupId)
            .forEach(child => add(child.mesh, child.instanceId));
    } else {
        add(target.mesh, target.instanceId);
    }
    applyDeltaToSelection({
        deltaMatrix,
        meshToInstanceIds,
        selectedGroupIds: 'group' in target ? new Set([target.groupId]) : undefined,
        loadedObjectGroup
    });
    // A flat object has no delta to its next matrix (see applyObjectMatrix): write that matrix itself.
    if (instanceMatrix && !('group' in target)) setInstanceMatrix(target.mesh, target.instanceId, instanceMatrix);
    applyLinkedMirrorDelta(
        loadedObjectGroup,
        deltaMatrix,
        'group' in target ? [] : [{ type: 'object', mesh: target.mesh, instanceId: target.instanceId }],
        'group' in target ? new Set([target.groupId]) : new Set()
    );
    window.dispatchEvent(new CustomEvent('pde:scene-updated'));
}

/**
 * Moves one object from its `current` to its `next` property matrix. A flat (singular) current matrix has no delta
 * that reaches `next`, so the object is written directly and linked mirrors get the best-effort delta.
 */
function applyObjectMatrix(current: Matrix4, next: Matrix4, target: Extract<PropertySelection, { mesh: ObjectBatch }>): void {
    const nextWorld = next.clone().premultiply(loadedObjectGroup.matrixWorld);
    const delta = nextWorld.clone().multiply(pseudoInvert(current.clone().premultiply(loadedObjectGroup.matrixWorld)));
    // Property matrix = root⁻¹ · batchWorld · instance · model⁻¹, so instance = batchWorld⁻¹ · root · next · model.
    const instance = current.determinant() === 0
        ? nextWorld.premultiply(target.mesh.matrixWorld.clone().invert())
            .multiply(renderModelTransform(loadedObjectGroup, target.uuid, target.mesh, target.instanceId))
        : undefined;
    applySelectionDelta(delta, target, instance);
}

function getObjectPropertyMatrix(mesh: ObjectBatch, instanceId: number, modelTransform: Matrix4, out: Matrix4): Matrix4 {
    return Overlay.getInstanceWorldMatrix(mesh, instanceId, out)
        .multiply(modelTransform.clone().invert())
        .premultiply(loadedObjectGroup.matrixWorld.clone().invert());
}

function renderObject(mesh: ObjectBatch, instanceId: number, index: number, pivotWorld?: Vector3): HTMLElement {
    const uuid = objectUuidAt(loadedObjectGroup, mesh, instanceId) ?? `${mesh.name || '오브젝트'} ${instanceId}`;
    const modelTransform = renderModelTransform(loadedObjectGroup, uuid, mesh, instanceId);
    getObjectPropertyMatrix(mesh, instanceId, modelTransform, matrix);
    matrix.decompose(position, quaternion, scale);
    rotation.setFromQuaternion(quaternion);
    const captureTransformHistory = () => capturePropertyTransformState(
        [{ type: 'object', mesh, instanceId }],
        new Set()
    );

    const names = loadedObjectGroup.userData.objectNames as Map<string, string> | undefined;
    const name = names?.get(uuid) ?? uuid;
    const labels = (loadedObjectGroup.userData.objectLabels ??= new Map<string, string>()) as Map<string, string>;
    const section = document.createElement('section');
    section.className = 'object-property';
    section.dataset.animationId = uuid;
    section.append(nameHeading(index, getObjectLabel(loadedObjectGroup.userData, uuid) ?? cleanLabel(name), `object:${uuid}`, value => {
        labels.set(uuid, value);
        const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, uuid) : undefined;
        if (partnerUuid) {
            labels.set(partnerUuid, value);
            window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `object:${partnerUuid}`, value } }));
        }
    }));

    const pivotBase = new Vector3();
    const displayType = Overlay.getDisplayType(mesh, instanceId);
    const isTextDisplay = displayType === 'text_display';
    if (displayType === 'block_display') Overlay.getInstanceLocalBoxMin(mesh, instanceId, pivotBase);
    else if (displayType === 'item_display' && hasInstanceHatData(mesh)) pivotBase.y = Overlay.isItemDisplayHatEnabled(mesh, instanceId) ? 0.03125 : 0;
    else if (displayType === 'item_display') Overlay.getInstanceLocalBox(mesh, instanceId)?.getCenter(pivotBase);
    const storedPivot = getInstancePivot(mesh, instanceId);
    const localPivot = (storedPivot?.clone() ?? pivotBase.clone()).applyMatrix4(modelTransform);
    if (pivotWorld) {
        localPivot.copy(pivotWorld).applyMatrix4(loadedObjectGroup.matrixWorld.clone().invert()).applyMatrix4(pseudoInvert(matrix.clone()));
    }

    const transformSection = propertySection('transform', '변환');
    const values = [position.clone(), rotation.clone(), scale.clone()];
    ['위치', '회전', '크기'].forEach((label, rowIndex) => {
        const row = document.createElement('div');
        row.className = 'object-property-row';
        const rowLabel = document.createElement('label');
        rowLabel.textContent = label;
        row.append(rowLabel);
        (['x', 'y', 'z'] as const).forEach(axis => {
            const value = rowIndex === 1 ? values[rowIndex][axis] * 180 / Math.PI : values[rowIndex][axis];
            const change = (next: number, direction: '+' | '-' = '+') => {
                const modelTransform = renderModelTransform(loadedObjectGroup, uuid, mesh, instanceId);
                getObjectPropertyMatrix(mesh, instanceId, modelTransform, matrix);
                const currentMatrix = matrix.clone();
                matrix.decompose(position, quaternion, scale);
                const previousScale = scale[axis];
                rotation.setFromQuaternion(quaternion);
                if (rowIndex === 0) position[axis] = next;
                else if (rowIndex === 1) rotation[axis] = next * Math.PI / 180;
                else scale[axis] = next;
                if (rowIndex === 2 && previousScale !== 0) {
                    matrix.scale(new Vector3(1, 1, 1).setComponent('xyz'.indexOf(axis), next / previousScale));
                } else if (rowIndex === 0) matrix.setPosition(position);
                else if (rowIndex === 1) matrix.copy(turnMatrix(currentMatrix, new Euler().setFromQuaternion(quaternion), rotation));
                else matrix.compose(position, quaternion.setFromEuler(rotation), scale);
                let transformPivot = currentPivotWorld
                    ?.clone().applyMatrix4(loadedObjectGroup.matrixWorld.clone().invert()).applyMatrix4(pseudoInvert(currentMatrix.clone()))
                    ?? localPivot;
                if (rowIndex === 2) transformPivot = getScalePivot(transformPivot, Overlay.getInstanceLocalBox(mesh, instanceId)?.applyMatrix4(modelTransform), axis, direction);
                const nextMatrix = rowIndex === 0 ? matrix : keepPivotFixed(currentMatrix, matrix, transformPivot);
                applyObjectMatrix(currentMatrix, nextMatrix, { key: '', uuid, mesh, instanceId });
            };
            row.append(rowIndex === 2
                ? scaleInput(value, change, captureTransformHistory)
                : numberInput(value, change, captureTransformHistory, rowIndex === 1 ? 'rotation' : 'transform'));
        });
        transformSection.append(row);
    });

    const pivot = localPivot.clone();
    const pivotRow = document.createElement('div');
    pivotRow.className = 'object-property-row';
    const pivotLabel = document.createElement('label');
    pivotLabel.textContent = '피벗';
    pivotRow.append(pivotLabel);
    (['x', 'y', 'z'] as const).forEach(axis => pivotRow.append(numberInput(pivot[axis], next => {
        pivot[axis] = next;
        localPivot.copy(pivot);
        const renderPivot = localPivot.clone().applyMatrix4(renderModelTransform(loadedObjectGroup, uuid, mesh, instanceId).invert());
        setInstancePivot(mesh, instanceId, renderPivot);
        syncLinkedMirrorPivot(loadedObjectGroup, uuid, renderPivot);
        window.dispatchEvent(new CustomEvent('pde:scene-updated', { detail: { pivotChanged: true } }));
    }, captureTransformHistory)));
    transformSection.append(pivotRow);
    section.append(transformSection);

    const matrixParts = matrixInput(matrix, nextMatrix => {
        getObjectPropertyMatrix(mesh, instanceId, renderModelTransform(loadedObjectGroup, uuid, mesh, instanceId), matrix);
        const currentMatrix = matrix.clone();
        const transformPivot = currentPivotWorld
            ?.clone().applyMatrix4(loadedObjectGroup.matrixWorld.clone().invert()).applyMatrix4(pseudoInvert(currentMatrix.clone()))
            ?? localPivot;
        keepPivotFixed(currentMatrix, nextMatrix, transformPivot, true);
        applyObjectMatrix(currentMatrix, nextMatrix, { key: '', uuid, mesh, instanceId });
        return nextMatrix;
    }, captureTransformHistory);
    section.append(propertySection('matrix', matrixParts[0] as HTMLElement, ...matrixParts.slice(1)));
    if (isRigJointLocked(loadedObjectGroup, [uuid])) lockTransformParts([...transformSection.children].slice(1).concat(matrixParts.slice(1)));

    const nbt = document.createElement('input');
    const objectNbt = loadedObjectGroup.userData.objectNbt as Map<string, string> | undefined;
    nbt.value = objectNbt?.get(uuid) ?? '';
    nbt.oninput = () => {
        objectNbt?.set(uuid, nbt.value);
        const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, uuid) : undefined;
        if (partnerUuid) objectNbt?.set(partnerUuid, nbt.value);
    };
    trackHistoryInput(nbt);
    section.append(propertySection('nbt', 'NBT', nbt));
    const isItemDisplay = (loadedObjectGroup.userData.objectIsItemDisplay as Set<string> | undefined)?.has(uuid) ?? false;
    const brightnessMap = loadedObjectGroup.userData.objectBrightness as Map<string, { sky?: number; block?: number }>;
    const brightness = { ...brightnessMap.get(uuid) };
    const updateBrightness = async (value: { sky: number; block: number }) => {
        updateObjectBrightness(uuid, value);
        Object.assign(brightness, value);
        const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, uuid) : undefined;
        if (partnerUuid) updateObjectBrightness(partnerUuid, value);
    };
    if (isTextDisplay) {
        const metadataSection = propertySection('metadata', '개체 속성');
        metadataSection.firstElementChild!.className = 'object-metadata-title';
        section.append(metadataSection);
        metadataSection.append(brightnessProperty(brightness, updateBrightness));

        const options: TextDisplayOptions = {
            ...defaultTextDisplayOptions,
            ...(loadedObjectGroup.userData.objectTextDisplayOptions as Map<string, TextDisplayOptions> | undefined)?.get(uuid)
        };
        const pages = options.pages?.length ? [...options.pages] : [name];
        const pageColors = pages.map((_, index) => options.pageColors?.[index] ?? options.color ?? defaultTextDisplayOptions.color);
        const pageAlphas = pages.map((_, index) => options.pageAlphas?.[index] ?? options.alpha ?? defaultTextDisplayOptions.alpha);
        const pageShadowColors = pages.map((_, index) => options.pageShadowColors?.[index] ?? options.shadowColor ?? defaultTextDisplayOptions.shadowColor);
        const pageShadowAlphas = pages.map((_, index) => options.pageShadowAlphas?.[index] ?? options.shadowAlpha ?? defaultTextDisplayOptions.shadowAlpha);
        const effectKeys = ['bold', 'italic', 'underline', 'strikeThrough', 'obfuscated'] as const;
        const pageEffects = pages.map((_, index) => Object.fromEntries(effectKeys.map(key => [key, options.pageEffects?.[index]?.[key] ?? options[key] ?? false])) as Record<typeof effectKeys[number], boolean>);
        const pageAligns = pages.map((_, index) => options.pageAligns?.[index] ?? options.align ?? defaultTextDisplayOptions.align);
        const pageTypes = pages.map((_, index) => options.pageTypes?.[index] ?? 'text');
        const pageAtlases = pages.map((_, index) => options.pageAtlases?.[index] ?? 'minecraft:blocks');
        const pageHats = pages.map((_, index) => options.pageHats?.[index] ?? true);
        const pageTypeValues = pages.map((page, index) => ({ ...options.pageTypeValues?.[index], [pageTypes[index]]: page }));
        const pageExtraValues = pages.map((_, index) => ({ ...options.pageExtraValues?.[index] }));
        let pageIndex = Math.min(Math.max(options.pageIndex ?? 0, 0), pages.length - 1);
        options.color = pageColors[pageIndex];
        options.alpha = pageAlphas[pageIndex];
        options.shadowColor = pageShadowColors[pageIndex];
        options.shadowAlpha = pageShadowAlphas[pageIndex];
        Object.assign(options, pageEffects[pageIndex]);
        options.align = pageAligns[pageIndex];
        let text = pages[pageIndex];
        const update = () => trackProjectEdit((async () => {
            options.pages = pages;
            options.pageColors = pageColors;
            options.pageAlphas = pageAlphas;
            options.pageShadowColors = pageShadowColors;
            options.pageShadowAlphas = pageShadowAlphas;
            options.pageEffects = pageEffects;
            options.pageAligns = pageAligns;
            options.pageTypes = pageTypes;
            options.pageAtlases = pageAtlases;
            options.pageHats = pageHats;
            options.pageTypeValues = pageTypeValues;
            options.pageExtraValues = pageExtraValues;
            options.pageIndex = pageIndex;
            const sceneText = pages.join('');
            await updateTextDisplay(uuid, sceneText, options);
            const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, uuid) : undefined;
            if (partnerUuid) await updateTextDisplay(partnerUuid, sceneText, options);
        })());
        const updateOptions = async (patch: Partial<TextDisplayOptions>) => {
            const previous = { ...options };
            Object.assign(options, patch);
            try { await update(); } catch (error) {
                Object.assign(options, previous);
                throw error;
            }
        };
        const captureTextEditorState = () => structuredClone({
            options,
            pages,
            pageColors,
            pageAlphas,
            pageShadowColors,
            pageShadowAlphas,
            pageEffects,
            pageAligns,
            pageTypes,
            pageAtlases,
            pageHats,
            pageTypeValues,
            pageExtraValues,
            pageIndex,
            text
        });
        type TextEditorState = ReturnType<typeof captureTextEditorState>;
        const applyTextEditorState = async (state: TextEditorState) => {
            const replace = <T>(target: T[], values: T[]) => target.splice(0, target.length, ...structuredClone(values));
            Object.assign(options, structuredClone(state.options));
            replace(pages, state.pages);
            replace(pageColors, state.pageColors);
            replace(pageAlphas, state.pageAlphas);
            replace(pageShadowColors, state.pageShadowColors);
            replace(pageShadowAlphas, state.pageShadowAlphas);
            replace(pageEffects, state.pageEffects);
            replace(pageAligns, state.pageAligns);
            replace(pageTypes, state.pageTypes);
            replace(pageAtlases, state.pageAtlases);
            replace(pageHats, state.pageHats);
            replace(pageTypeValues, state.pageTypeValues);
            replace(pageExtraValues, state.pageExtraValues);
            pageIndex = state.pageIndex;
            text = state.text;
            await update();
        };
        const recordTextEditorChange = (before: TextEditorState) => {
            const after = captureTextEditorState();
            if (JSON.stringify(before) === JSON.stringify(after)) return;
            recordStateChange({
                before,
                after,
                animation: propertyAnimation(section),
                apply: applyTextEditorState,
                refresh: () => refreshHistory(loadedObjectGroup)
            });
        };

        const contentType = pageTypes[pageIndex];
        const textInput = contentType === 'text' ? document.createElement('textarea') : document.createElement('input');
        if (contentType === 'player') {
            textInput.placeholder = '플레이어 이름';
            textInput.maxLength = 16;
        }
        if (textInput instanceof HTMLTextAreaElement) textInput.rows = 3;
        textInput.value = text;
        const pageControls = document.createElement('div');
        pageControls.className = 'text-display-pages';
        const changePage = async (nextPageIndex: number, force = false, updateScene = true) => {
            if (!force && nextPageIndex === pageIndex) return;
            pageIndex = nextPageIndex;
            text = pages[pageIndex];
            options.color = pageColors[pageIndex];
            options.alpha = pageAlphas[pageIndex];
            options.shadowColor = pageShadowColors[pageIndex];
            options.shadowAlpha = pageShadowAlphas[pageIndex];
            Object.assign(options, pageEffects[pageIndex]);
            options.align = pageAligns[pageIndex];
            textInput.value = text;
            if (updateScene) await update();
            clearRenderedPropertySections();
            schedulePropertySectionRender();
        };
        const pageButton = (label: string, title: string, onClick: () => Promise<void>, disabled = false) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.disabled = disabled;
            button.textContent = label;
            button.title = button.ariaLabel = title;
            button.onclick = () => void trackProjectEdit(onClick());
            return button;
        };
        const typeSelect = propertySelect(contentType, textDisplayContentTypes, async value => {
            const previousType = pageTypes[pageIndex];
            const previousText = pages[pageIndex];
            const previousValues = { ...pageTypeValues[pageIndex] };
            pageTypeValues[pageIndex][previousType] = previousText;
            pageTypes[pageIndex] = value as TextDisplayContentType;
            text = pages[pageIndex] = pageTypeValues[pageIndex][pageTypes[pageIndex]] ?? '';
            try {
                await update();
                clearRenderedPropertySections();
                schedulePropertySectionRender();
            } catch (error) {
                pageTypes[pageIndex] = previousType;
                pageTypeValues[pageIndex] = previousValues;
                text = pages[pageIndex] = previousText;
                throw error;
            }
        });
        typeSelect.className = 'text-display-type-input';
        const typeSelectWrap = document.createElement('span');
        typeSelectWrap.className = 'settings-select text-display-type';
        const typeSelectValue = document.createElement('span');
        typeSelectValue.className = 'text-display-type-value';
        typeSelectValue.textContent = contentType;
        const typeSelectIcon = document.createElement('span');
        typeSelectIcon.className = 'lucide-icon';
        typeSelectIcon.textContent = '\uE06D';
        typeSelectWrap.append(typeSelectValue, typeSelectIcon, typeSelect);
        pageControls.append(
            typeSelectWrap,
            pageButton('<', '이전 페이지', () => changePage(Math.max(0, pageIndex - 1)), pageIndex === 0),
            pageButton('>', '다음 페이지', () => changePage(Math.min(pages.length - 1, pageIndex + 1)), pageIndex === pages.length - 1),
            pageButton('+', '새 페이지', async () => {
                const before = captureTextEditorState();
                pages.splice(pageIndex + 1, 0, '');
                pageColors.splice(pageIndex + 1, 0, options.color ?? defaultTextDisplayOptions.color);
                pageAlphas.splice(pageIndex + 1, 0, options.alpha ?? defaultTextDisplayOptions.alpha);
                pageShadowColors.splice(pageIndex + 1, 0, options.shadowColor ?? defaultTextDisplayOptions.shadowColor);
                pageShadowAlphas.splice(pageIndex + 1, 0, options.shadowAlpha ?? defaultTextDisplayOptions.shadowAlpha);
                pageEffects.splice(pageIndex + 1, 0, { ...pageEffects[pageIndex] });
                pageAligns.splice(pageIndex + 1, 0, options.align ?? defaultTextDisplayOptions.align);
                pageTypes.splice(pageIndex + 1, 0, 'text');
                pageAtlases.splice(pageIndex + 1, 0, 'minecraft:blocks');
                pageHats.splice(pageIndex + 1, 0, true);
                pageTypeValues.splice(pageIndex + 1, 0, { text: '' });
                pageExtraValues.splice(pageIndex + 1, 0, {});
                await changePage(pageIndex + 1, false);
                recordTextEditorChange(before);
            }),
            pageButton('-', '현재 페이지 삭제', async () => {
                if (pages.length === 1) return;
                const before = captureTextEditorState();
                pages.splice(pageIndex, 1);
                pageColors.splice(pageIndex, 1);
                pageAlphas.splice(pageIndex, 1);
                pageShadowColors.splice(pageIndex, 1);
                pageShadowAlphas.splice(pageIndex, 1);
                pageEffects.splice(pageIndex, 1);
                pageAligns.splice(pageIndex, 1);
                pageTypes.splice(pageIndex, 1);
                pageAtlases.splice(pageIndex, 1);
                pageHats.splice(pageIndex, 1);
                pageTypeValues.splice(pageIndex, 1);
                pageExtraValues.splice(pageIndex, 1);
                await changePage(Math.min(pageIndex, pages.length - 1), true);
                recordTextEditorChange(before);
            }, pages.length === 1)
        );
        const textControls = document.createElement('div');
        textControls.className = 'text-display-text';
        const valueInput = propertyValueControl(textInput, async value => {
            if (contentType === 'sprite' && !await isValidSpriteReference(pageAtlases[pageIndex], value)) {
                throw new Error('현재 아틀라스에 없는 스프라이트입니다.');
            }
            const previous = text;
            text = value;
            pages[pageIndex] = value;
            pageTypeValues[pageIndex][pageTypes[pageIndex]] = value;
            try { await update(); } catch (error) {
                text = previous;
                pages[pageIndex] = previous;
                pageTypeValues[pageIndex][pageTypes[pageIndex]] = previous;
                throw error;
            }
        }, contentType !== 'player' && contentType !== 'sprite', contentType === 'sprite');
        if (contentType === 'player') valueInput.onkeydown = event => {
            if (event.key === 'Enter') valueInput.blur();
        };
        const nbtSource = pageExtraValues[pageIndex].nbtSource ?? 'entity';
        if (contentType === 'sprite') {
            const valueControls = document.createElement('span');
            valueControls.className = 'text-display-value';
            const valueButton = document.createElement('button');
            valueButton.type = 'button';
            valueButton.className = 'lucide-icon';
            valueButton.textContent = '\uE0F6';
            valueButton.title = valueButton.ariaLabel = '스프라이트 선택';
            valueButton.onclick = () => openSpritePicker(pageAtlases[pageIndex], pages[pageIndex], async value => {
                const before = captureTextEditorState();
                const previous = text;
                text = pages[pageIndex] = value;
                pageTypeValues[pageIndex][pageTypes[pageIndex]] = value;
                try {
                    await update();
                    valueInput.value = value;
                    recordTextEditorChange(before);
                    clearRenderedPropertySections();
                    schedulePropertySectionRender();
                } catch (error) {
                    text = pages[pageIndex] = previous;
                    pageTypeValues[pageIndex][pageTypes[pageIndex]] = previous;
                    throw error;
                }
            });
            valueControls.append(valueButton, valueInput);
            textControls.append(pageControls, valueControls);
        } else if (contentType === 'nbt') {
            const sourceSelect = propertySelect(nbtSource, ['entity', 'block', 'storage'], async value => {
                const previous = pageExtraValues[pageIndex].nbtSource;
                pageExtraValues[pageIndex].nbtSource = value as typeof nbtSource;
                try {
                    await update();
                    clearRenderedPropertySections();
                    schedulePropertySectionRender();
                } catch (error) {
                    pageExtraValues[pageIndex].nbtSource = previous;
                    throw error;
                }
            });
            const sourceSelectWrap = document.createElement('span');
            sourceSelectWrap.className = 'settings-select';
            const sourceSelectIcon = document.createElement('span');
            sourceSelectIcon.className = 'lucide-icon';
            sourceSelectIcon.textContent = '\uE06D';
            sourceSelectWrap.append(sourceSelect, sourceSelectIcon);
            textControls.append(pageControls, sourceSelectWrap);
        } else {
            textControls.append(pageControls, valueInput);
        }
        const contentFields = textDisplayContentFields[contentType];
        const textProperty = metadataProperty('text', contentFields?.primaryLabel ?? (contentType === 'nbt' ? 'NBT' : contentType === 'player' ? '닉네임' : contentType === 'sprite' ? '값' : '텍스트'), textControls);
        if (textInput instanceof HTMLInputElement) textProperty.classList.add('text-display-sprite-value');
        metadataSection.append(textProperty);
        if (contentType === 'nbt') {
            const previewInput = document.createElement('input');
            previewInput.value = pageExtraValues[pageIndex].preview ?? '';
            metadataSection.append(metadataProperty('nbtPreview', '미리보기', propertyValueControl(previewInput, async value => {
                const previous = pageExtraValues[pageIndex].preview;
                pageExtraValues[pageIndex].preview = value;
                try { await update(); } catch (error) {
                    pageExtraValues[pageIndex].preview = previous;
                    throw error;
                }
            }, true)));
            if (nbtSource === 'entity') metadataSection.append(metadataProperty('nbtValue', '값', valueInput));

            const sourceInput = document.createElement('input');
            sourceInput.value = pageExtraValues[pageIndex][nbtSource] ?? '';
            const sourceLabel = nbtSource === 'entity' ? '엔티티' : nbtSource === 'block' ? '좌표' : '스토리지';
            const sourceKey = nbtSource === 'entity' ? 'nbtEntity' : nbtSource === 'block' ? 'nbtBlock' : 'nbtStorage';
            metadataSection.append(metadataProperty(sourceKey, sourceLabel, propertyValueControl(sourceInput, async value => {
                const previous = pageExtraValues[pageIndex][nbtSource];
                pageExtraValues[pageIndex][nbtSource] = value;
                try { await update(); } catch (error) {
                    pageExtraValues[pageIndex][nbtSource] = previous;
                    throw error;
                }
            }, true)));

            const interpret = document.createElement('input');
            interpret.type = 'checkbox';
            interpret.checked = pageExtraValues[pageIndex].interpret ?? false;
            metadataSection.append(metadataProperty('interpret', '분석', propertyValueControl(interpret, async value => {
                const previous = pageExtraValues[pageIndex].interpret;
                pageExtraValues[pageIndex].interpret = value === 'true';
                try { await update(); } catch (error) {
                    pageExtraValues[pageIndex].interpret = previous;
                    throw error;
                }
            }, true)));
        }
        if (contentFields?.extra) {
            const [extraKey, extraLabel] = contentFields.extra;
            const extraInput = document.createElement('input');
            extraInput.value = pageExtraValues[pageIndex][extraKey] ?? '';
            metadataSection.append(metadataProperty(extraKey, extraLabel, propertyValueControl(extraInput, async value => {
                const previous = pageExtraValues[pageIndex][extraKey];
                pageExtraValues[pageIndex][extraKey] = value;
                try { await update(); } catch (error) {
                    pageExtraValues[pageIndex][extraKey] = previous;
                    throw error;
                }
            }, true)));
        }
        if (contentType === 'player') {
            const hat = document.createElement('input');
            hat.type = 'checkbox';
            hat.className = 'text-display-player-hat';
            hat.checked = pageHats[pageIndex];
            metadataSection.append(metadataProperty('hat', '2번 레이어', propertyValueControl(hat, async value => {
                const previous = pageHats[pageIndex];
                pageHats[pageIndex] = value === 'true';
                try { await update(); } catch (error) {
                    pageHats[pageIndex] = previous;
                    throw error;
                }
            }, true)));
        }
        if (contentType === 'sprite') {
            const atlasControls = document.createElement('span');
            atlasControls.className = 'text-display-atlas';
            const atlasInput = document.createElement('input');
            atlasInput.value = pageAtlases[pageIndex];
            const atlasButton = document.createElement('button');
            atlasButton.type = 'button';
            atlasButton.className = 'lucide-icon';
            atlasButton.textContent = '\uE0F6';
            atlasButton.title = atlasButton.ariaLabel = '아틀라스 선택';
            atlasButton.onclick = () => openSpriteAtlasPicker(pageAtlases[pageIndex], async atlas => {
                const before = captureTextEditorState();
                const value = await resolveSpriteReference(atlas, pages[pageIndex]);
                const previous = pageAtlases[pageIndex];
                const previousText = text;
                if (!value) throw new Error('존재하지 않거나 비어 있는 스프라이트 아틀라스입니다.');
                pageAtlases[pageIndex] = atlas;
                text = pages[pageIndex] = value;
                pageTypeValues[pageIndex].sprite = value;
                try {
                    await update();
                    atlasInput.value = atlas;
                    valueInput.value = value;
                    recordTextEditorChange(before);
                    clearRenderedPropertySections();
                    schedulePropertySectionRender();
                } catch (error) {
                    pageAtlases[pageIndex] = previous;
                    text = pages[pageIndex] = previousText;
                    pageTypeValues[pageIndex].sprite = previousText;
                    throw error;
                }
            });
            atlasControls.append(atlasButton, propertyValueControl(atlasInput, async atlas => {
                const value = await resolveSpriteReference(atlas, pages[pageIndex]);
                if (!value) throw new Error('존재하지 않거나 비어 있는 스프라이트 아틀라스입니다.');
                const previous = pageAtlases[pageIndex];
                const previousText = text;
                pageAtlases[pageIndex] = atlas;
                text = pages[pageIndex] = value;
                pageTypeValues[pageIndex].sprite = value;
                try { await update(); } catch (error) {
                    pageAtlases[pageIndex] = previous;
                    text = pages[pageIndex] = previousText;
                    pageTypeValues[pageIndex].sprite = previousText;
                    throw error;
                }
                valueInput.value = value;
                clearRenderedPropertySections();
                schedulePropertySectionRender();
            }, false, true));
            metadataSection.append(metadataProperty('atlas', '아틀라스', atlasControls));
        }

        const lineLength = document.createElement('input');
        lineLength.type = 'number';
        lineLength.min = '1';
        lineLength.step = '1';
        lineLength.value = String(options.lineLength);
        metadataSection.append(metadataProperty('lineLength', '줄바꿈 길이', propertyValueControl(lineLength, value =>
            updateOptions({ lineLength: Math.max(1, Math.trunc(Number(value) || 1)) }), 120)));
        metadataSection.append(metadataProperty('align', '조정', propertySelect(options.align, textAlignValues, value => {
            const align = value as NonNullable<TextDisplayOptions['align']>;
            const previous = pageAligns[pageIndex];
            pageAligns[pageIndex] = align;
            return updateOptions({ align }).catch(error => {
                pageAligns[pageIndex] = previous;
                throw error;
            });
        })));

        const font = propertySelect(options.font, ['minecraft:default', 'minecraft:uniform'], value => updateOptions({ font: value }));
        font.querySelector<HTMLOptionElement>('option[value="minecraft:default"]')!.textContent = '기본';
        font.querySelector<HTMLOptionElement>('option[value="minecraft:uniform"]')!.textContent = 'Uniform';
        metadataSection.append(metadataProperty('font', '폰트', font));

        const addColor = (key: 'color' | 'shadowColor' | 'backgroundColor', label: string) => {
            let value = /^#[0-9a-f]{6}$/i.test(options[key]) ? options[key] : defaultTextDisplayOptions[key];
            const updateColor = (next: string) => {
                if (key === 'backgroundColor') return updateOptions({ [key]: next });
                const pageValues = key === 'color' ? pageColors : pageShadowColors;
                const previous = pageValues[pageIndex];
                pageValues[pageIndex] = next;
                return updateOptions({ [key]: next }).catch(error => {
                    pageValues[pageIndex] = previous;
                    throw error;
                });
            };
            const colorModeKey = `${textDisplayColorModeKey}-${key}`;
            const controls = document.createElement('span');
            controls.className = 'text-display-color';
            const mode = document.createElement('select');
            mode.add(new Option('일반', 'hex'));
            mode.add(new Option('OKLCH', 'oklch'));
            mode.value = localStorage.getItem(colorModeKey) === 'oklch' ? 'oklch' : 'hex';
            const picker = document.createElement('span');
            picker.className = 'text-display-color-picker';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'text-display-color-button';
            button.title = button.ariaLabel = `${label} 선택`;
            button.style.background = value;
            button.onclick = () => {
                const before = captureTextEditorState();
                let updating: Promise<void> = Promise.resolve();
                openColorPicker(button, hexToRgb(value), color => {
                    value = rgbToHex(color);
                    button.style.background = value;
                    updating = updateColor(value);
                }, {
                    oklch: mode.value === 'oklch',
                    onOklchChange: enabled => {
                        mode.value = enabled ? 'oklch' : 'hex';
                        localStorage.setItem(colorModeKey, mode.value);
                    },
                    // The key reads the scene, so wait for the last color to reach it; tracked so a pending tick change waits too.
                    onClose: () => void trackProjectEdit(updating.catch(() => {}).then(() => recordTextEditorChange(before)))
                });
            };
            picker.append(button);
            mode.onchange = () => {
                localStorage.setItem(colorModeKey, mode.value);
            };
            controls.append(mode, picker);
            metadataSection.append(metadataProperty(key, label, controls));
        };
        const addAlpha = (key: 'alpha' | 'shadowAlpha' | 'backgroundAlpha', label: string) => {
            const controls = document.createElement('span');
            controls.className = 'text-display-alpha';
            const number = document.createElement('input');
            number.type = 'number';
            number.min = '0';
            number.max = '1';
            number.step = '0.01';
            number.value = String(options[key]);
            const range = document.createElement('input');
            range.type = 'range';
            range.min = number.min;
            range.max = number.max;
            range.step = number.step;
            range.value = number.value;
            const updateAlpha = (value: string) => {
                const alpha = Math.min(1, Math.max(0, Number(value) || 0));
                number.value = range.value = String(alpha);
                if (key === 'backgroundAlpha') return updateOptions({ [key]: alpha });
                const pageValues = key === 'alpha' ? pageAlphas : pageShadowAlphas;
                const previous = pageValues[pageIndex];
                pageValues[pageIndex] = alpha;
                return updateOptions({ [key]: alpha }).catch(error => {
                    pageValues[pageIndex] = previous;
                    throw error;
                });
            };
            controls.append(propertyValueControl(number, updateAlpha, 80), propertyValueControl(range, updateAlpha, true));
            metadataSection.append(metadataProperty(key, label, controls));
        };
        addColor('color', '글자 색');
        addAlpha('alpha', '글자 투명도');
        addColor('shadowColor', '그림자 색');
        addAlpha('shadowAlpha', '그림자 투명도');
        addColor('backgroundColor', '배경 색');
        addAlpha('backgroundAlpha', '배경 투명도');

        const effects: Array<[typeof effectKeys[number], string, string]> = [
            ['bold', '굵게', '\uE05D'], ['italic', '기울임', '\uE0FB'], ['underline', '밑줄', '\uE19A'],
            ['strikeThrough', '취소선', '\uE177'], ['obfuscated', '난독화', '*']
        ];
        const effectControls = document.createElement('div');
        effectControls.className = 'text-display-effects';
        effects.forEach(([key, title, icon]) => {
            const label = document.createElement('label');
            label.className = 'text-display-effect';
            label.title = title;
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = options[key];
            input.setAttribute('aria-label', title);
            const symbol = document.createElement('span');
            symbol.className = icon === '*' ? '' : 'lucide-icon';
            symbol.textContent = icon;
            label.append(propertyValueControl(input, value => {
                const enabled = value === 'true';
            const previous = pageEffects[pageIndex][key];
            pageEffects[pageIndex][key] = enabled;
            return updateOptions({ [key]: enabled }).catch(error => {
                pageEffects[pageIndex][key] = previous;
                throw error;
            });
            }, true), symbol);
            effectControls.append(label);
        });
        metadataSection.append(metadataProperty('effects', '글자 이펙트', effectControls));
        sortMetadataRows(metadataSection);
    } else if (isItemDisplay) {
        const metadataSection = propertySection('metadata', '개체 속성');
        metadataSection.firstElementChild!.className = 'object-metadata-title';
        section.append(metadataSection);
        const textures = loadedObjectGroup.userData.objectTextures as Map<string, string> | undefined;
        const texture = name.startsWith('player_head') ? getPlayerHeadTexture(uuid) : textures?.get(uuid);
        if (name.startsWith('player_head')) {
            const input = document.createElement('input');
            input.dataset.headTextureId = uuid;
            input.value = texture ?? '';
            input.onkeydown = event => { if (event.key === 'Enter') input.blur(); };
            input.onchange = async () => {
                const previous = getPlayerHeadTexture(uuid) ?? '';
                input.value = textureUrl(input.value.trim());
                const next = input.value;
                if (previous === next) return;
                await updatePlayerHeadTexture(uuid, next);
                const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, uuid) : undefined;
                const partnerPrevious = partnerUuid ? getPlayerHeadTexture(partnerUuid) ?? '' : '';
                if (partnerUuid) await updatePlayerHeadTexture(partnerUuid, next);
                const apply = async (value: string, partnerValue = value) => {
                    await updatePlayerHeadTexture(uuid, value);
                    if (partnerUuid) await updatePlayerHeadTexture(partnerUuid, partnerValue);
                };
                recordStateChange({
                    before: [previous, partnerPrevious] as const,
                    after: [next, next] as const,
                    animation: propertyAnimation(section),
                    apply: ([value, partnerValue]) => apply(value, partnerValue),
                    refresh: () => refreshHistory(loadedObjectGroup)
                });
            };
            metadataSection.append(metadataProperty('texture', '텍스쳐', input));
            const gridInput = (axis: 'horizontal' | 'vertical') => {
                const control = document.createElement('input');
                control.type = 'number';
                control.min = '0';
                control.max = '8';
                control.value = String(getHeadGridValue(uuid, axis));
                control.oninput = () => {
                    const value = Math.min(8, Math.max(0, Math.round(control.valueAsNumber || 0)));
                    control.value = String(value);
                    setHeadGridOverride(uuid, axis, value);
                };
                return control;
            };
            metadataSection.append(
                metadataProperty('headGridHorizontal', '그리드 가로', gridInput('horizontal')),
                metadataProperty('headGridVertical', '그리드 세로', gridInput('vertical'))
            );
        }
        metadataSection.append(brightnessProperty(brightness, updateBrightness));
        const displayType = (loadedObjectGroup.userData.objectDisplayTypes as Map<string, string> | undefined)?.get(uuid) ?? 'none';
        metadataSection.append(metadataProperty('display', '디스플레이', propertySelect(displayType, itemDisplayValues, async value => {
            const nextName = replaceNameDisplay(name, value);
            if (!name.startsWith('player_head')) return replaceDisplayObject(uuid, nextName, { pivotMode: currentPivotMode, pivotWorld: currentPivotWorld });
            await updateDisplayObjectMatrix(uuid, nextName);
            const partnerUuid = isMirrorModelingEnabled() ? getLinkedMirrorUuid(loadedObjectGroup, uuid) : undefined;
            if (partnerUuid) await updateDisplayObjectMatrix(partnerUuid, nextName);
            return undefined;
        })));
        sortMetadataRows(metadataSection);
    } else {
        const objectBlockProps = loadedObjectGroup.userData.objectBlockProps as Map<string, Record<string, string>> | undefined;
        const props = objectBlockProps?.get(uuid) ?? {};
        const metadataSection = propertySection('metadata', '개체 속성');
        metadataSection.firstElementChild!.className = 'object-metadata-title';
        section.append(metadataSection);
        metadataSection.append(brightnessProperty(brightness, updateBrightness));
        sortMetadataRows(metadataSection);
        void getBlockPropertyOptions(name, props).then(options => {
            Object.entries(options)
                .filter(([, values]) => values.length > 1)
                .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
                .forEach(([key, values]) => {
                    const value = props[key] ?? (values.includes('false') ? 'false' : values[0]);
                    metadataSection.append(metadataProperty(key, key, propertySelect(value, values, async next => {
                        return replaceDisplayObject(uuid, replaceNameProperties(name, { ...props, [key]: next }), {
                            pivotMode: currentPivotMode,
                            pivotWorld: currentPivotWorld
                        });
                    })));
                });
            sortMetadataRows(metadataSection);
        }).catch(error => {
            console.error('블록 속성 후보를 불러오지 못했습니다.', error);
        });
    }
    sortPropertySections(section);
    return section;
}

/** A group's displayed position: bottom center of its current world box, so 0,0,0 centers it on the floor whatever its origin, scale or children. */
function groupFloorAnchor(groupId: string, groupMatrix: Matrix4): Vector3 {
    const box = Overlay.getGroupLocalBoundingBox(groupId);
    if (box.isEmpty()) return new Vector3().setFromMatrixPosition(groupMatrix);
    box.applyMatrix4(groupMatrix);
    return box.getCenter(new Vector3()).setY(box.min.y);
}

function renderGroup(groupId: string, group: GroupData, index: number, pivotWorld?: Vector3): HTMLElement {
    const groupPosition = new Vector3(group.position.x, group.position.y, group.position.z);
    const groupQuaternion = new Quaternion(group.quaternion.x, group.quaternion.y, group.quaternion.z, group.quaternion.w);
    const groupScale = new Vector3(group.scale.x, group.scale.y, group.scale.z);
    const groupRotation = new Euler().setFromQuaternion(groupQuaternion);
    const groupMatrix = group.matrix?.clone() ?? new Matrix4().compose(groupPosition, groupQuaternion, groupScale);
    const worldPivot = pivotWorld?.clone() ?? GroupUtils.normalizePivotToVector3(group.pivot) ?? new Vector3();
    const localPivot = worldPivot.clone().applyMatrix4(pseudoInvert(groupMatrix.clone()));
    const captureTransformHistory = () => capturePropertyTransformState([], new Set([groupId]));
    const commitMatrix = (next: Matrix4): void => {
        const deltaMatrix = next.clone().multiply(pseudoInvert(groupMatrix.clone()));
        applySelectionDelta(deltaMatrix, { key: '', groupId, group });
        groupMatrix.copy(group.matrix ?? next);
    };
    const section = document.createElement('section');
    section.className = 'object-property';
    section.dataset.animationId = groupId;
    groupMatrices.set(section, groupMatrix);
    section.append(nameHeading(index, group.name, `group:${groupId}`, value => {
        group.name = value;
        const partnerId = isMirrorModelingEnabled() ? getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs').get(groupId) : undefined;
        const partner = partnerId ? GroupUtils.getGroups(loadedObjectGroup).get(partnerId) : undefined;
        if (partner) {
            partner.name = value;
            window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `group:${partnerId}`, value } }));
        }
    }));
    const transformSection = propertySection('transform', '변환');
    const values = [groupFloorAnchor(groupId, groupMatrix), groupRotation.clone(), groupScale.clone()];
    ['위치', '회전', '크기'].forEach((label, rowIndex) => {
        const row = document.createElement('div');
        row.className = 'object-property-row';
        const rowLabel = document.createElement('label');
        rowLabel.textContent = label;
        row.append(rowLabel);
        (['x', 'y', 'z'] as const).forEach(axis => {
            const value = rowIndex === 1 ? values[rowIndex][axis] * 180 / Math.PI : values[rowIndex][axis];
            const change = (next: number, direction: '+' | '-' = '+') => {
                if (rowIndex === 0) {
                    const shift = new Vector3().setComponent('xyz'.indexOf(axis), next - groupFloorAnchor(groupId, groupMatrix)[axis]);
                    commitMatrix(new Matrix4().makeTranslation(shift).multiply(groupMatrix));
                    return;
                }
                groupMatrix.decompose(groupPosition, groupQuaternion, groupScale);
                const previousScale = groupScale[axis];
                groupRotation.setFromQuaternion(groupQuaternion);
                if (rowIndex === 1) groupRotation[axis] = next * Math.PI / 180;
                else groupScale[axis] = next;
                const nextMatrix = rowIndex === 2 && previousScale !== 0
                    ? groupMatrix.clone().scale(new Vector3(1, 1, 1).setComponent('xyz'.indexOf(axis), next / previousScale))
                    : rowIndex === 1 ? turnMatrix(groupMatrix, new Euler().setFromQuaternion(groupQuaternion), groupRotation)
                    : new Matrix4().compose(groupPosition, groupQuaternion.setFromEuler(groupRotation), groupScale);
                let transformPivot = currentPivotWorld?.clone().applyMatrix4(pseudoInvert(groupMatrix.clone())) ?? localPivot;
                if (rowIndex === 2) transformPivot = getScalePivot(transformPivot, Overlay.getGroupLocalBoundingBox(groupId), axis, direction);
                commitMatrix(keepPivotFixed(groupMatrix, nextMatrix, transformPivot));
            };
            row.append(rowIndex === 2
                ? scaleInput(value, change, captureTransformHistory)
                : numberInput(value, change, captureTransformHistory, rowIndex === 1 ? 'rotation' : 'transform'));
        });
        transformSection.append(row);
    });

    const pivot = localPivot.clone();
    const pivotRow = document.createElement('div');
    pivotRow.className = 'object-property-row';
    const pivotLabel = document.createElement('label');
    pivotLabel.textContent = '피벗';
    pivotRow.append(pivotLabel);
    (['x', 'y', 'z'] as const).forEach(axis => pivotRow.append(numberInput(pivot[axis], next => {
        pivot[axis] = next;
        localPivot.copy(pivot);
        const world = pivot.clone().applyMatrix4(groupMatrix);
        group.pivot = [world.x, world.y, world.z];
        group.isCustomPivot = true;
        syncLinkedMirrorGroupPivot(loadedObjectGroup, groupId, world);
        window.dispatchEvent(new CustomEvent('pde:scene-updated', { detail: { pivotChanged: true } }));
    }, captureTransformHistory)));
    transformSection.append(pivotRow);
    section.append(transformSection);

    const matrixParts = matrixInput(groupMatrix, nextMatrix => {
        const transformPivot = currentPivotWorld?.clone().applyMatrix4(pseudoInvert(groupMatrix.clone())) ?? localPivot;
        commitMatrix(keepPivotFixed(groupMatrix, nextMatrix, transformPivot, true));
        return groupMatrix.clone();
    }, captureTransformHistory);
    section.append(propertySection('matrix', matrixParts[0] as HTMLElement, ...matrixParts.slice(1)));

    const nbt = document.createElement('input');
    nbt.value = group.nbt ?? '';
    nbt.oninput = () => {
        group.nbt = nbt.value;
        const partnerId = isMirrorModelingEnabled() ? getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs').get(groupId) : undefined;
        const partner = partnerId ? GroupUtils.getGroups(loadedObjectGroup).get(partnerId) : undefined;
        if (partner) partner.nbt = nbt.value;
    };
    trackHistoryInput(nbt);
    section.append(propertySection('nbt', 'NBT', nbt));
    sortPropertySections(section);
    return section;
}

function updateSection(section: Element, item: PropertySelection, pivotWorld?: Vector3, previewDelta?: Matrix4): void {
    const nextMatrix = new Matrix4();
    const nextPosition = new Vector3();
    const nextQuaternion = new Quaternion();
    const nextScale = new Vector3();
    let pivot: Vector3 | undefined;

    if ('group' in item) {
        const group = item.group;
        nextPosition.set(group.position.x, group.position.y, group.position.z);
        nextQuaternion.set(group.quaternion.x, group.quaternion.y, group.quaternion.z, group.quaternion.w);
        nextScale.set(group.scale.x, group.scale.y, group.scale.z);
        nextMatrix.copy(group.matrix ?? new Matrix4().compose(nextPosition, nextQuaternion, nextScale));
        if (previewDelta) nextMatrix.premultiply(previewDelta);
        groupMatrices.get(section)?.copy(nextMatrix);
        nextMatrix.decompose(nextPosition, nextQuaternion, nextScale);
        nextPosition.copy(groupFloorAnchor(item.groupId, nextMatrix));
        if (!previewDelta) pivot = (pivotWorld?.clone() ?? GroupUtils.normalizePivotToVector3(group.pivot) ?? new Vector3()).applyMatrix4(pseudoInvert(nextMatrix.clone()));
    } else {
        const uuid = objectUuidAt(loadedObjectGroup, item.mesh, item.instanceId) ?? '';
        const modelTransform = renderModelTransform(loadedObjectGroup, uuid, item.mesh, item.instanceId);
        getObjectPropertyMatrix(item.mesh, item.instanceId, modelTransform, nextMatrix);
        if (previewDelta) {
            nextMatrix.premultiply(loadedObjectGroup.matrixWorld);
            nextMatrix.premultiply(previewDelta);
            nextMatrix.premultiply(loadedObjectGroup.matrixWorld.clone().invert());
        }
        nextMatrix.decompose(nextPosition, nextQuaternion, nextScale);
        if (!previewDelta) {
            const pivotBase = new Vector3();
            const displayType = Overlay.getDisplayType(item.mesh, item.instanceId);
            if (displayType === 'block_display') Overlay.getInstanceLocalBoxMin(item.mesh, item.instanceId, pivotBase);
            else if (displayType === 'item_display' && hasInstanceHatData(item.mesh)) pivotBase.y = Overlay.isItemDisplayHatEnabled(item.mesh, item.instanceId) ? 0.03125 : 0;
            else if (displayType === 'item_display') Overlay.getInstanceLocalBox(item.mesh, item.instanceId)?.getCenter(pivotBase);
            const storedPivot = getInstancePivot(item.mesh, item.instanceId);
            pivot = pivotWorld
                ?.clone().applyMatrix4(loadedObjectGroup.matrixWorld.clone().invert()).applyMatrix4(pseudoInvert(nextMatrix.clone()))
                ?? (storedPivot?.clone() ?? pivotBase).applyMatrix4(modelTransform);
        }
    }

    const nextRotation = new Euler().setFromQuaternion(nextQuaternion);
    const transformValues = [
        nextPosition.x, nextPosition.y, nextPosition.z,
        nextRotation.x * 180 / Math.PI, nextRotation.y * 180 / Math.PI, nextRotation.z * 180 / Math.PI,
        nextScale.x, nextScale.y, nextScale.z
    ];
    if (pivot) transformValues.push(pivot.x, pivot.y, pivot.z);
    let inputs = sectionInputs.get(section);
    if (!inputs) {
        inputs = {
            transform: [...section.querySelectorAll<HTMLInputElement>('[data-property-section="transform"] input')],
            matrix: [...section.querySelectorAll<HTMLInputElement>('[data-property-section="matrix"] input[type="number"]')],
            matrixText: section.querySelector<HTMLInputElement>('.object-matrix-text input')
        };
        sectionInputs.set(section, inputs);
    }
    const activeElement = document.activeElement;
    inputs.transform.forEach((input, index) => {
        if (index < transformValues.length) updateInputValue(input, transformValues[index], activeElement);
    });
    if (inputs.matrixText && !inputs.matrixText.parentElement!.hidden) {
        if (inputs.matrixText !== activeElement) {
            const next = Array.from({ length: 12 }, (_, index) => format(nextMatrix.elements[(index % 4) * 4 + Math.floor(index / 4)])).join(', ');
            if (inputs.matrixText.value !== next) inputs.matrixText.value = next;
        }
    } else {
        inputs.matrix.forEach((input, index) => updateInputValue(input, nextMatrix.elements[(index % 4) * 4 + Math.floor(index / 4)], activeElement));
    }
}

function findPropertySectionIndex(offsets: number[], offset: number): number {
    if (offsets.length < 2) return -1;
    let low = 0;
    let high = offsets.length - 2;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (offsets[middle + 1] <= offset) low = middle + 1;
        else high = middle;
    }
    return low;
}

if (import.meta.env.DEV) {
    const offsets = [0, 250, 600];
    console.assert(findPropertySectionIndex(offsets, 249) === 0 && findPropertySectionIndex(offsets, 250) === 1, 'Property section range lookup failed.');
}

function getPropertyViewportAnchorIndex(): number | null {
    const totalHeight = propertySectionOffsets[propertySectionOffsets.length - 1] ?? 0;
    if (objectProperties.hidden || totalHeight <= 0) return null;
    const rootRect = getPropertyScroller().getBoundingClientRect();
    const listRect = objectProperties.getBoundingClientRect();
    const offset = Math.min(totalHeight - 1, Math.max(0, rootRect.top - listRect.top));
    return findPropertySectionIndex(propertySectionOffsets, offset);
}

function syncPropertySectionOffsets(anchorIndex: number | null = null): void {
    // ponytail: O(n) prefix rebuilds stay simpler than an index tree; replace only if resize profiling proves this hot.
    const previousAnchorOffset = anchorIndex === null ? 0 : propertySectionOffsets[anchorIndex] ?? 0;
    const offsets = new Array<number>(selectionOrder.length + 1);
    let totalHeight = 0;
    selectionOrder.forEach((item, index) => {
        offsets[index] = totalHeight;
        totalHeight += propertySectionHeights.get(item.key) ?? propertySectionEstimate;
    });
    offsets[selectionOrder.length] = totalHeight;
    propertySectionOffsets = offsets;
    propertySectionSpacer.style.height = `${totalHeight}px`;
    renderedSections.forEach((section, index) => {
        section.style.top = `${offsets[index] ?? 0}px`;
    });
    if (anchorIndex !== null) {
        const offsetDelta = (offsets[anchorIndex] ?? 0) - previousAnchorOffset;
        if (Math.abs(offsetDelta) > 0.5) getPropertyScroller().scrollTop += offsetDelta;
    }
}

function clearRenderedPropertySections(): void {
    renderedSections.forEach(section => propertySectionResizeObserver.unobserve(section));
    renderedSections.clear();
    propertySectionContent.replaceChildren();
}

function updateRenderedPropertySections(pivotWorld?: Vector3, previewDelta?: Matrix4): void {
    renderedSections.forEach((section, index) => {
        const item = selectionOrder[index];
        if (item?.key === section.dataset.key) updateSection(section, item, index === 0 && selectionOrder.length === 1 ? pivotWorld : undefined, previewDelta);
    });
}

function renderVisiblePropertySections(): void {
    if (objectProperties.hidden || selectionOrder.length === 0) {
        clearRenderedPropertySections();
        return;
    }

    const scroller = getPropertyScroller();
    const rootRect = scroller.getBoundingClientRect();
    const listRect = objectProperties.getBoundingClientRect();
    const totalHeight = propertySectionOffsets[propertySectionOffsets.length - 1] ?? 0;
    const overscan = scroller.clientHeight;
    const startOffset = rootRect.top - listRect.top - overscan;
    const endOffset = rootRect.bottom - listRect.top + overscan;
    const wanted = new Set<number>();
    if (overscan > 0 && endOffset > 0 && startOffset < totalHeight) {
        const firstIndex = findPropertySectionIndex(propertySectionOffsets, Math.max(0, startOffset));
        const lastIndex = findPropertySectionIndex(propertySectionOffsets, Math.min(totalHeight - 1, endOffset));
        for (let index = firstIndex; index <= lastIndex; index++) wanted.add(index);
    }

    const activeElement = document.activeElement;
    const dragging = draggedMetadataKey !== null || draggedPropertySection !== null;
    let changed = false;
    renderedSections.forEach((section, index) => {
        if (wanted.has(index) || dragging || section.contains(activeElement)) return;
        propertySectionResizeObserver.unobserve(section);
        section.remove();
        renderedSections.delete(index);
        changed = true;
    });

    const fragment = document.createDocumentFragment();
    const addedSections: HTMLElement[] = [];
    wanted.forEach(index => {
        if (renderedSections.has(index)) return;
        const item = selectionOrder[index];
        if (!item) return;
        const section = 'group' in item
            ? renderGroup(item.groupId, item.group, index, index === 0 && selectionOrder.length === 1 ? currentPivotWorld : undefined)
            : renderObject(item.mesh, item.instanceId, index, index === 0 && selectionOrder.length === 1 ? currentPivotWorld : undefined);
        section.dataset.key = item.key;
        section.dataset.propertyIndex = String(index);
        section.style.top = `${propertySectionOffsets[index]}px`;
        renderedSections.set(index, section);
        fragment.append(section);
        addedSections.push(section);
        changed = true;
    });
    propertySectionContent.append(fragment);
    addedSections.forEach(section => propertySectionResizeObserver.observe(section));
    if (changed) {
        [...renderedSections.entries()]
            .sort(([a], [b]) => a - b)
            .forEach(([, section]) => propertySectionContent.append(section));
    }
}

function schedulePropertySectionRender(): void {
    if (propertySectionRenderFrame) return;
    propertySectionRenderFrame = requestAnimationFrame(() => {
        propertySectionRenderFrame = 0;
        renderVisiblePropertySections();
    });
}

function handlePropertySectionResize(entries: ResizeObserverEntry[]): void {
    const anchorIndex = getPropertyViewportAnchorIndex();
    let heightChanged = false;
    let viewportChanged = false;
    for (const entry of entries) {
        if (entry.target === propertyDetails || entry.target === multiSelectionPivot || entry.target === fineAdjustValues) {
            viewportChanged = true;
            continue;
        }
        const section = entry.target as HTMLElement;
        const index = Number(section.dataset.propertyIndex);
        const item = selectionOrder[index];
        if (!Number.isInteger(index) || renderedSections.get(index) !== section || item?.key !== section.dataset.key) continue;
        const height = section.getBoundingClientRect().height;
        if (height <= 0 || Math.abs((propertySectionHeights.get(item.key) ?? propertySectionEstimate) - height) < 0.5) continue;
        propertySectionHeights.set(item.key, height);
        heightChanged = true;
    }
    if (heightChanged && propertyDetailsScrolling) propertySectionOffsetsDirty = true;
    else if (heightChanged) syncPropertySectionOffsets(anchorIndex);
    if (heightChanged || viewportChanged) schedulePropertySectionRender();
}

const jointLockedTitle = '관절·IK 미리보기가 켜져 있는 동안 관절 조각과 IK 체인에 바인딩된 디스플레이는 옮길 수 없습니다.';
/** Transform rows of a joint piece under the joint preview: shown, not editable. */
function lockTransformParts(parts: Element[]): void {
    for (const part of parts as HTMLElement[]) {
        part.inert = true;
        part.title = jointLockedTitle;
        part.classList.add('object-property-locked');
    }
}

function syncMultiSelectionLock(uuids: Iterable<string>): void {
    const locked = isRigJointLocked(loadedObjectGroup, uuids);
    multiSelectionPivot.inert = locked;
    multiSelectionPivot.title = locked ? jointLockedTitle : '';
    multiSelectionPivot.classList.toggle('object-property-locked', locked);
}

function renderSelection(selection?: SelectionState, pivotWorld?: Vector3, multiCustomPivotLocal?: Vector3, renderMulti = true): void {
    const groups = loadedObjectGroup.userData.groups as Map<string, GroupData> | undefined;
    const current: PropertySelection[] = [
        ...Array.from(selection?.groups ?? []).flatMap(id => {
            const group = groups?.get(id);
            return group ? [{ key: `group:${id}`, groupId: id, group }] : [];
        }),
        ...Array.from(selection?.objects ?? []).flatMap(uuid => {
            const ref = objectRef(loadedObjectGroup, uuid);
            return ref ? [{ key: `object:${uuid}`, uuid, mesh: ref.mesh, instanceId: ref.instanceId }] : [];
        })
    ];
    if (renderMulti) renderMultiSelectionProperties(selection, pivotWorld, current.length > 1 ? multiCustomPivotLocal ?? new Vector3() : undefined);
    syncMultiSelectionLock(selection?.objects ?? []);
    const propertyPivotWorld = current.length === 1 ? pivotWorld : undefined;
    selectionOrder = current;
    const selected = selectionOrder.length > 0;
    currentPivotWorld = propertyPivotWorld;
    title.textContent = selected ? '오브젝트 속성' : '프로젝트 세부 정보';
    tabs.hidden = selected;
    projectProperties.hidden = selected;
    objectProperties.hidden = !selected;
    fineAdjustValues.hidden = !selected;
    const nextSelectionKeys = selectionOrder.map(item => item.key);
    if (!selected) {
        renderedSelectionKeys = [];
        propertySectionHeights.clear();
        syncPropertySectionOffsets();
        clearRenderedPropertySections();
        return;
    }
    if (renderedSelectionKeys.length === nextSelectionKeys.length
        && nextSelectionKeys.every((key, index) => renderedSelectionKeys[index] === key)) {
        updateRenderedPropertySections(propertyPivotWorld);
        schedulePropertySectionRender();
        return;
    }
    const nextKeySet = new Set(nextSelectionKeys);
    propertySectionHeights.forEach((_height, key) => {
        if (!nextKeySet.has(key)) propertySectionHeights.delete(key);
    });
    renderedSelectionKeys = nextSelectionKeys;
    clearRenderedPropertySections();
    syncPropertySectionOffsets();
    schedulePropertySectionRender();
}

window.addEventListener('pde:replace-object-selection', () => {
    // Entries move objects to other slots; uuids never change.
    const oldHeights = selectionOrder.map(item => propertySectionHeights.get(item.key) ?? propertySectionEstimate);
    const changedIndexes = new Set<number>();
    // Sections capture their slot, so any section whose object moved or was replaced is rebuilt. This listener is
    // registered at import, before the gizmo's, so it runs before the gizmo's reselection re-renders same-uuid keys.
    selectionOrder.forEach((item, index) => {
        if (!('mesh' in item)) return;
        const { uuid } = item;
        const ref = objectRef(loadedObjectGroup, uuid);
        if (!ref || (ref.mesh === item.mesh && ref.instanceId === item.instanceId)) return;
        selectionOrder[index] = { key: `object:${uuid}`, uuid, mesh: ref.mesh, instanceId: ref.instanceId };
        changedIndexes.add(index);
    });
    if (!changedIndexes.size) return;
    const nextHeights = new Map<string, number>();
    selectionOrder.forEach((item, index) => {
        nextHeights.set(item.key, oldHeights[index]);
        if (!changedIndexes.has(index) || !('mesh' in item)) return;
        const section = renderedSections.get(index);
        if (!section) return;
        section.dataset.key = item.key;
        const rerender = () => {
            const current = selectionOrder[index];
            if (!section.isConnected || !current || !('mesh' in current)) return;
            const replacement = renderObject(current.mesh, current.instanceId, index, index === 0 && selectionOrder.length === 1 ? currentPivotWorld : undefined);
            section.replaceChildren(...replacement.childNodes);
            section.dataset.animationId = replacement.dataset.animationId;
            section.dataset.key = current.key;
            sectionInputs.delete(section);
        };
        const activeElement = document.activeElement;
        // Select handlers must use the new slot before the next change.
        if (activeElement && section.contains(activeElement) && !(activeElement instanceof HTMLSelectElement)) activeElement.addEventListener('blur', rerender, { once: true });
        else rerender();
    });
    propertySectionHeights.clear();
    nextHeights.forEach((height, key) => propertySectionHeights.set(key, height));
    renderedSelectionKeys = selectionOrder.map(item => item.key);
    syncPropertySectionOffsets(getPropertyViewportAnchorIndex());
    schedulePropertySectionRender();
});
window.addEventListener('pde:selection-changed', event => renderSelection((event as CustomEvent<SelectionState>).detail));
window.addEventListener('pde:history-restored', () => {
    clearRenderedPropertySections();
    schedulePropertySectionRender();
});
for (const name of rigJointLockEvents) window.addEventListener(name, () => {
    syncMultiSelectionLock(selectionOrder.flatMap(item => 'uuid' in item ? [item.uuid] : []));
    clearRenderedPropertySections();
    schedulePropertySectionRender();
});
window.addEventListener('pde:animation-preview', () => {
    updateRenderedPropertySections(currentPivotWorld);
});
window.addEventListener('pde:animation-textures-updated', () => {
    objectProperties.querySelectorAll<HTMLInputElement>('[data-head-texture-id]').forEach(input => {
        if (input !== document.activeElement) input.value = getPlayerHeadTexture(input.dataset.headTextureId!) ?? '';
    });
});
window.addEventListener('pde:animation-properties-updated', () => {
    clearRenderedPropertySections();
    schedulePropertySectionRender();
});
window.addEventListener('pde:object-renamed', event => {
    const { key, value } = (event as CustomEvent<{ key: string; value: string }>).detail;
    document.querySelectorAll<HTMLInputElement>('.object-name-heading input').forEach(input => {
        if (input.dataset.renameKey === key && input.value !== value) input.value = value;
    });
});
window.addEventListener('pde:selection-transform-context', event => {
    const detail = (event as CustomEvent<{ selection: SelectionState; pivotWorld?: Vector3; pivotMode: string; multiCustomPivotLocal?: Vector3 }>).detail;
    currentPivotMode = detail.pivotMode;
    renderSelection(detail.selection, detail.pivotWorld, detail.multiCustomPivotLocal);
});
window.addEventListener('pde:object-transform-changed', event => {
    const detail = (event as CustomEvent<{ selection: SelectionState; pivotWorld?: Vector3; pivotMode: string; multiCustomPivotLocal?: Vector3; deltaMatrix?: Matrix4; dragging?: boolean }>).detail;
    currentPivotMode = detail.pivotMode;
    if (detail.dragging) {
        if (detail.deltaMatrix) {
            dragPreviewDelta.premultiply(detail.deltaMatrix);
            if (detail.multiCustomPivotLocal) multiSelectionMatrix.premultiply(detail.deltaMatrix);
        }
        updateRenderedPropertySections(detail.pivotWorld, detail.deltaMatrix ? dragPreviewDelta : undefined);
        if (detail.multiCustomPivotLocal) updateMultiSelectionValues(detail.pivotWorld, detail.multiCustomPivotLocal);
        return;
    }
    dragPreviewDelta.identity();
    renderSelection(detail.selection, detail.pivotWorld, detail.multiCustomPivotLocal);
});
window.addEventListener('pde:blockbench-scale-mode-changed', event => {
    const enabled = (event as CustomEvent<boolean>).detail;
    objectProperties.querySelectorAll<HTMLButtonElement>('.object-scale-direction').forEach(button => { button.hidden = !enabled; });
});
