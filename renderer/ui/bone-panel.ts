import { Matrix4 } from 'three/webgpu';
import { loadedObjectGroup as root } from '../load-project/display/display-instancing';
import type { GroupData } from '../controls/grouping/group';
import { currentSelection } from '../controls/selection/select';
import { animationData, animationPoseAt, animationSession, captureAnimationSnapshot, previewAnimation, recordAnimationTransform, restoreAnimationSnapshot,
    type AnimationSnapshot } from '../animation/animation-state';
import { keyHasChannel, putIkKey, sampleIk } from '../animation/animation-data';
import { recordStateChange, refreshHistory } from '../controls/undo-redo/scene-history';
import { matchesPointerShortcut, matchesShortcut } from '../controls/input/shortcuts';
import { evaluateMathExpression } from '../math-expression';
import { handleExpandCollapseShortcut } from './common/expand-collapse';
import { record } from '../controls/undo-redo/undo-redo';
import { addRigArmature, addRigBone, addRigIk, addRigNull, autoRigWeights, bindRigObjects, findRigNode, moveRigNodesBeside, moveRigNull, reparentRigNode, rigBoneColors, rigData, rigDescendants,
    rigTurn, setRigWeight, unbindRigObjects, type RigArmature, type RigBone, type RigNull, type Vec3 } from '../rig/rig-data';
import { beginRigEdit, editRig, type RigEdit } from '../rig/rig-edit';
import { rigJointPreviewEnabled, setRigJointPreview } from '../rig/rig-joint-preview';
import { nullIkChain, rigIkSyncPositions } from '../rig/rig-pose';
import { isBoneMode, rigEditAction, rigOverlayMode, rigPickFilter, selectRigNode, selectRigNodes, selectedRigNode, selectedRigNodes, selectedRigTops, setBoneMode,
    setRigOverlayMode, setRigPickFilter, rigIkPreview, setRigIkPreview, type RigOverlayMode, type RigPickFilter } from '../rig/rig-view';

// lucide glyphs: person-standing (armature), bone, locate (null), chevron-down/right (as the scene panel's toggles), eye/eye-off.
const icons = { armature: String.fromCodePoint(0xE21E), bone: String.fromCodePoint(0xE358), null: String.fromCodePoint(0xE1DA),
    expanded: String.fromCodePoint(0xE06D), collapsed: String.fromCodePoint(0xE06F), shown: String.fromCodePoint(0xE0BA), hidden: String.fromCodePoint(0xE0BB) };
/** Tree rows (armatures and bones) whose children are hidden. */
const collapsed = new Set<string>();
/** Nodes a row drag carries: the selection's top nodes when the row is selected, as the scene panel drags. */
let dragged: string[] = [];
/** The IK null an IK list row drag carries. */
let draggedIk: string | undefined;
/** Row ids as shown (collapsed children left out), for Ctrl+Shift+click. */
let order: string[] = [];
const button = document.getElementById('bone-button') as HTMLButtonElement;
const panel = document.getElementById('bone-panel')!;
const header = document.getElementById('bone-panel-header')!;
panel.insertAdjacentHTML('beforeend', `<div class="bone-panel-body">
    <div class="animation-actions bone-toolbar">
        <button type="button" data-rig-add="armature" title="새 아마추어(본 1개 포함)">아마추어</button>
        <button type="button" data-rig-add="bone" title="선택한 본의 끝에 자식 본, 아마추어를 고르면 루트 본">본</button>
        <button type="button" data-rig-add="null" title="IK 타깃 등에 쓰는 Null 오브젝트 (내보내지 않음)">Null</button>
        <button type="button" data-rig-remove title="선택한 항목과 그 아래를 삭제">삭제</button>
    </div>
    <details class="bone-section" data-section="view" open><summary>보기</summary><div class="bone-section-body">
        <div class="bone-view-grid">
            <label class="bone-pick">선택 대상 <select class="pde-input" data-rig-pick title="3D 화면에서 클릭·영역 선택으로 고를 수 있는 대상">
        <option value="all">기본 (디스플레이·본)</option><option value="displays">디스플레이만</option><option value="bones">본만</option></select></label>
            <label class="bone-pick">본 표시 <select class="pde-input" data-rig-overlay title="3D 화면에 본을 그리는 방식. 가림 처리: 깊이 테스트처럼 앞에 있는 디스플레이에 가려진 부분만 잘라 내고, 그 본에 바인딩된 디스플레이와 본이 밖으로 이어지는 관절 디스플레이는 투과합니다. 선택된 본은 항상 보이고, 가려진 부분은 3D 화면에서 선택되지 않습니다.">
        <option value="all">기본 (항상 위에)</option><option value="occlusion">가림 처리</option><option value="off">끄기</option></select></label>
        </div>
        <label class="bone-pick" title="편집 모드에서 본을 굽힌 대로 관절 조각이 틈을 메운 모습을 보여 줍니다. 켜 두면 소환 명령어 내보내기에도 이 모양이 쓰이고, 프로젝트 저장에는 모델링한 모양이 그대로 남습니다.">관절 미리보기 (편집 모드) <input type="checkbox" data-rig-joint-preview></label>
    </div></details>
    <details class="bone-section" data-section="tree" open><summary>계층</summary><div class="bone-section-body">
        <input type="search" class="pde-input bone-search" placeholder="이름으로 찾기" aria-label="본·Null 이름으로 찾기">
        <div class="bone-tree" role="tree" aria-label="본 계층"></div>
    </div></details>
    <details class="bone-section" data-section="properties" open><summary>속성</summary><div class="bone-section-body">
        <fieldset class="bone-properties"></fieldset>
    </div></details>
    <details class="bone-section" data-section="ik" open><summary>IK</summary><div class="bone-section-body">
        <div class="bone-ik-list" aria-label="IK 목록"></div>
        <div class="bone-ik-add">
            <output class="bone-ik-end"></output>
            <label title="끝 본 위로 돌아가는 본 수 (허벅지·정강이면 2)">체인 길이 <input class="pde-input" type="number" min="1" step="1" value="2" data-rig-ik-chain></label>
            <label title="무릎·팔꿈치가 굽는 쪽에 폴 Null을 둡니다. 체인 가운데 관절에서 체인 길이의 절반만큼 떨어지고, 나중에 옮길 수 있습니다.">폴 <select class="pde-input" data-rig-ik-pole>
                <option value="1">+Z 쪽</option><option value="-1">−Z 쪽</option><option value="0">만들지 않음</option></select></label>
            <button type="button" data-rig-ik-add title="선택한 본의 원점(관절)이 따라갈 IK Null을 그 자리에 만들고(맨 위 계층이라 체인 위 본이 움직여도 제자리), 폴 Null도 함께 만든 뒤 IK Null을 선택합니다.">IK 추가</button>
        </div>
        <label class="bone-pick" title="편집 모드에서 IK 체인이 IK Null에 닿은 자세를 본과 바인딩된 디스플레이(관절 포함)에 애니메이션 모드처럼 보여 줍니다. 켜 두면 소환 명령어 내보내기에도 이 자세가 쓰이고, 프로젝트 저장에는 모델링한 자세가 그대로 남습니다.">IK 미리보기 (편집 모드) <input type="checkbox" data-rig-ik-preview></label>
    </div></details>
    <details class="bone-section" data-section="binding" open><summary>바인딩</summary><div class="bone-section-body bone-binding">
        <div class="animation-actions">
            <button type="button" data-rig-bind title="선택한 디스플레이(그룹 안 포함)를 선택한 아마추어에 연결하고 가장 가까운 본에 가중치 1">선택 디스플레이 연결</button>
            <button type="button" data-rig-auto title="선택한 디스플레이(그룹 안 포함)를 가장 가까운 본에 연결합니다. 관절의 한 단면을 나란히 채우는 조각에는 같은 가중치를 주고, 여러 겹이면 부모 본 쪽부터 겹마다 가중치를 고르게 나눕니다.">자동 가중치</button>
            <button type="button" data-rig-unbind>연결 해제</button>
        </div>
        <div class="bone-weights" aria-label="선택 디스플레이의 본별 가중치"></div>
        <output class="bone-binding-info"></output>
    </div></details>
    <p class="bone-panel-hint"></p></div>`);
const tree = panel.querySelector<HTMLElement>('.bone-tree')!, properties = panel.querySelector<HTMLFieldSetElement>('.bone-properties')!;
const info = panel.querySelector<HTMLOutputElement>('.bone-binding-info')!, hint = panel.querySelector<HTMLElement>('.bone-panel-hint')!;
const weightsBox = panel.querySelector<HTMLElement>('.bone-weights')!;
const search = panel.querySelector<HTMLInputElement>('.bone-search')!, ikList = panel.querySelector<HTMLElement>('.bone-ik-list')!;
const ikAdd = panel.querySelector<HTMLElement>('.bone-ik-add')!, ikEnd = panel.querySelector<HTMLOutputElement>('.bone-ik-end')!;
const ikChain = panel.querySelector<HTMLInputElement>('[data-rig-ik-chain]')!, ikPole = panel.querySelector<HTMLSelectElement>('[data-rig-ik-pole]')!;
const ikAddButton = panel.querySelector<HTMLButtonElement>('[data-rig-ik-add]')!;
const summaryOf = (section: string) => panel.querySelector<HTMLElement>(`[data-section="${section}"] > summary`)!;
// Which sections are folded stays across sessions.
const sectionsKey = 'pde:bone-panel-sections';
const sections: Record<string, boolean> = (() => { try { return JSON.parse(localStorage.getItem(sectionsKey) ?? '{}') ?? {}; } catch { return {}; } })();
panel.querySelectorAll<HTMLDetailsElement>('details[data-section]').forEach(section => {
    const key = section.dataset.section!;
    if (typeof sections[key] === 'boolean') section.open = sections[key];
    section.ontoggle = () => { sections[key] = section.open; localStorage.setItem(sectionsKey, JSON.stringify(sections)); };
});
search.oninput = () => renderTree();
const pickSelect = panel.querySelector<HTMLSelectElement>('[data-rig-pick]')!;
pickSelect.value = rigPickFilter();
pickSelect.onchange = () => setRigPickFilter(pickSelect.value as RigPickFilter);
const overlaySelect = panel.querySelector<HTMLSelectElement>('[data-rig-overlay]')!;
overlaySelect.value = rigOverlayMode();
overlaySelect.onchange = () => setRigOverlayMode(overlaySelect.value as RigOverlayMode);
const jointPreview = panel.querySelector<HTMLInputElement>('[data-rig-joint-preview]')!;
jointPreview.checked = rigJointPreviewEnabled();
jointPreview.onchange = () => setRigJointPreview(jointPreview.checked);
const ikPreview = panel.querySelector<HTMLInputElement>('[data-rig-ik-preview]')!;
ikPreview.checked = rigIkPreview();
ikPreview.onchange = () => setRigIkPreview(ikPreview.checked);
const report = (error: unknown) => window.alert(error instanceof Error ? error.message : String(error));
const animating = () => animationSession(root).enabled;

/** Rig edits belong to edit mode, as in Blockbench; in animation mode the gizmo records keys instead (the controls are disabled there). */
function edit(action: () => void): void {
    if (animating()) return;
    try { editRig(root, action); } catch (error) { report(error); }
}

/** Selected displays, including those inside selected groups. */
function selectedDisplays(): string[] {
    const groups = root.userData.groups as Map<string, GroupData> | undefined, objectToGroup = root.userData.objectToGroup as Map<string, string> | undefined;
    const result = new Set(currentSelection.objects);
    if (currentSelection.groups.size) for (const id of (root.userData.objectUuidToInstance as Map<string, unknown> | undefined)?.keys() ?? []) {
        for (let group = objectToGroup?.get(id); group; group = groups?.get(group)?.parent ?? undefined) {
            if (currentSelection.groups.has(group)) { result.add(id); break; }
        }
    }
    return [...result];
}

const activeArmature = (): RigArmature | undefined => {
    const id = selectedRigNode();
    return id ? findRigNode(root, id)?.armature : rigData(root).armatures[0];
};

panel.querySelectorAll<HTMLButtonElement>('[data-rig-add]').forEach(control => control.onclick = () => edit(() => {
    const kind = control.dataset.rigAdd, found = selectedRigNode() ? findRigNode(root, selectedRigNode()!) : undefined;
    if (kind === 'armature') { selectRigNode(addRigArmature(root).bones[0].id); return; }
    const armature = found?.armature ?? rigData(root).armatures[0]!;
    const parent = found?.bone?.id ?? found?.null?.parent ?? null;
    selectRigNode((kind === 'bone' ? addRigBone(root, armature.id, parent) : addRigNull(root, armature.id, parent)).id);
}));
ikAddButton.onclick = () => edit(() => {
    selectRigNode(addRigIk(root, selectedRigNode()!, Math.max(1, Math.round(ikChain.valueAsNumber) || 1), Number(ikPole.value)).id);
});
panel.querySelector<HTMLButtonElement>('[data-rig-remove]')!.onclick = () => rigEditAction('deleteSelection');
panel.querySelector<HTMLButtonElement>('[data-rig-bind]')!.onclick = () => edit(() => {
    bindRigObjects(root, activeArmature()!.id, selectedDisplays());
});
panel.querySelector<HTMLButtonElement>('[data-rig-unbind]')!.onclick = () => edit(() => {
    unbindRigObjects(root, selectedDisplays());
});
panel.querySelector<HTMLButtonElement>('[data-rig-auto]')!.onclick = () => edit(() => {
    autoRigWeights(root, activeArmature()!.id, selectedDisplays());
});

/** A bone or null may move under a bone of its armature, to the armature's top, or beside a bone or null, but never under itself. */
function canDrop(source: string | undefined, target: string, beside: boolean): boolean {
    const from = source ? findRigNode(root, source) : undefined, to = findRigNode(root, target);
    if (!source || !from || !(from.bone || from.null) || !to || to.armature !== from.armature || source === target) return false;
    if (beside ? !(to.bone || to.null) : to.null) return false;
    return !rigDescendants(from.armature, source).some(child => child.id === target);
}

/** As the scene panel: the top or bottom quarter of a bone row (half of a null row) drops beside it, the rest into it; undefined: refused. */
function dropPlace(event: DragEvent, id: string): 'before' | 'after' | 'inside' | undefined {
    const to = findRigNode(root, id), box = (event.currentTarget as HTMLElement).getBoundingClientRect(), at = (event.clientY - box.top) / box.height;
    const place = to?.null ? (at < 0.5 ? 'before' : 'after') : !to?.bone ? 'inside' : at < 0.25 ? 'before' : at > 0.75 ? 'after' : 'inside';
    return dragged.length > 0 && dragged.every(source => canDrop(source, id, place !== 'inside')) ? place : undefined;
}

const rigEntry = (id: string) => { const found = findRigNode(root, id); return found && (found.bone ?? found.null ?? found.armature); };

/** The eye: hides a node and what is under it in the viewport; one undo step, as a scene item's eye. */
function toggleHidden(id: string): void {
    const apply = (hidden: boolean) => {
        const node = rigEntry(id);
        if (!node) return;
        if (hidden) node.hidden = true; else delete node.hidden;
        renderTree();
    };
    const next = !rigEntry(id)?.hidden;
    apply(next);
    record({ undo: () => apply(!next), redo: () => apply(next) });
}

/** As the scene panel: Shift or Ctrl toggles a row, Ctrl+Shift adds the rows from the primary to it, and the primary stays first. */
function clickRow(event: MouseEvent, id: string): void {
    const additive = matchesPointerShortcut(event, 'multiSelect'), box = matchesPointerShortcut(event, 'boxSelect');
    const from = order.indexOf(selectedRigNode() ?? ''), to = order.indexOf(id);
    if (additive && box && from >= 0 && to >= 0 && from !== to) {
        selectRigNodes([order[from], ...selectedRigNodes(), ...order.slice(Math.min(from, to), Math.max(from, to) + 1)]);
    } else selectRigNode(id, additive || box);
}

function row(label: string, icon: string, id: string, depth: number, hasChildren: boolean, badge?: { text: string; title: string; off?: boolean }): HTMLElement {
    const element = document.createElement('div'), name = document.createElement('button');
    element.className = 'bone-tree-row';
    element.dataset.rigId = id;
    element.setAttribute('role', 'treeitem');
    element.setAttribute('aria-level', String(depth + 1));
    element.setAttribute('aria-selected', String(selectedRigNodes().includes(id)));
    element.style.paddingLeft = `${2 + depth * 14}px`;
    const toggle = document.createElement(hasChildren ? 'button' : 'span');
    toggle.className = 'bone-tree-toggle';
    if (toggle instanceof HTMLButtonElement) {
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', String(!collapsed.has(id)));
        toggle.setAttribute('aria-label', collapsed.has(id) ? '펼치기' : '접기');
        toggle.append(Object.assign(document.createElement('span'), { className: 'lucide-icon', textContent: collapsed.has(id) ? icons.collapsed : icons.expanded }));
        toggle.onclick = () => { if (!collapsed.delete(id)) collapsed.add(id); renderTree(); };
    }
    name.type = 'button';
    name.className = 'bone-tree-name';
    const symbol = document.createElement('span');
    symbol.className = 'lucide-icon'; symbol.setAttribute('aria-hidden', 'true'); symbol.textContent = icon;
    name.append(symbol, document.createTextNode(label));
    name.onclick = event => clickRow(event, id);
    name.ondblclick = () => { selectRigNode(id); beginRename(); };
    const hidden = !!rigEntry(id)?.hidden, eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'animation-visibility lucide-icon';
    eye.textContent = hidden ? icons.hidden : icons.shown;
    eye.title = `${label}: ${hidden ? '보이기' : '숨기기'}`;
    eye.setAttribute('aria-label', eye.title);
    eye.setAttribute('aria-pressed', String(!hidden));
    eye.onclick = () => toggleHidden(id);
    element.append(toggle, name);
    if (badge) {
        const tag = Object.assign(document.createElement('span'), { className: 'bone-tree-badge', textContent: badge.text, title: badge.title });
        if (badge.off) tag.dataset.off = '';
        element.append(tag);
    }
    element.append(eye);
    // Dragging bones or nulls onto a bone makes them its children, onto their armature top bones, beside a row its siblings there; they stay where they are.
    const node = findRigNode(root, id);
    element.draggable = !!(node?.bone || node?.null) && !animating();
    element.ondragstart = event => { dragged = selectedRigNodes().includes(id) ? selectedRigTops() : [id]; event.dataTransfer?.setData('text/plain', id); };
    element.ondragend = () => { dragged = []; tree.querySelector('[data-drop]')?.removeAttribute('data-drop'); };
    element.ondragover = event => {
        const place = dropPlace(event, id);
        if (!place) { delete element.dataset.drop; return; }
        event.preventDefault();
        event.stopPropagation();
        element.dataset.drop = place;
    };
    element.ondragleave = event => { if (!element.contains(event.relatedTarget as Node | null)) delete element.dataset.drop; };
    element.ondrop = event => {
        event.preventDefault();
        event.stopPropagation();
        const sources = dragged, place = dropPlace(event, id);
        delete element.dataset.drop;
        if (!place) return;
        const target = findRigNode(root, id)!;
        edit(() => {
            if (place !== 'inside') moveRigNodesBeside(target.armature, sources, id, place === 'after');
            else for (const source of sources) reparentRigNode(target.armature, source, target.bone ? id : null);
        });
    };
    return element;
}

/** The search box keeps the rows whose name has its text, with the rows above them, unfolded. */
function renderTree(): void {
    const rows: HTMLElement[] = [], query = search.value.trim().toLowerCase();
    for (const armature of rigData(root).armatures) {
        const nodes = [...armature.bones, ...armature.nulls], shown = query ? new Set<string>() : undefined;
        if (shown) for (const node of nodes) if (node.name.toLowerCase().includes(query)) {
            for (let at: string | null = node.id; at && !shown.has(at); at = nodes.find(entry => entry.id === at)?.parent ?? null) shown.add(at);
        }
        if (shown && !shown.size && !armature.name.toLowerCase().includes(query)) continue;
        const open = (id: string) => !!shown || !collapsed.has(id), keep = (node: RigBone | RigNull) => !shown || shown.has(node.id);
        const poles = new Set(armature.nulls.map(point => point.ikPole));
        const badge = (point: RigNull) => point.ikTarget && point.ikSource ? { text: 'IK', title: point.ikOff ? 'IK 꺼짐' : 'IK Null', off: !!point.ikOff }
            : poles.has(point.id) ? { text: '폴', title: '폴 Null (무릎·팔꿈치 방향)' } : undefined;
        rows.push(row(armature.name, icons.armature, armature.id, 0, nodes.length > 0));
        const visit = (parent: string | null, depth: number) => {
            for (const bone of armature.bones.filter(entry => entry.parent === parent && keep(entry))) {
                rows.push(row(bone.name, icons.bone, bone.id, depth, nodes.some(entry => entry.parent === bone.id)));
                if (open(bone.id)) visit(bone.id, depth + 1);
            }
            for (const point of armature.nulls.filter(entry => entry.parent === parent && keep(entry))) rows.push(row(point.name, icons.null, point.id, depth, false, badge(point)));
        };
        if (open(armature.id)) visit(null, 1);
    }
    tree.replaceChildren(...rows);
    order = rows.map(element => element.dataset.rigId!);
    if (!rows.length) tree.textContent = query ? '찾는 이름이 없습니다.' : '아마추어가 없습니다.';
}

/** A node picked in the viewport unfolds the rows above it and scrolls into view. */
function revealSelection(): void {
    const id = selectedRigNode(), found = id ? findRigNode(root, id) : undefined, node = found?.bone ?? found?.null;
    if (!found || !node) return;
    collapsed.delete(found.armature.id);
    for (let at = node.parent; at; at = found.armature.bones.find(bone => bone.id === at)?.parent ?? null) collapsed.delete(at);
    requestAnimationFrame(() => tree.querySelector(`[data-rig-id="${CSS.escape(id!)}"]`)?.scrollIntoView({ block: 'nearest' }));
}

/** F2 or a double click: the selected node's name field (a single pick has one). */
function beginRename(): void {
    const input = properties.querySelector<HTMLInputElement>('[data-rig-name] input');
    input?.focus();
    input?.select();
}

/**
 * A text field like the object properties: numbers take expressions and step by 1 with the arrow keys. One undo step per focus,
 * however many changes it gets; bound displays follow each change live.
 */
function field(label: string, value: string | number | undefined, apply: (value: string) => void, type = 'number'): HTMLLabelElement {
    const element = document.createElement('label'), input = document.createElement('input');
    element.textContent = label;
    input.className = 'pde-input'; input.type = 'text'; input.value = value === undefined ? '' : String(value);
    // undefined: the selected nodes differ here, as the weight table shows it.
    if (value === undefined) input.placeholder = '여러 값';
    if (type === 'number') input.title = '수식 입력 가능: +, -, *, /, 괄호, pi, sin/cos/tan(라디안) · ↑↓로 1씩 증감 (Enter로 적용)';
    let session: RigEdit | undefined, last = input.value;
    const run = (text: string) => {
        if (animating()) return;
        session ??= beginRigEdit(root);
        // The apply functions check before they change anything, so a refused value leaves the rig as it was.
        try { apply(text); last = text; } catch (error) { input.value = last; report(error); return; }
        session.follow();
    };
    const read = () => { const next = evaluateMathExpression(input.value); return next !== null && Number.isFinite(next) ? next : null; };
    input.onchange = () => {
        if (type !== 'number') { run(input.value); return; }
        const next = read();
        if (next === null) { input.value = last; report('숫자나 수식을 입력해 주세요.'); return; }
        input.value = String(Number(next.toFixed(6)));
        run(input.value);
    };
    input.onkeydown = event => {
        if (event.key === 'Enter') { event.preventDefault(); input.blur(); return; }
        if (type !== 'number' || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
        event.preventDefault();
        const next = read();
        if (next === null) return;
        input.value = String(Number((next + (event.key === 'ArrowUp' ? 1 : -1)).toFixed(6)));
        run(input.value);
    };
    input.onblur = () => { const ended = session; session = undefined; ended?.commit(); };
    element.append(input);
    return element;
}

const shared = (values: number[]) => values.every(value => value === values[0]) ? Number(values[0].toFixed(6)) : undefined;

/** X, Y and Z of the selected nodes' vectors; a typed axis is set on all of them. */
function vectorFields(label: string, values: Vec3[], set: (axis: number, value: number) => void): HTMLElement {
    const element = document.createElement('div');
    element.className = 'bone-vector';
    element.append(Object.assign(document.createElement('span'), { textContent: label }),
        ...['X', 'Y', 'Z'].map((axis, index) => field(axis, shared(values.map(value => value[index])), text => set(index, Number(text)))));
    return element;
}

function choice(label: string, value: string | undefined, options: { id: string; name: string }[], apply: (id: string | undefined) => void): HTMLLabelElement {
    const element = document.createElement('label'), select = document.createElement('select');
    element.textContent = label;
    select.className = 'pde-input';
    select.append(new Option('없음', ''), ...options.map(option => new Option(option.name, option.id)));
    select.value = value ?? '';
    select.onchange = () => edit(() => apply(select.value || undefined));
    element.append(select);
    return element;
}

/**
 * The primary's fields. With more bones (or nulls) selected, the fields of the primary's kind edit all of them and show "여러 값" where
 * they differ, as the weight table does; the name and IK links belong to a single pick.
 */
function renderProperties(): void {
    const id = selectedRigNode(), found = id ? findRigNode(root, id) : undefined;
    properties.disabled = animating();
    summaryOf('properties').textContent = found ? `속성 · ${(found.bone ?? found.null ?? found.armature).name}${selectedRigNodes().length > 1 ? ` 외 ${selectedRigNodes().length - 1}개` : ''}` : '속성';
    if (!found) { properties.replaceChildren(Object.assign(document.createElement('p'), { className: 'bone-panel-hint', textContent: '목록이나 3D 화면에서 본·Null을 선택하세요.' })); return; }
    const picked = selectedRigNodes().flatMap(other => findRigNode(root, other) ?? []);
    const bones = found.bone ? picked.flatMap(entry => entry.bone ? [{ armature: entry.armature, bone: entry.bone }] : []) : [];
    const nulls = found.null ? picked.flatMap(entry => entry.null ?? []) : [];
    const node: RigArmature | RigBone | RigNull = found.bone ?? found.null ?? found.armature;
    const children: HTMLElement[] = [];
    if (bones.length < 2 && nulls.length < 2) {
        const name = field('이름', node.name, text => {
            if (!text.trim() || text.length > 120) throw new Error('이름은 1~120자여야 합니다.');
            node.name = text.trim();
        }, 'text');
        name.dataset.rigName = '';
        children.push(name);
    }
    if (bones.length) {
        // Parents first: a selected child, carried by its parent's move, then lands on the typed origin too.
        const depth = ({ armature, bone }: typeof bones[number]) => {
            let count = 0;
            for (let parent = bone.parent; parent; parent = armature.bones.find(entry => entry.id === parent)?.parent ?? null) count++;
            return count;
        };
        bones.sort((a, b) => depth(a) - depth(b));
        const sizes = (key: 'length' | 'width', label: string, message: string) => field(label, shared(bones.map(entry => entry.bone[key])), text => {
            if (Number(text) < 0) throw new Error(message);
            for (const { bone } of bones) bone[key] = Number(text);
        });
        children.push(vectorFields('원점', bones.map(entry => entry.bone.origin), (axis, value) => {
            for (const { armature, bone } of bones) {
                const delta = value - bone.origin[axis];
                bone.origin[axis] = value;
                // Children keep their offsets, as when the bone is moved with the gizmo.
                for (const child of rigDescendants(armature, bone.id)) ('origin' in child ? child.origin : child.position)[axis] += delta;
            }
        }), vectorFields('회전', bones.map(entry => entry.bone.rotation), (axis, value) => { for (const { bone } of bones) bone.rotation[axis] = value; }),
        sizes('length', '길이', '길이는 0 이상이어야 합니다.'), sizes('width', '폭', '폭은 0 이상이어야 합니다.'));
        const flag = (label: string, title: string, on: (bone: RigBone) => boolean, set: (bone: RigBone, on: boolean) => void) => {
            const toggle = document.createElement('label'), box = document.createElement('input');
            toggle.textContent = label;
            toggle.title = title;
            box.type = 'checkbox'; box.checked = bones.every(entry => on(entry.bone));
            box.indeterminate = !box.checked && bones.some(entry => on(entry.bone));
            box.onchange = () => edit(() => { for (const { bone } of bones) set(bone, box.checked); });
            toggle.append(box);
            return toggle;
        };
        children.push(flag('관절', '이 본과 부모 본(또는 반대쪽을 향한 형제 본, 예: 몸통과 골반)에만 가중치가 나뉜 디스플레이를 관절 조각으로: 굽힌 만큼 비스듬히 늘어나(시어) 위팔이 끝나는 바깥 모서리와 아래팔이 시작하는 바깥 모서리를 이어 굽은 틈을 메웁니다. 가중치 비율이 다른 관절 조각을 같은 자리에 여러 장 두면 굽힘을 나눠 맡아 둥글어집니다. 조각은 이 본의 원점(관절)을 가운데로 둔 얇은 판으로, 이 본의 회전이 0(부모와 일직선)일 때 모양으로 모델링하세요.',
            bone => !!bone.joint, (bone, on) => { if (on) bone.joint ??= { start: 15, end: 45 }; else delete bone.joint; }),
        flag('자식 본은 따라오지 않음', '켜면 애니메이션에서 이 본을 움직일 때 바로 밑 자식 본들에 연결된 디스플레이(예: 몸통 조각)만 따라오고, 자식 본과 그 아래 본(팔·머리·다리 등)은 제자리에 있습니다. 자식 본을 움직이면 그 아래 본은 평소처럼 따라옵니다. 이미 키가 있는 자식 본은 켜고 끌 때 자세가 바뀔 수 있습니다.',
            bone => !!bone.piecesOnly, (bone, on) => { if (on) bone.piecesOnly = true; else delete bone.piecesOnly; }));
    }
    if (nulls.length) {
        children.push(vectorFields('위치', nulls.map(point => point.position), (axis, value) => { for (const point of nulls) point.position[axis] = value; }),
            vectorFields('회전', nulls.map(point => point.rotation ?? [0, 0, 0]), (axis, value) => { for (const point of nulls) (point.rotation ??= [0, 0, 0])[axis] = value; }),
            field('크기', shared(nulls.map(point => point.size ?? 1)), text => {
                if (Number(text) < 0) throw new Error('크기는 0 이상이어야 합니다.');
                for (const point of nulls) point.size = Number(text);
            }));
        const solving = nulls.filter(point => point.ikTarget && point.ikSource);
        // In animation mode the IK list's switches key the current tick instead (renderIk).
        if (solving.length && !animating()) {
            const toggle = document.createElement('label'), box = document.createElement('input');
            toggle.textContent = 'IK 사용';
            toggle.title = '끄면 이 IK만 풀지 않습니다(애니메이션 미리보기, 데이터팩 내보내기, IK 미리보기 모두). 체인은 본에 넣은 키대로 움직이고, IK 설정은 그대로 남습니다.';
            box.type = 'checkbox'; box.checked = solving.every(point => !point.ikOff);
            box.indeterminate = !box.checked && solving.some(point => !point.ikOff);
            box.onchange = () => edit(() => { for (const point of solving) if (box.checked) delete point.ikOff; else point.ikOff = true; });
            toggle.append(box);
            children.push(toggle);
        }
        if (nulls.length === 1) {
            const point = nulls[0], bones = found.armature.bones;
            const set = (key: 'ikTarget' | 'ikSource' | 'ikPole', value: string | undefined) => { if (value) point[key] = value; else delete point[key]; };
            children.push(choice('IK 타깃 (체인 끝 본)', point.ikTarget, bones, value => set('ikTarget', value)),
                choice('IK 소스 (체인 시작 본)', point.ikSource, bones, value => set('ikSource', value)),
                choice('폴 (무릎·팔꿈치 방향)', point.ikPole, found.armature.nulls.filter(entry => entry !== point), value => set('ikPole', value)));
        }
    }
    properties.replaceChildren(...children);
}

/** An IK null's switch: its own setting in edit mode, as it stands at the current tick in animation mode. */
function ikOn(point: RigNull): boolean {
    const data = animating() ? animationData(root) : undefined;
    return (data && sampleIk(data.tracks.find(track => track.id === point.id)?.keys ?? [], animationSession(root).tick)) ?? !point.ikOff;
}

/** Animation mode: keys the IK on or off at the current tick (held until the next IK key; off fades into the chain's next bone key), keying the null where it stands. */
function keyIk(point: RigNull, on: boolean): void {
    const before = captureAnimationSnapshot(root), session = animationSession(root), base = session.local.get(point.id);
    if (!before || !session.enabled || !base) return;
    // Without a move and turn key here the null would run from its previous key, so a later edit would change the ticks before this switch.
    const key = animationData(root)?.tracks.find(entry => entry.id === point.id)?.keys.find(key => key.tick === session.tick);
    const missing = (['translation', 'rotation'] as const).filter(channel => !key || !keyHasChannel(key, channel));
    if (missing.length) recordAnimationTransform(root, before, [point.id], missing);
    const data = animationData(root)!;
    let track = data.tracks.find(entry => entry.id === point.id);
    if (!track) data.tracks.push(track = { type: 'null', id: point.id, keys: [] });
    putIkKey(track, session.tick, on, base.matrix);
    commitAnimationEdit(before);
}

/** An IK null as shown but not turned by itself, which leaves its end bone as the bones' keys pose it. */
function unturnedNull(before: AnimationSnapshot, point: RigNull): Matrix4 {
    const { matrix, parent } = before.pose.get(point.id)!, value = new Matrix4().fromArray(before.local.get(point.id)!.matrix).multiply(rigTurn(point.rotation).invert());
    if (parent) value.premultiply(new Matrix4().fromArray(before.pose.get(parent)!.matrix));
    return value.setPosition(matrix[12], matrix[13], matrix[14]);
}

/**
 * Animation mode: keys the IK null on its end bone's joint and the pole on the chain's bend, as the bones stand at this tick without that IK,
 * so switching it on (before or after) keeps the pose and the chain can be moved on from there with the null.
 */
function syncIk(point: RigNull): void {
    const before = captureAnimationSnapshot(root), session = animationSession(root);
    if (!before || !session.enabled) return;
    const places = rigIkSyncPositions(animationPoseAt(root, session.tick, withoutIk(point)), point);
    if (!places.size) return;
    // Bones and nulls are keyed from their shown pose, as a gizmo move keys them.
    const posed: Map<string, number[]> = root.userData.rigPose ??= new Map();
    for (const [id, at] of places) posed.set(id, (id === point.id ? unturnedNull(before, point) : new Matrix4().fromArray(before.pose.get(id)!.matrix)).setPosition(at).toArray());
    recordAnimationTransform(root, before, places.keys(), ['translation', 'rotation']);
    commitAnimationEdit(before);
}

/**
 * Animation mode: keys the chain's bone rotations as the IK solves them at this tick, so switching it off (before or after) keeps the pose
 * and the chain can be posed on from there by its bones.
 */
function bakeIk(point: RigNull): void {
    const before = captureAnimationSnapshot(root), session = animationSession(root);
    if (!before || !session.enabled) return;
    const free = animationPoseAt(root, session.tick, withoutIk(point)), chain = nullIkChain(free, point);
    if (!chain) return;
    // Recorded as if the chain had moved from where its keys alone put it, the IK's turn lands in the bones' keys (and only theirs).
    const keyed: AnimationSnapshot = { ...before, pose: new Map(before.pose) };
    for (const id of chain) keyed.pose.set(id, free.get(id)!);
    // The end bone's key takes over the null's own turn, or it would turn twice while the IK stays on.
    (root.userData.rigPose as Map<string, number[]>).set(point.id, unturnedNull(before, point).toArray());
    recordAnimationTransform(root, keyed, [], ['rotation']);
    commitAnimationEdit(before);
}

/** The rig with this IK left out, so its chain stands as its bone keys pose it (weights dropped: only bones and nulls are read). */
const withoutIk = (point: RigNull) => ({ armatures: rigData(root).armatures.map(armature => ({ ...armature, weights: {},
    nulls: armature.nulls.map(entry => entry === point ? { ...entry, ikTarget: undefined } : entry) })) });

/** Shows and records an animation edit made since `before` as one undo step. */
function commitAnimationEdit(before: AnimationSnapshot): void {
    previewAnimation(root);
    const notify = () => window.dispatchEvent(new Event('pde:animation-changed'));
    recordStateChange({ before, after: captureAnimationSnapshot(root)!, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); notify(); } });
    notify();
}

/** Every IK of the rig: the switch, the IK null (selecting it puts the gizmo on it) with its chain, its pole and, in animation mode, the pose sync. */
function renderIk(): void {
    const entries = rigData(root).armatures.flatMap(armature => armature.nulls.filter(point => point.ikTarget && point.ikSource).map(point => ({ armature, point })));
    summaryOf('ik').textContent = entries.length ? `IK (${entries.length})` : 'IK';
    ikList.replaceChildren(...entries.map(({ armature, point }) => {
        const name = (id?: string) => [...armature.bones, ...armature.nulls].find(node => node.id === id)?.name ?? '?';
        const row = document.createElement('div'), box = document.createElement('input'), pick = document.createElement('button'), chain = document.createElement('span');
        row.className = 'bone-ik-row';
        row.setAttribute('aria-selected', String(selectedRigNodes().includes(point.id)));
        box.type = 'checkbox'; box.dataset.rigId = point.id; box.checked = ikOn(point);
        box.title = animating() ? '현재 틱에 IK 켜기/끄기 키 (다음 IK 키까지 유지, 끄면 체인 본의 다음 키까지 부드럽게 넘어감)' : 'IK 사용';
        box.setAttribute('aria-label', `${point.name}: ${box.title}`);
        box.onchange = () => animating() ? keyIk(point, box.checked) : edit(() => { if (box.checked) delete point.ikOff; else point.ikOff = true; });
        pick.type = 'button'; pick.className = 'bone-ik-name'; pick.textContent = point.name; pick.title = 'IK Null 선택';
        pick.onclick = event => clickRow(event, point.id);
        chain.className = 'bone-ik-chain'; chain.textContent = `${name(point.ikSource)} → ${name(point.ikTarget)}`;
        row.append(box, pick);
        if (point.ikPole) {
            const pole = document.createElement('button');
            Object.assign(pole, { type: 'button', textContent: '폴', title: `폴 선택: ${name(point.ikPole)}` });
            pole.onclick = () => selectRigNode(point.ikPole!);
            row.append(pole);
        }
        row.append(chain);
        if (animating()) {
            const buttons = document.createElement('span'), sync = document.createElement('button'), bake = document.createElement('button');
            buttons.className = 'bone-ik-sync';
            Object.assign(sync, { type: 'button', textContent: '동기화',
                title: '현재 틱에서 이 IK 없이 본 키대로 선 자세에 맞춰 IK Null(끝 본 관절)과 폴(굽는 쪽)을 옮겨 키를 넣습니다. IK를 켜도 자세가 그대로라 이어서 IK Null로 조작할 수 있습니다.' });
            sync.onclick = () => syncIk(point);
            Object.assign(bake, { type: 'button', textContent: '현재 자세 동기화',
                title: '현재 틱에서 IK가 만든 자세대로 체인 본에 회전 키를 넣습니다. IK를 꺼도 자세가 그대로라 이어서 본으로 조작할 수 있습니다.' });
            bake.onclick = () => bakeIk(point);
            buttons.append(sync, bake);
            row.append(buttons);
        }
        // Edit mode: dropped on the upper or lower half of another IK of its armature, it goes before or after it; IKs solve top to bottom.
        const place = (event: DragEvent) => !draggedIk || draggedIk === point.id || !armature.nulls.some(entry => entry.id === draggedIk) ? undefined
            : event.clientY - row.getBoundingClientRect().top < row.offsetHeight / 2 ? 'before' : 'after';
        row.draggable = !animating();
        row.ondragstart = event => { draggedIk = point.id; event.dataTransfer?.setData('text/plain', point.id); };
        row.ondragend = () => { draggedIk = undefined; ikList.querySelector('[data-drop]')?.removeAttribute('data-drop'); };
        row.ondragover = event => {
            const at = place(event);
            if (!at) { delete row.dataset.drop; return; }
            event.preventDefault();
            row.dataset.drop = at;
        };
        row.ondragleave = event => { if (!row.contains(event.relatedTarget as Node | null)) delete row.dataset.drop; };
        row.ondrop = event => {
            event.preventDefault();
            const at = place(event), source = draggedIk;
            delete row.dataset.drop;
            if (at && source) edit(() => moveRigNull(armature, source, point.id, at === 'after'));
        };
        return row;
    }));
    if (!entries.length) ikList.textContent = 'IK가 없습니다.';
}

/** Edit mode: IK from the selected bone (the chain's end) up. */
function renderIkAdd(): void {
    const found = selectedRigNode() ? findRigNode(root, selectedRigNode()!) : undefined, bone = found?.bone;
    let above = 0;
    for (let at = bone?.parent; at; at = found!.armature.bones.find(entry => entry.id === at)?.parent ?? null) above++;
    const taken = !!bone && found!.armature.nulls.some(point => point.ikTarget === bone.id);
    ikAdd.hidden = animating();
    ikEnd.value = !bone ? '끝 본(손·발 등)을 선택하면 그 본까지의 IK를 만듭니다.' : !above ? `${bone.name}: 부모 본이 없어 IK 끝 본이 될 수 없습니다.`
        : taken ? `${bone.name}: 이미 IK가 있습니다.` : `끝 본: ${bone.name}`;
    ikChain.max = String(Math.max(1, above));
    ikAddButton.disabled = animating() || !bone || !above || taken;
}
// The switches follow the playhead without rebuilding the list, so a click during playback is not lost.
for (const name of ['pde:animation-preview', 'pde:animation-changed']) window.addEventListener(name, () => {
    if (!panel.hidden) ikList.querySelectorAll<HTMLInputElement>('input[data-rig-id]').forEach(box => {
        const point = findRigNode(root, box.dataset.rigId!)?.null;
        if (point) box.checked = ikOn(point);
    });
});

function renderBinding(): void {
    const armature = activeArmature(), ids = selectedDisplays();
    const bound = armature ? Object.keys(armature.weights).length : 0, chosen = armature ? ids.filter(id => armature.weights[id]).length : 0;
    const lines = [armature ? `${armature.name}: 디스플레이 ${bound}개 연결` : '아마추어 없음'];
    if (ids.length) lines.push(`선택 디스플레이 ${ids.length}개 중 ${chosen}개 연결`);
    info.value = lines.join(' · ');
}

/**
 * The selected displays' weights, one row per bone any of them has: editing a value sets it on all of them (0 or × removes it), a row
 * shows "여러 값" where they differ and, when all have the same weights, the share each bone gets once weights are normalized.
 */
function renderWeights(): void {
    const armature = activeArmature(), ids = armature ? selectedDisplays().filter(id => armature.weights[id]) : [];
    if (!armature || !ids.length) { weightsBox.replaceChildren(); return; }
    const used = armature.bones.filter(bone => ids.some(id => armature.weights[id][bone.id] > 0));
    const first = JSON.stringify(armature.weights[ids[0]]), alike = ids.every(id => JSON.stringify(armature.weights[id]) === first);
    const sum = alike ? Object.values(armature.weights[ids[0]]).reduce((total, weight) => total + weight, 0) : 0;
    const rows = used.map(bone => {
        const values = ids.map(id => armature.weights[id][bone.id] ?? 0), same = values.every(value => value === values[0]);
        const row = document.createElement('div'), swatch = document.createElement('span'), name = document.createElement('span');
        const input = document.createElement('input'), share = document.createElement('span'), remove = document.createElement('button');
        row.className = 'bone-weight';
        swatch.className = 'bone-weight-swatch';
        swatch.style.background = `#${rigBoneColors[bone.color % rigBoneColors.length].toString(16).padStart(6, '0')}`;
        name.className = 'bone-weight-name'; name.textContent = bone.name; name.title = bone.name;
        Object.assign(input, { className: 'pde-input', type: 'number', min: '0', max: '1', step: '0.05', disabled: animating(),
            value: same ? String(values[0]) : '', placeholder: same ? '' : '여러 값', title: '0~1, Enter로 적용 (0은 지우기)' });
        input.setAttribute('aria-label', `${bone.name} 가중치`);
        input.onchange = () => edit(() => setRigWeight(root, bone.id, ids, input.valueAsNumber));
        share.textContent = sum && same ? `${Math.round(values[0] / sum * 100)}%` : '';
        Object.assign(remove, { type: 'button', textContent: '×', title: `${bone.name} 가중치 지우기`, disabled: animating() });
        remove.onclick = () => edit(() => setRigWeight(root, bone.id, ids, 0));
        row.append(swatch, name, input, share, remove);
        return row;
    });
    const add = document.createElement('select');
    Object.assign(add, { className: 'pde-input', disabled: animating(), title: '고른 본에 가중치 1을 더합니다' });
    add.append(new Option('본 추가…', ''), ...armature.bones.filter(bone => !used.includes(bone)).map(bone => new Option(bone.name, bone.id)));
    add.onchange = () => { if (add.value) edit(() => setRigWeight(root, add.value, ids, 1)); };
    weightsBox.replaceChildren(...rows, add);
}
// A field being typed in keeps its text until focus leaves the table.
weightsBox.addEventListener('focusout', event => { if (!weightsBox.contains(event.relatedTarget as Node | null)) renderWeights(); });

/** A button is enabled only when it can act; the user guide lists the conditions. */
function syncButtons(): void {
    const id = selectedRigNode(), found = id ? findRigNode(root, id) : undefined, ids = selectedDisplays(), armatures = rigData(root).armatures;
    const enable = (selector: string, can: boolean) => { panel.querySelector<HTMLButtonElement>(selector)!.disabled = animating() || !can; };
    enable('[data-rig-add="armature"]', true);
    enable('[data-rig-add="bone"]', armatures.length > 0);
    enable('[data-rig-add="null"]', armatures.length > 0);
    enable('[data-rig-remove]', !!found);
    enable('[data-rig-bind]', !!activeArmature()?.bones.length && ids.length > 0);
    enable('[data-rig-unbind]', ids.some(display => armatures.some(armature => armature.weights[display])));
    enable('[data-rig-auto]', !!activeArmature()?.bones.length && ids.length > 0);
}

function sync(): void {
    button.setAttribute('aria-pressed', String(isBoneMode()));
    if (panel.hidden === isBoneMode()) {
        panel.hidden = !isBoneMode();
        window.dispatchEvent(new CustomEvent('pde:panel-visibility-changed', { detail: 'bone-panel' }));
    }
    if (panel.hidden) return;
    header.textContent = animating() ? '본 애니메이션' : '본 편집모드';
    hint.textContent = animating()
        ? '본·Null을 선택해 기즈모(이동·회전·스케일)로 움직이면 현재 틱에 키가 들어갑니다. 연결된 디스플레이는 가중치대로 따라갑니다.'
        : '뷰포트나 목록에서 본을 골라 기즈모로 원점·회전을, 크기 도구(S)로 길이·폭을 정합니다. 디스플레이를 선택하고 연결하면 가장 가까운 본에 묶입니다.';
    syncButtons();
    renderTree(); renderBinding(); renderIk(); renderIkAdd();
    // A focused field keeps its text (and undo session) until it blurs.
    if (!properties.contains(document.activeElement)) renderProperties();
    if (!weightsBox.contains(document.activeElement)) renderWeights();
}

button.onclick = () => setBoneMode(!isBoneMode());
const editingDisplays = () => currentSelection.objects.size > 0 || currentSelection.groups.size > 0;
// Before the scene panel's own F2, which renames the last clicked scene row.
window.addEventListener('keydown', event => {
    if (!isBoneMode() || !selectedRigNode() || editingDisplays() || !matchesShortcut(event, 'renameSceneItem')
        || (event.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    beginRename();
}, true);
window.addEventListener('keydown', event => {
    if (!isBoneMode() || editingDisplays()) return;
    handleExpandCollapseShortcut(event, expanded => {
        const ids = selectedRigNodes().filter(id => { const found = findRigNode(root, id); return !found?.null; });
        for (const id of ids) { if (expanded) collapsed.delete(id); else collapsed.add(id); }
        if (ids.length) renderTree();
        return ids.length > 0;
    });
});
window.addEventListener('pde:rig-selection-changed', revealSelection);
// The property fields follow a gizmo drag live; the rest of the panel updates when it commits.
window.addEventListener('pde:rig-dragged', () => { if (!panel.hidden && !properties.contains(document.activeElement)) renderProperties(); });
for (const name of ['pde:bone-mode-changed', 'pde:rig-changed', 'pde:rig-selection-changed', 'pde:animation-mode-changed', 'pde:history-restored', 'pde:selection-changed', 'pde:active-project-changed']) {
    window.addEventListener(name, sync);
}
sync();
