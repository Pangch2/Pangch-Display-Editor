import { loadedObjectGroup as root } from '../load-project/display/display-instancing';
import type { GroupData } from '../controls/grouping/group';
import { currentSelection } from '../controls/selection/select';
import { animationSession } from '../animation/animation-state';
import { matchesPointerShortcut, matchesShortcut } from '../controls/input/shortcuts';
import { evaluateMathExpression } from '../math-expression';
import { handleExpandCollapseShortcut } from './common/expand-collapse';
import { record } from '../controls/undo-redo/undo-redo';
import { addRigArmature, addRigBone, addRigNull, autoRigWeights, bindRigObjects, findRigNode, reparentRigNode, rigBoneColors, rigData, rigDescendants,
    setRigWeight, unbindRigObjects, type RigArmature, type RigBone, type RigNull, type Vec3 } from '../rig/rig-data';
import { beginRigEdit, editRig, type RigEdit } from '../rig/rig-edit';
import { rigJointPreviewEnabled, setRigJointPreview } from '../rig/rig-joint-preview';
import { isBoneMode, rigEditAction, rigOverlayMode, rigPickFilter, selectRigNode, selectRigNodes, selectedRigNode, selectedRigNodes, selectedRigTops, setBoneMode,
    setRigOverlayMode, setRigPickFilter, type RigOverlayMode, type RigPickFilter } from '../rig/rig-view';

// lucide glyphs: person-standing (armature), bone, locate (null), chevron-down/right (as the scene panel's toggles), eye/eye-off.
const icons = { armature: String.fromCodePoint(0xE21E), bone: String.fromCodePoint(0xE358), null: String.fromCodePoint(0xE1DA),
    expanded: String.fromCodePoint(0xE06D), collapsed: String.fromCodePoint(0xE06F), shown: String.fromCodePoint(0xE0BA), hidden: String.fromCodePoint(0xE0BB) };
/** Tree rows (armatures and bones) whose children are hidden. */
const collapsed = new Set<string>();
/** Nodes a row drag carries: the selection's top nodes when the row is selected, as the scene panel drags. */
let dragged: string[] = [];
/** Row ids as shown (collapsed children left out), for Ctrl+Shift+click. */
let order: string[] = [];
const button = document.getElementById('bone-button') as HTMLButtonElement;
const panel = document.getElementById('bone-panel')!;
const header = document.getElementById('bone-panel-header')!;
panel.insertAdjacentHTML('beforeend', `<div class="bone-panel-body">
    <div class="animation-actions">
        <button type="button" data-rig-add="armature" title="새 아마추어(본 1개 포함)">아마추어</button>
        <button type="button" data-rig-add="bone" title="선택한 본의 끝에 자식 본, 아마추어를 고르면 루트 본">본</button>
        <button type="button" data-rig-add="null" title="IK 타깃 등에 쓰는 Null 오브젝트 (내보내지 않음)">Null</button>
        <button type="button" data-rig-remove title="선택한 항목과 그 아래를 삭제">삭제</button>
    </div>
    <label class="bone-pick">선택 대상 <select class="pde-input" data-rig-pick title="3D 화면에서 클릭·영역 선택으로 고를 수 있는 대상">
        <option value="all">기본 (디스플레이·본)</option><option value="displays">디스플레이만</option><option value="bones">본만</option></select></label>
    <label class="bone-pick">본 표시 <select class="pde-input" data-rig-overlay title="3D 화면에 본을 그리는 방식. 가림 처리: 깊이 테스트처럼 앞에 있는 디스플레이에 가려진 부분만 잘라 내고, 본을 감싸고 있는 디스플레이와 그 본·부모 본·자식 본에 바인딩된 디스플레이는 투과합니다. 선택된 본은 항상 보이고, 가려진 부분은 3D 화면에서 선택되지 않습니다.">
        <option value="all">기본 (항상 위에)</option><option value="occlusion">가림 처리</option><option value="off">끄기</option></select></label>
    <label class="bone-pick" title="편집 모드에서 본을 굽힌 대로 관절 조각이 틈을 메운 모습을 보여 줍니다. 켜 두면 소환 명령어 내보내기에도 이 모양이 쓰이고, 프로젝트 저장에는 모델링한 모양이 그대로 남습니다.">관절 미리보기 (편집 모드) <input type="checkbox" data-rig-joint-preview></label>
    <div class="bone-tree" role="tree" aria-label="본 계층"></div>
    <fieldset class="bone-properties"></fieldset>
    <section class="bone-binding" aria-label="바인딩"><strong>바인딩</strong>
        <div class="animation-actions">
            <button type="button" data-rig-bind title="선택한 디스플레이(그룹 안 포함)를 선택한 아마추어에 연결하고 가장 가까운 본에 가중치 1">선택 디스플레이 연결</button>
            <button type="button" data-rig-auto title="선택한 디스플레이(그룹 안 포함)를 가장 가까운 본에 연결합니다. 관절의 한 단면을 나란히 채우는 조각에는 같은 가중치를 주고, 여러 겹이면 부모 본 쪽부터 겹마다 가중치를 고르게 나눕니다.">자동 가중치</button>
            <button type="button" data-rig-unbind>연결 해제</button>
        </div>
        <div class="bone-weights" aria-label="선택 디스플레이의 본별 가중치"></div>
        <output class="bone-binding-info"></output>
    </section>
    <p class="bone-panel-hint"></p></div>`);
const tree = panel.querySelector<HTMLElement>('.bone-tree')!, properties = panel.querySelector<HTMLFieldSetElement>('.bone-properties')!;
const info = panel.querySelector<HTMLOutputElement>('.bone-binding-info')!, hint = panel.querySelector<HTMLElement>('.bone-panel-hint')!;
const weightsBox = panel.querySelector<HTMLElement>('.bone-weights')!;
const pickSelect = panel.querySelector<HTMLSelectElement>('[data-rig-pick]')!;
pickSelect.value = rigPickFilter();
pickSelect.onchange = () => setRigPickFilter(pickSelect.value as RigPickFilter);
const overlaySelect = panel.querySelector<HTMLSelectElement>('[data-rig-overlay]')!;
overlaySelect.value = rigOverlayMode();
overlaySelect.onchange = () => setRigOverlayMode(overlaySelect.value as RigOverlayMode);
const jointPreview = panel.querySelector<HTMLInputElement>('[data-rig-joint-preview]')!;
jointPreview.checked = rigJointPreviewEnabled();
jointPreview.onchange = () => setRigJointPreview(jointPreview.checked);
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

/** A bone or null may move under a bone of its armature, or to the armature's top, but never under itself. */
function canDrop(source: string | undefined, target: string): boolean {
    const from = source ? findRigNode(root, source) : undefined, to = findRigNode(root, target);
    if (!source || !from || !(from.bone || from.null) || !to || to.armature !== from.armature || to.null || source === target) return false;
    return !rigDescendants(from.armature, source).some(child => child.id === target);
}
const canDropAll = (target: string) => dragged.length > 0 && dragged.every(source => canDrop(source, target));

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

function row(label: string, icon: string, id: string, depth: number, hasChildren: boolean): HTMLElement {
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
    element.append(toggle, name, eye);
    // Dragging bones or nulls onto a bone makes them that bone's children, onto their armature top bones; they stay where they are.
    const node = findRigNode(root, id);
    element.draggable = !!(node?.bone || node?.null) && !animating();
    element.ondragstart = event => { dragged = selectedRigNodes().includes(id) ? selectedRigTops() : [id]; event.dataTransfer?.setData('text/plain', id); };
    element.ondragend = () => { dragged = []; tree.querySelector('.bone-tree-drop')?.classList.remove('bone-tree-drop'); };
    element.ondragover = event => {
        if (!canDropAll(id)) return;
        event.preventDefault();
        event.stopPropagation();
        element.classList.add('bone-tree-drop');
    };
    element.ondragleave = event => { if (!element.contains(event.relatedTarget as Node | null)) element.classList.remove('bone-tree-drop'); };
    element.ondrop = event => {
        event.preventDefault();
        event.stopPropagation();
        const sources = dragged;
        element.classList.remove('bone-tree-drop');
        if (!canDropAll(id)) return;
        const target = findRigNode(root, id)!;
        edit(() => { for (const source of sources) reparentRigNode(target.armature, source, target.bone ? id : null); });
    };
    return element;
}

function renderTree(): void {
    const rows: HTMLElement[] = [];
    for (const armature of rigData(root).armatures) {
        const nodes = [...armature.bones, ...armature.nulls];
        rows.push(row(armature.name, icons.armature, armature.id, 0, nodes.length > 0));
        const visit = (parent: string | null, depth: number) => {
            for (const bone of armature.bones.filter(entry => entry.parent === parent)) {
                rows.push(row(bone.name, icons.bone, bone.id, depth, nodes.some(entry => entry.parent === bone.id)));
                if (!collapsed.has(bone.id)) visit(bone.id, depth + 1);
            }
            for (const point of armature.nulls.filter(entry => entry.parent === parent)) rows.push(row(point.name, icons.null, point.id, depth, false));
        };
        if (!collapsed.has(armature.id)) visit(null, 1);
    }
    tree.replaceChildren(...rows);
    order = rows.map(element => element.dataset.rigId!);
    if (!rows.length) tree.textContent = '아마추어가 없습니다.';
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
    if (!found) { properties.replaceChildren(); return; }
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
        {
            const toggle = document.createElement('label'), box = document.createElement('input');
            toggle.textContent = '관절';
            toggle.title = '이 본과 부모 본(또는 반대쪽을 향한 형제 본, 예: 몸통과 골반)에만 가중치가 나뉜 디스플레이를 관절 조각으로: 굽힌 만큼 비스듬히 늘어나(시어) 위팔이 끝나는 바깥 모서리와 아래팔이 시작하는 바깥 모서리를 이어 굽은 틈을 메웁니다. 가중치 비율이 다른 관절 조각을 같은 자리에 여러 장 두면 굽힘을 나눠 맡아 둥글어집니다. 조각은 이 본의 원점(관절)을 가운데로 둔 얇은 판으로, 이 본의 회전이 0(부모와 일직선)일 때 모양으로 모델링하세요.';
            box.type = 'checkbox'; box.checked = bones.every(entry => entry.bone.joint);
            box.indeterminate = !box.checked && bones.some(entry => entry.bone.joint);
            box.onchange = () => edit(() => { for (const { bone } of bones) if (box.checked) bone.joint ??= { start: 15, end: 45 }; else delete bone.joint; });
            toggle.append(box);
            children.push(toggle);
        }
    }
    if (nulls.length) {
        children.push(vectorFields('위치', nulls.map(point => point.position), (axis, value) => { for (const point of nulls) point.position[axis] = value; }));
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
    renderTree(); renderBinding();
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
// The property fields follow a gizmo drag live; the rest of the panel updates when it commits.
window.addEventListener('pde:rig-dragged', () => { if (!panel.hidden && !properties.contains(document.activeElement)) renderProperties(); });
for (const name of ['pde:bone-mode-changed', 'pde:rig-changed', 'pde:rig-selection-changed', 'pde:animation-mode-changed', 'pde:history-restored', 'pde:selection-changed', 'pde:active-project-changed']) {
    window.addEventListener(name, sync);
}
sync();
