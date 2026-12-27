import { loadedObjectGroup as root } from '../load-project/display/display-instancing';
import { Matrix4, Vector3 } from 'three/webgpu';
import { animationCameraItem } from '../animation/animation-data';
import { animationCameraObject, animationViewMatrix, isAnimationCameraPreview, setAnimationCameraPreview } from '../animation/animation-camera';
import { addDisplayObject, replaceDisplayObjects } from '../load-project/display/mesh-builder';
import { objectRef } from '../scene-store/object-access';
import { animationData, animationEventPlacementAt, animationProjectData, animationSession, captureAnimationSnapshot, previewAnimation, restoreAnimationSnapshot, placeAnimationCamera,
    recordAnimationTransform, optimizeAnimationKeys, retimeAnimationCamera, bakeClipGlobalInterpolation, setAnimationEnabled, syncAnimationTargets, selectAnimationClip, previewAnimationPlayback, previewCamera, captureAnimationPose } from '../animation/animation-state';
import { animationEasings, animationChannels, animationEndTick, animationLayers, animationPlayback, channelKeys, keyHasChannel, keyCurve, setKeyCurve, keyChannelValues, animationExpression,
    copyKeyChannels, removeKeyChannels, mergeAnimationKey, offsetAnimationChannel, keyTransform, animationTimelineEnd, ticksPerSecond, channelHandles, setKeyHandleType, moveKeyHandle, clipLoopTicks,
    type AnimationChannel, type AnimationClip, type AnimationCurve, type AnimationKey, type AnimationTrack, type AnimationVector } from '../animation/animation-data';
import { animationGraphLayout, graphHeight, renderAnimationGraph, renderGraphScale, syncGraphValues, type GraphChannel, type GraphLayout, type HandleSide } from './animation-graph';
import { handleTypes, type HandleType } from '../animation/animation-handles';
import { mirrorAnimationKey, mirrorName, pairMirrorParts, type MirrorAxis } from '../animation/animation-mirror';
import { insertCurvePoint, moveCurveControl, removeCurvePoint, toBezierCurve, type CurveTarget } from '../animation/animation-curve';
import { initAnimationClipControls } from './animation-clips';
import { setSharedTickPreview } from '../animation/animation-shared-tick-preview';
import { exportSharedTicks } from './dialogs/animation-export';
import { renderAnimationLayerRow } from './animation-layer-timeline';
import { initAnimationParticleEditor } from './animation-particle-timeline';
import { initAnimationSoundEditor } from './animation-sound-timeline';
import { playAnimationSounds } from '../animation/animation-sounds';
import { stopSounds } from '../sound/sound-engine';
import { captureHistoryUiState, recordCreationChange, recordReplacementChange, recordStateChange, refreshHistory } from '../controls/undo-redo/scene-history';
import { flushProjectEdits, queueProjectEdit, startProjectEdit } from '../save/pending-edits';
import { getShortcuts, matchesPointerShortcut, matchesShortcut } from '../controls/input/shortcuts';
import { handleExpandCollapseShortcut } from './common/expand-collapse';
import { initDraggablePopup } from './common/draggable-popup';
import { closeColorPicker } from './common/color-picker';
import { getSelectAllSceneSelection, type PrimarySelection } from '../controls/selection/select';
import { getObjectLabel } from './scene-panel/scene-panel-model';
import { isSceneItemEnabled, setSceneItemEnabled } from '../controls/scene-visibility';
import { record } from '../controls/undo-redo/undo-redo';
import { findRigNode, rigNodeIds, type RigData } from '../rig/rig-data';
import { selectRigNode, selectRigNodes, selectedRigNodes } from '../rig/rig-view';
import { showAnimationGhost } from '../animation/animation-ghost';

const button = document.getElementById('animation-button') as HTMLButtonElement;
const panel = document.createElement('section');
panel.id = 'animation-panel';
panel.hidden = true;
panel.tabIndex = 0;
panel.setAttribute('aria-label', '애니메이션 키프레임');
panel.innerHTML = `<div class="details-resizer animation-resizer" role="separator" tabindex="0" aria-label="애니메이션 패널 높이" aria-orientation="horizontal" aria-controls="animation-panel" aria-valuemin="120"></div>
    <div class="animation-header"><div class="animation-controls" role="toolbar" aria-label="동작과 재생">
    <div class="animation-transport" role="group" aria-label="애니메이션 재생 제어">
        <button id="animation-start" class="lucide-icon" type="button" title="처음으로 (Home)" aria-label="처음으로">&#xE243;</button>
        <button id="animation-previous-key" class="lucide-icon" type="button" title="이전 키프레임" aria-label="이전 키프레임">&#xE15F;</button>
        <button id="animation-pause" class="lucide-icon" type="button" title="재생" aria-label="재생" aria-pressed="false">&#xE13C;</button>
        <button id="animation-next-key" class="lucide-icon" type="button" title="다음 키프레임" aria-label="다음 키프레임">&#xE160;</button>
        <button id="animation-end" class="lucide-icon" type="button" title="재생 종료 틱으로 (End)" aria-label="재생 종료 틱으로">&#xE244;</button>
        <button id="animation-loop" class="lucide-icon" type="button" title="0틱부터 재생 종료 틱까지 반복" aria-label="반복 재생" aria-pressed="false">&#xE146;</button>
    </div>
    <div class="animation-timing">
        <label class="animation-current-tick">현재 <input id="animation-tick" class="pde-input" aria-label="현재 틱" type="number" inputmode="numeric" min="0" step="1" value="0"> 틱</label>
        <label class="animation-rate"><input id="animation-rate" class="pde-input" aria-label="재생속도 (틱/초)" type="number" inputmode="decimal" min="1" max="10000" step="any" value="20"> 틱/초</label>
    </div>
    </div>
    <div class="animation-tools animation-toolbar" role="toolbar" aria-label="타임라인 편집">
        <div class="animation-tabs" role="tablist" aria-label="타임라인 종류">
            <button type="button" role="tab" data-timeline-tab="keys" aria-selected="true">키프레임</button>
            <button type="button" role="tab" data-timeline-tab="particles" aria-selected="false" title="파티클 키를 한 줄씩 막대로 보여 줍니다.">파티클</button>
            <button type="button" role="tab" data-timeline-tab="sounds" aria-selected="false" title="사운드 키를 한 줄씩 보여 줍니다.">사운드</button>
        </div>
        <div class="animation-view-tools" role="group" aria-label="타임라인 보기" data-tab="keys">
            <button id="animation-graph-toggle" type="button" data-icon="&#xE60D;" aria-pressed="false" title="키프레임 / 그래프 보기 전환">그래프</button>
            <div id="animation-graph-channels" class="animation-tabs" role="group" aria-label="그래프 채널" hidden>
                <button type="button" data-graph-channel="translation">이동</button><button type="button" data-graph-channel="rotation">회전</button><button type="button" data-graph-channel="scale">크기</button>
                <button type="button" data-graph-channel="all" title="이동·회전·크기를 하나의 진행률 그래프로 조절">전체</button>
            </div>
            <button id="animation-graph-overlay" type="button" aria-pressed="false" title="선택한 채널의 X·Y·Z 곡선을 함께 표시 (빨강·초록·파랑)" hidden>XYZ</button>
            <button id="animation-graph-normalize" type="button" aria-pressed="false" title="곡선마다 자기 값 범위를 행 높이에 맞춰 표시" hidden>정규화</button>
            <button id="animation-ghost" type="button" data-icon="&#xE20E;" aria-pressed="false" title="1틱 전 자세를 하늘색 외곽선으로 표시합니다. 그 뒤로 움직인 파츠만 보이며 재생 중에는 숨깁니다.">이전 동작</button>
            <button id="animation-shared-tick-preview" type="button" data-icon="&#xE62A;" aria-pressed="false" title="내보내기 창의 공유 틱 오차(블록)로 파츠를 함께 갱신할 때 게임에서 보일 움직임을 미리 봅니다. 내보내기 품질이 커스텀이고 같은 움직임 합치기와 공유 틱 오차가 켜져 있을 때만 달라집니다.">공유 틱 오차</button>
        </div>
        <div class="animation-actions" role="group" aria-label="키프레임 편집" data-tab="keys">
        <button id="animation-add" type="button" data-icon="&#xE5E2;" title="선택한 파츠의 현재 포즈를 키프레임으로 추가" disabled>키 추가</button>
        <button id="animation-duplicate" type="button" data-icon="&#xE3FD;" disabled>키 복제</button>
        <button id="animation-delete" type="button" data-icon="&#xE18E;" disabled>키 삭제</button>
        <button id="animation-key-off" type="button" data-icon="&#xE0BB;" aria-pressed="false" disabled>키 끄기</button>
        <button id="animation-optimize" type="button" data-icon="&#xE357;" title="선택한 키(선택이 없으면 전체 키)를 동작이 그대로인 만큼 지우고, 남은 구간을 베지어 그래프 핸들로 바꿉니다. 채널 선택을 따릅니다." disabled>키 최적화</button>
        <button id="animation-paste-mirrored" type="button" data-icon="&#xE35D;" disabled>반전 붙여넣기</button>
        </div>
        <div class="animation-zoom" role="group" aria-label="타임라인 확대">
            <button id="animation-fit" type="button" data-icon="&#xE257;" title="모든 키프레임을 화면에 맞추기">전체 보기</button>
            <button id="animation-zoom-out" class="lucide-icon" type="button" title="타임라인 축소" aria-label="타임라인 축소">&#xE1B7;</button>
            <label><input id="animation-zoom-value" class="pde-input" type="text" inputmode="decimal" aria-label="확대 비율 (%)" value="100">%</label>
            <button id="animation-zoom-in" class="lucide-icon" type="button" title="타임라인 확대" aria-label="타임라인 확대">&#xE1B6;</button>
        </div>
    </div></div>
    <div class="animation-workspace">
    <aside class="animation-inspector animation-tools" aria-label="키프레임 속성">
        <div class="animation-inspector-section" data-tab="keys">
        <strong>키프레임 속성</strong>
        <p class="animation-inspector-hint">타임라인에서 키를 선택해 편집하세요.</p>
        <label id="animation-channel-label">채널 <select id="animation-channel" class="pde-input" aria-label="편집할 변형 채널과 축">
            ${(['translation', 'rotation', 'scale'] as const).flatMap((channel, index) => ['X', 'Y', 'Z'].map((axis, i) =>
                `<option value="${channel}:${i}">${['이동', '회전', '크기'][index]} ${axis}</option>`)).join('')}
            <option value="all:0" title="현재 오브젝트의 이동·회전·크기를 하나의 진행률 그래프로 조절">전체 변형</option>
        </select></label>
        <label>보간 <select id="animation-interpolation" class="pde-input" aria-label="선택한 키프레임의 앞 구간 보간" disabled>
            <option value="" disabled>선택 없음</option><option value="linear">선형</option>
            <option value="step">단계</option><option value="smooth">부드럽게</option>
            <option value="bezier" title="키 사이를 값 핸들로 잇습니다. 자동 핸들은 키를 지나며 속도가 끊기지 않습니다.">베지어 (핸들)</option>
            <optgroup label="이징">${animationEasings.map(value => `<option value="${value}">${value}</option>`).join('')}</optgroup>
            <option value="custom" disabled>사용자 지정 / 혼합</option>
        </select></label>
        <label id="animation-handle-label" hidden>핸들 <select id="animation-handle-type" class="pde-input" aria-label="선택한 키프레임의 베지어 핸들 종류" title="베지어 구간에 닿은 키의 값 핸들">
            <option value="" disabled>선택 없음</option><option value="auto-clamped">자동 (넘침 방지)</option><option value="auto">자동</option>
            <option value="catmull-rom" title="Blockbench의 Catmull-Rom 보간처럼 이웃 키를 지나며 이어집니다. 키 간격과 상관없이 구간마다 같은 비율로 휩니다.">Catmull-Rom</option>
            <option value="vector">벡터</option><option value="aligned">정렬</option><option value="free">자유</option><option value="mixed" disabled>혼합</option>
        </select></label>
        <button id="animation-curve-add" type="button" title="선택한 구간 곡선의 가장 넓은 간격에 점을 추가합니다. 그래프 선을 더블클릭해도 추가됩니다." hidden disabled>곡선 점 추가</button>
        <button id="animation-global-interpolation" type="button" aria-pressed="false" title="켜면 멈춰 있던 파츠가 이전 키 자세를 유지하다가, 클립 전체에서 다음 키 직전의 마지막 키프레임부터 다음 키까지 보간합니다. 움직이며 도착한 키에서는 멈추지 않고 이어집니다. 끄면 파츠별 이전 키부터 보간합니다.">전체 보간</button>
        <button id="animation-global-bake" type="button" title="전체 보간이 만드는 기다림을 키로 옮깁니다. 파츠가 움직이기 시작하는 틱에 이전 자세 키를 넣고 베지어 핸들을 맞춰 동작은 그대로이며, 전체 보간은 켜진 채로 둡니다. 키를 선택하면 그 키로 들어가는 구간만 굳힙니다." hidden>전체 보간 굳히기</button>
    <div class="animation-key-values" hidden><span>선택 키 값</span>
        ${['X', 'Y', 'Z'].map((axis, index) => `<label>${axis} <input class="pde-input" data-animation-axis="${index}" aria-label="키프레임 ${axis} 값 또는 수식" maxlength="1024"></label>`).join('')}
        <label><input id="animation-pre-enabled" type="checkbox">진입 값 분리</label>
        <span class="animation-pre-values" hidden>${['X', 'Y', 'Z'].map((axis, index) => `<label>${axis} 진입 <input class="pde-input" data-animation-pre="${index}" aria-label="키프레임 ${axis} 진입 값 또는 수식" maxlength="1024"></label>`).join('')}</span>
        <small>time: 초 · tick: 틱 · t: 구간 진행률 · value: 기본 값 · sin(2*pi*time)</small>
    </div></div>
        <div class="animation-inspector-section animation-camera-tools" role="group" aria-label="카메라 애니메이션" data-tab="keys">
            <strong>카메라</strong>
            <label title="카메라 오브젝트를 따라 시점을 이동합니다. 끄면 편집 시점으로 돌아갑니다."><input id="animation-camera-preview" type="checkbox">카메라 미리보기</label>
            <button id="animation-camera-add" type="button">카메라 키 추가</button>
            <button id="animation-camera-retime" type="button" title="카메라 키 사이 시간을 이동 거리에 비례하게 다시 나눠 일정한 속도로 움직입니다. 처음과 마지막 키, 제자리에서 도는 구간은 그대로입니다.">등속 재배치</button>
            <button id="animation-camera-target" type="button"></button>
            <label title="카메라 위치만 손으로 든 것처럼 흔듭니다 (회전은 그대로). 0이면 끕니다.">흔들림 <input id="animation-camera-shake" class="pde-input" type="number" min="0" max="2" step="0.01" aria-label="흔들림 크기 (블록)">블록</label>
            <label title="흔들림의 대략적인 빠르기입니다.">흔들림 속도 <input id="animation-camera-shake-rate" class="pde-input" type="number" min="0.1" max="8" step="0.1" aria-label="흔들림 속도 (Hz)">Hz</label>
            <button id="animation-camera-restore" type="button" title="카메라 오브젝트를 다시 카메라 모양으로 되돌립니다. 위치와 회전은 그대로입니다.">카메라로 되돌리기</button>
        </div>
    </aside>
    <div class="animation-scroll" tabindex="0" aria-label="애니메이션 타임라인"><div class="animation-ruler"><span>파츠 / 트랙 <small id="animation-selection-count">키 0개 선택</small></span><div role="slider" tabindex="0" aria-label="현재 시간" aria-valuemin="0"></div></div><div class="animation-rows"></div><p class="animation-empty" hidden>파츠를 선택한 뒤 키 추가로 시작하세요.<br>포즈를 바꾸면 현재 틱에 키가 자동으로 기록됩니다.</p></div></div>`;
const header = panel.querySelector<HTMLElement>('.animation-header')!;
document.body.append(panel);
const resizer = panel.querySelector<HTMLElement>('.animation-resizer')!;
const tickInput = panel.querySelector<HTMLInputElement>('#animation-tick')!;
const tickRateInput = panel.querySelector<HTMLInputElement>('#animation-rate')!;
const lastValidInputValues = new Map([[tickInput, tickInput.value], [tickRateInput, tickRateInput.value]]);
const ruler = panel.querySelector<HTMLElement>('[role=slider]')!;
const timelineScroll = panel.querySelector<HTMLElement>('.animation-scroll')!;
const rows = panel.querySelector<HTMLElement>('.animation-rows')!;
const deleteButton = panel.querySelector<HTMLButtonElement>('#animation-delete')!;
const keyOffButton = panel.querySelector<HTMLButtonElement>('#animation-key-off')!;
const optimizeButton = panel.querySelector<HTMLButtonElement>('#animation-optimize')!;
const addButton = panel.querySelector<HTMLButtonElement>('#animation-add')!;
const cameraAddButton = panel.querySelector<HTMLButtonElement>('#animation-camera-add')!;
const cameraRestoreButton = panel.querySelector<HTMLButtonElement>('#animation-camera-restore')!;
cameraRestoreButton.onclick = () => {
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle()) return;
        const id = animationCameraObject(root);
        if (!id) return;
        const beforeUi = captureHistoryUiState();
        const result = await replaceDisplayObjects([{ objectUuid: id, name: animationCameraItem, isItemDisplay: true }], false);
        if (result.history) recordReplacementChange(root, result.history, beforeUi);
        previewAnimation(root); changed(false);
    });
};
const cameraPreviewInput = panel.querySelector<HTMLInputElement>('#animation-camera-preview')!;
const cameraRetimeButton = panel.querySelector<HTMLButtonElement>('#animation-camera-retime')!;
const cameraTargetButton = panel.querySelector<HTMLButtonElement>('#animation-camera-target')!;
const cameraShakeInput = panel.querySelector<HTMLInputElement>('#animation-camera-shake')!;
const cameraShakeRateInput = panel.querySelector<HTMLInputElement>('#animation-camera-shake-rate')!;
cameraRetimeButton.onclick = () => editAnimation(() => {
    if (!retimeAnimationCamera(root)) throw new Error('다시 나눌 카메라 이동 구간이 없습니다 (키 3개 이상, 이동하는 구간 필요).');
    setSelectedKeys([]);
});
cameraTargetButton.onclick = () => editAnimation(() => {
    const clip = animationData(root)!;
    if (clip.cameraTarget) { delete clip.cameraTarget; return; }
    const ids = [...selectionIds].filter(id => id !== animationCameraObject(root) && objectRef(root, id));
    if (ids.length !== 1) throw new Error('카메라가 바라볼 오브젝트를 하나만 선택하세요.');
    clip.cameraTarget = ids[0];
});
for (const input of [cameraShakeInput, cameraShakeRateInput]) input.onchange = () => editAnimation(() => {
    const clip = animationData(root)!, amount = Number(cameraShakeInput.value), frequency = Number(cameraShakeRateInput.value);
    if (!(amount > 0)) { delete clip.handheld; return; }
    if (!(amount <= 2 && frequency >= .1 && frequency <= 8)) throw new Error('흔들림은 0~2블록, 속도는 0.1~8Hz여야 합니다.');
    clip.handheld = { amount, frequency };
});
cameraAddButton.onclick = () => {
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle() || !animationSession(root).enabled) return;
        const view = animationViewMatrix(root);
        let id = animationCameraObject(root);
        if (!id) {
            const beforeUi = captureHistoryUiState();
            root.updateWorldMatrix(true, false);
            id = await addDisplayObject(animationCameraItem, true, root.matrixWorld.clone().invert().multiply(view));
            const ref = objectRef(root, id);
            if (!ref) throw new Error('카메라 오브젝트를 만들 수 없습니다.');
            root.userData.objectLabels.set(id, '카메라');
            window.dispatchEvent(new CustomEvent('pde:object-renamed', { detail: { key: `object:${id}`, value: '카메라' } }));
            recordCreationChange(root, { groups: new Set(), objects: new Map([[ref.mesh, new Set([ref.instanceId])]]) }, beforeUi);
        }
        const before = captureAnimationSnapshot(root)!, tick = animationSession(root).tick;
        const keyed = animationData(root)?.tracks.some(track => track.id === id && track.keys.some(key => key.tick === tick));
        try {
            root.userData.animation.camera = id;
            placeAnimationCamera(root, id, view);
            recordAnimationTransform(root, before, [id]);
            // A new camera key glides through its neighbors (auto Bezier handles) instead of turning a corner there.
            const key = !keyed && animationData(root)?.tracks.find(track => track.id === id)?.keys.find(key => key.tick === tick);
            if (key) { setKeyCurve(key, 'all', 'bezier'); key.handles = { translation: { type: 'auto' }, rotation: { type: 'auto' } }; }
            setSelectedKeys([{ id, tick: animationSession(root).tick }]);
            recordKeyEdit(before); panel.focus();
        } catch (error) { restoreAnimationSnapshot(root, before); changed(); throw error; }
    });
};
cameraPreviewInput.onchange = () => {
    const enabled = cameraPreviewInput.checked;
    void enqueue(async () => {
        if (!await settle()) return;
        setAnimationCameraPreview(root, enabled);
        previewAnimation(root); changed(false);
    });
};
const duplicateButton = panel.querySelector<HTMLButtonElement>('#animation-duplicate')!;
const interpolationSelect = panel.querySelector<HTMLSelectElement>('#animation-interpolation')!;
const curveAddButton = panel.querySelector<HTMLButtonElement>('#animation-curve-add')!;
const handleLabel = panel.querySelector<HTMLElement>('#animation-handle-label')!;
const handleSelect = panel.querySelector<HTMLSelectElement>('#animation-handle-type')!;
const mirroredPasteButton = panel.querySelector<HTMLButtonElement>('#animation-paste-mirrored')!;
const graphOverlayButton = panel.querySelector<HTMLButtonElement>('#animation-graph-overlay')!;
const graphChannels = panel.querySelector<HTMLElement>('#animation-graph-channels')!;
const graphNormalizeButton = panel.querySelector<HTMLButtonElement>('#animation-graph-normalize')!;
const startButton = panel.querySelector<HTMLButtonElement>('#animation-start')!;
const endButton = panel.querySelector<HTMLButtonElement>('#animation-end')!;
const loopButton = panel.querySelector<HTMLButtonElement>('#animation-loop')!;
const zoomValue = panel.querySelector<HTMLInputElement>('#animation-zoom-value')!;
const selectionCount = panel.querySelector<HTMLElement>('#animation-selection-count')!;
const emptyMessage = panel.querySelector<HTMLElement>('.animation-empty')!;
const previousKeyButton = panel.querySelector<HTMLButtonElement>('#animation-previous-key')!;
const pauseButton = panel.querySelector<HTMLButtonElement>('#animation-pause')!;
const nextKeyButton = panel.querySelector<HTMLButtonElement>('#animation-next-key')!;
const graphButton = panel.querySelector<HTMLButtonElement>('#animation-graph-toggle')!;
const globalInterpolationButton = panel.querySelector<HTMLButtonElement>('#animation-global-interpolation')!;
const globalBakeButton = panel.querySelector<HTMLButtonElement>('#animation-global-bake')!;
const ghostButton = panel.querySelector<HTMLButtonElement>('#animation-ghost')!;
let ghostShown = localStorage.getItem('pdeAnimationGhost') === 'true';
ghostButton.setAttribute('aria-pressed', String(ghostShown));
const channelSelect = panel.querySelector<HTMLSelectElement>('#animation-channel')!;
channelSelect.value = 'all:0';
const channelLabel = panel.querySelector<HTMLElement>('#animation-channel-label')!;
let graphMode = false, graphOverlay = true, graphNormalize = false;
// Value ranges of the graphs while a drag runs, by track.
let heldRanges: Map<string, number[][]> | undefined;
// Keyframe tracks, or one row per particle or sound key.
let timelineTab: 'keys' | 'particles' | 'sounds' = 'keys';
const tabButtons = [...panel.querySelectorAll<HTMLButtonElement>('[data-timeline-tab]')];
let selectedKeys = new Map<string, Set<number>>();
let copiedKeys: Array<{ id: string; key: AnimationKey }> = [];
let selectionIds = new Set<string>();
let selectionPrimary: PrimarySelection | null = null;
let pending = Promise.resolve();
let revision = 0;
let cancelScrub: (() => void) | undefined;
let playing = false;
let soundSeconds = 0; // playback time already checked for sound keys
let playbackFrame = 0;
let playbackStartedAt = 0;
let playbackStartTick = 0;
let playbackStartSeconds = 0;
let pixelsPerTick = 6;
let timelineEnd = 100;
let followPlayback = true;
let lastKeyTick = 0;
let zoomAnchor: { clientX: number; tick: number; scrollLeft: number } | undefined;
let timelineRows: Array<{ type: 'group' | 'object' | 'armature' | 'bone' | 'null' | 'clip' | 'particles' | 'sounds'; id: string; depth: number; clip?: AnimationClip; animated?: boolean; inheritedAnimation?: boolean; expandable?: boolean }> = [];
let timelineTracks = new Map<string, AnimationTrack>();
const renderedRows = new Map<number, HTMLElement>();
// The top of each timeline row and the end of the last one: rows with a graph are taller than the rest.
let rowTops = [0], graphRowHeight = graphHeight;
const expandedGroupIds = new Set<string>();
/** Armatures and bones start unfolded, unlike groups. */
const collapsedRigIds = new Set<string>();
let keyCountClip: string | undefined;
let keyCounts = new Map<string, number>();
let targetFilter: Set<string> | undefined;
let nameFilter = '';
const filterControls = document.createElement('details');
filterControls.className = 'animation-target-filter animation-settings';
filterControls.innerHTML = `<summary data-icon="&#xE460;">필터: 전체</summary><div class="animation-settings-body" tabindex="-1"><div class="animation-popup-handle" title="드래그하여 창 이동">필터</div>
    <label>이름 <input type="search" class="pde-input" id="animation-name-filter" placeholder="그룹·오브젝트 이름" aria-label="그룹·오브젝트 이름 검색"></label>
    <label>키프레임이 있는 항목만<input type="checkbox" id="animation-keyframes-only" checked></label>
    <button type="button" data-filter="replace">선택 항목만 표시</button>
    <button type="button" data-filter="add">선택 항목 추가</button>
    <button type="button" data-filter="reset">필터 해제</button>
    <span class="animation-filter-targets"></span></div>`;
header.querySelector('.animation-view-tools')!.append(filterControls);
initDraggablePopup(filterControls, filterControls.querySelector<HTMLElement>('.animation-settings-body')!, filterControls.querySelector<HTMLElement>('.animation-popup-handle')!, 'pdeAnimationPopup-filter');
window.addEventListener('pointerdown', event => { if (!filterControls.contains(event.target as Node)) filterControls.open = false; });
window.addEventListener('focusin', event => { if (!filterControls.contains(event.target as Node)) filterControls.open = false; });
window.addEventListener('blur', () => { filterControls.open = false; });
filterControls.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); filterControls.open = false; filterControls.querySelector('summary')!.focus(); }
};
const nameFilterInput = filterControls.querySelector<HTMLInputElement>('#animation-name-filter')!;
const keyframesOnlyInput = filterControls.querySelector<HTMLInputElement>('#animation-keyframes-only')!;
keyframesOnlyInput.addEventListener('change', () => {
    cancelScrub?.();
    timelineScroll.scrollTop = 0;
    syncAnimationPanel();
});
nameFilterInput.addEventListener('input', () => {
    cancelScrub?.();
    nameFilter = nameFilterInput.value.trim().toLocaleLowerCase();
    timelineScroll.scrollTop = 0;
    syncAnimationPanel();
});

const rigName = (id: string): string | undefined => { const found = findRigNode(root, id); return (found?.bone ?? found?.null ?? found?.armature)?.name; };
const partName = (id: string): string => root.userData.groups?.get(id)?.name ?? rigName(id) ?? getObjectLabel(root.userData, id) ?? root.userData.objectNames?.get(id) ?? id;
function matchesTargetFilter(id: string): boolean {
    if (targetFilter && !targetFilter.has(id)) return false;
    const name = partName(id);
    return !nameFilter || name.toLocaleLowerCase().includes(nameFilter);
}

filterControls.addEventListener('click', event => {
    const action = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-filter]')?.dataset.filter;
    if (!action) return;
    cancelScrub?.();
    if (action === 'reset') { targetFilter = undefined; nameFilter = ''; nameFilterInput.value = ''; keyframesOnlyInput.checked = true; }
    else {
        if (action === 'replace' || !targetFilter) targetFilter = new Set();
        const rigNodes = rigNodeIds(root);
        for (const id of selectionIds) if (root.userData.groups?.has(id) || root.userData.objectUuidToInstance?.has(id) || rigNodes.has(id)) targetFilter.add(id);
    }
    timelineScroll.scrollTop = 0;
    syncAnimationPanel();
});

function syncTargetFilter(): void {
    const targets = filterControls.querySelector<HTMLElement>('.animation-filter-targets')!;
    targets.replaceChildren();
    const rigNodes = rigNodeIds(root);
    for (const id of targetFilter ?? []) {
        if (!root.userData.groups?.has(id) && !root.userData.objectUuidToInstance?.has(id) && !rigNodes.has(id)) { targetFilter!.delete(id); continue; }
        const remove = document.createElement('button');
        remove.type = 'button';
        const name = partName(id);
        remove.textContent = `${name} ×`;
        remove.title = `${name}: 필터에서 제거`;
        remove.setAttribute('aria-label', remove.title);
        remove.onclick = () => { cancelScrub?.(); targetFilter?.delete(id); syncAnimationPanel(); };
        targets.append(remove);
    }
    filterControls.querySelector('summary')!.textContent = (targetFilter ? `필터: ${targetFilter.size}개` : '필터: 전체')
        + (nameFilter ? ` · 이름: ${nameFilterInput.value.trim()}` : '')
        + (keyframesOnlyInput.checked ? ' · 키프레임 있음' : '');
    filterControls.querySelector('summary')!.title = filterControls.querySelector('summary')!.textContent!;
    for (const button of filterControls.querySelectorAll<HTMLButtonElement>('[data-filter]')) {
        button.disabled = button.dataset.filter === 'reset' ? !targetFilter && !nameFilter && keyframesOnlyInput.checked : selectionIds.size === 0;
    }
}
const keyValues = panel.querySelector<HTMLElement>('.animation-key-values')!;
// Parts a particle or sound key can follow, armature bones first.
const partOrder = ['bone', 'null', 'group', 'object'];
const eventParts = (): [string, string][] => [...animationSession(root).local].sort(([, a], [, b]) => partOrder.indexOf(a.type) - partOrder.indexOf(b.type)).map(([id]) => [id, partName(id)]);
// The part a new particle or sound key goes on: the primary selection, else any selected part.
const selectedEventPart = (): [string, string] | undefined => {
    const primary = selectionPrimary && (selectionPrimary.type === 'group' ? selectionPrimary.id : selectionPrimary.uuid);
    const id = [primary, ...selectionIds].find(id => id && animationSession(root).local.has(id));
    return id ? [id, partName(id)] : undefined;
};
const particleEditor = initAnimationParticleEditor(panel.querySelector<HTMLElement>('.animation-inspector')!, action => editAnimation(action), seekTick, eventParts, selectedEventPart);
const soundEditor = initAnimationSoundEditor(panel.querySelector<HTMLElement>('.animation-inspector')!, action => editAnimation(action), seekTick, eventParts, selectedEventPart);
const clipControls = initAnimationClipControls(() => selectionIds, action => editAnimation(action), id => {
    const wasPlaying = playing;
    void enqueue(async () => {
        if (!await settle()) return;
        const project = root.userData.animation;
        const clip = [project, ...(project.clips ?? [])].find(entry => (entry.id ?? 'default') === id);
        selectAnimationClip(root, id, wasPlaying ? clip?.transitionTicks ?? 0 : 0);
        selectedKeys.clear();
        playbackStartTick = 0; playbackStartSeconds = 0; playbackStartedAt = performance.now();
        playing = wasPlaying; syncPlaybackButton(); changed();
        if (playing) playbackFrame = requestAnimationFrame(advancePlayback);
    });
});
header.querySelector('.animation-controls')!.prepend(clipControls.element);
const sharedTickButton = panel.querySelector<HTMLButtonElement>('#animation-shared-tick-preview')!;
sharedTickButton.onclick = () => {
    const enabled = sharedTickButton.getAttribute('aria-pressed') !== 'true';
    sharedTickButton.setAttribute('aria-pressed', String(enabled));
    void enqueue(async () => {
        if (!await settle()) return;
        setSharedTickPreview(enabled ? exportSharedTicks : undefined);
        previewAnimation(root); changed(false);
    });
};

function editChannel(): GraphChannel { return channelSelect.value.split(':')[0] as GraphChannel; }
// The active clip's loop, so handles across it are shown and edited as playback uses them.
function loopTicks(): number | undefined {
    const project = animationProjectData(root), clip = animationData(root);
    return project && clip ? clipLoopTicks(project, clip) : undefined;
}
function visibleKeys(track: AnimationTrack): AnimationKey[] { return channelKeys(track.keys, editChannel()); }
function hasGraph(track: AnimationTrack | undefined): track is AnimationTrack { return graphMode && !!track && visibleKeys(track).length > 0; }
function graphLayout(track: AnimationTrack | undefined): GraphLayout | undefined {
    if (!hasGraph(track)) return undefined;
    const [channel, axis] = channelSelect.value.split(':');
    const layout = animationGraphLayout(track, channel as GraphChannel, Number(axis), animationData(root)?.tickRate, graphOverlay, graphNormalize, loopTicks(),
        { height: graphRowHeight, pixelsPerTick, held: heldRanges?.get(track.id) });
    heldRanges?.set(track.id, layout.ranges);
    return layout;
}
function placeRows(): void {
    const graphs = timelineRows.map(row => hasGraph(timelineTracks.get(row.id))), count = graphs.filter(Boolean).length;
    graphRowHeight = Math.max(graphHeight, Math.floor((timelineScroll.clientHeight - 28 - (graphs.length - count) * 28) / Math.max(1, count)));
    rowTops = [0];
    for (const [index, graph] of graphs.entries()) rowTops.push(rowTops[index] + (graph ? graphRowHeight : 28));
    rows.style.height = `${rowTops[graphs.length]}px`;
}
function rowAt(top: number): number {
    const next = rowTops.findIndex(start => start > top);
    return Math.max(0, (next < 0 ? rowTops.length : next) - 1);
}
function pickGraphChannel(channel: GraphChannel, axis = Number(channelSelect.value.split(':')[1])): void {
    cancelScrub?.();
    channelSelect.value = `${channel}:${channel === 'all' ? 0 : axis}`;
    syncAnimationPanel();
}
function syncRowValues(row: HTMLElement): void {
    const track = timelineTracks.get(row.dataset.id!);
    if (hasGraph(track)) syncGraphValues(row, track, editChannel(), animationSession(root).tick, animationData(root)?.tickRate, loopTicks());
}
// Selected keys whose own or next segment runs on value handles, with the channels their handle type applies to.
function bezierKeyEntries() {
    const channel = editChannel(), bezier = (keys: AnimationKey[], index: number) => index > 0 && index < keys.length && keyCurve(keys[index], channel) === 'bezier';
    return selectedKeyEntries().flatMap(entry => {
        const keys = visibleKeys(entry.track), index = keys.indexOf(entry.key);
        if (!bezier(keys, index) && !bezier(keys, index + 1)) return [];
        return [{ ...entry, channels: (channel === 'all' ? animationChannels : [channel]).filter(other => keyHasChannel(entry.key, other)) }];
    });
}

function setPanelHeight(height: number): void {
    const maximum = Math.max(120, window.innerHeight - document.getElementById('menu-bar')!.offsetHeight - 120);
    const next = Math.max(120, Math.min(maximum, height));
    document.body.style.setProperty('--animation-panel-height', `${next}px`);
    resizer.setAttribute('aria-valuemax', String(maximum));
    resizer.setAttribute('aria-valuenow', String(next));
}
window.addEventListener('resize', () => {
    setPanelHeight(parseFloat(document.body.style.getPropertyValue('--animation-panel-height')) || 360);
    syncAnimationPanel();
});
setPanelHeight(360);
resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); resizer.focus();
    const startY = event.clientY, startHeight = panel.offsetHeight;
    resizer.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-details');
    const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== event.pointerId) return;
        setPanelHeight(startHeight + startY - moveEvent.clientY);
        window.dispatchEvent(new Event('resize'));
    };
    const stop = () => {
        document.body.classList.remove('resizing-details');
        resizer.removeEventListener('pointermove', move);
        resizer.removeEventListener('lostpointercapture', stop);
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('lostpointercapture', stop);
});
resizer.addEventListener('keydown', event => {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    setPanelHeight(event.key === 'Home' ? 120 : event.key === 'End' ? window.innerHeight
        : panel.offsetHeight + (event.key === 'ArrowUp' ? 10 : -10));
    window.dispatchEvent(new Event('resize'));
});

function syncPlaybackButton(): void {
    pauseButton.textContent = playing ? '\uE12E' : '\uE13C';
    pauseButton.title = playing ? '일시정지' : '재생';
    pauseButton.setAttribute('aria-label', pauseButton.title);
    pauseButton.setAttribute('aria-pressed', String(playing));
    syncAnimationGhost();
}

function syncAnimationGhost(): void {
    const { enabled, tick } = animationSession(root);
    showAnimationGhost(root, ghostShown && !playing && enabled && tick > 0 ? tick - 1 : undefined);
}

function pausePlayback(): void {
    playing = false;
    stopSounds();
    cancelAnimationFrame(playbackFrame);
    playbackFrame = 0;
    syncPlaybackButton();
}

function advancePlayback(now: number): void {
    playbackFrame = 0;
    const session = animationSession(root);
    if (!playing || !session.enabled) { pausePlayback(); return; }
    // A frame timestamp can precede a playback restart within that same frame.
    now = Math.max(now, playbackStartedAt);
    const rate = animationData(root)!.tickRate ?? ticksPerSecond;
    const tick = playbackTick(now, rate);
    try {
        const previousTick = session.tick, seconds = playbackStartSeconds + (now - playbackStartedAt) / 1000;
        const finished = previewAnimationPlayback(root, tick, seconds);
        playAnimationSounds(root.userData.animation, animationData(root), soundSeconds, seconds, sound => animationEventPlacementAt(root, sound).pos);
        soundSeconds = seconds;
        if (session.tick !== previousTick) animationTimeChanged();
        else notifyAnimationPreview(false);
        if (finished) { pausePlayback(); return; }
    } catch (error) { pausePlayback(); report(error); return; }
    playbackFrame = requestAnimationFrame(advancePlayback);
}

function playbackTick(now: number, rate: number): number {
    const tick = playbackStartTick + (now - playbackStartedAt) * rate / 1000;
    return tick;
}

async function settle(): Promise<boolean> {
    pausePlayback();
    const current = revision;
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement && (activeElement.matches('input, textarea, select') || activeElement.isContentEditable)) activeElement.blur();
    closeColorPicker(); // a text color is keyed when its picker closes, so close it before the tick moves
    window.dispatchEvent(new Event('pde:finish-transform'));
    await flushProjectEdits(flushAnimationEdits);
    return current === revision;
}
function report(error: unknown): void { window.alert(error instanceof Error ? error.message : String(error)); }
async function flushAnimationEdits(): Promise<void> {
    let current: Promise<void>;
    do { current = pending; await current; } while (current !== pending);
    startProjectEdit(flushAnimationEdits);
}
function enqueue(action: () => void | Promise<void>): Promise<void> {
    const current = revision;
    pending = pending.then(() => { if (current === revision) return action(); }).catch(report);
    queueProjectEdit(flushAnimationEdits);
    const operation = pending;
    void operation.then(() => { if (operation === pending) startProjectEdit(flushAnimationEdits); });
    return pending;
}

function adjacentKeyTick(direction: -1 | 1): number | undefined {
    const tick = animationSession(root).tick;
    let target: number | undefined;
    const visit = (keyTick: number) => {
        if ((keyTick - tick) * direction <= 0) return;
        if (target === undefined || Math.abs(keyTick - tick) < Math.abs(target - tick)) target = keyTick;
    };
    const primary = animationData(root);
    for (const track of primary?.tracks ?? []) for (const key of visibleKeys(track)) visit(key.tick);
    if (primary && !graphMode) for (const clip of animationLayers(root.userData.animation)) {
        for (const start of primary.layerTimings?.find(timing => timing.id === (clip.id ?? 'default'))?.starts ?? []) visit(start);
    }
    return target;
}

function renderTimelineRuler(): void {
    ruler.replaceChildren();
    const magnitude = 10 ** Math.floor(Math.log10(60 / pixelsPerTick));
    const step = Math.max(1, [1, 2, 5, 10].find(value => value * magnitude * pixelsPerTick >= 60)! * magnitude);
    timelineScroll.style.setProperty('--animation-grid-step', `${step * pixelsPerTick}px`);
    const first = Math.max(0, Math.floor(timelineScroll.scrollLeft / pixelsPerTick / step) * step);
    const last = Math.min(timelineEnd, (timelineScroll.scrollLeft + timelineScroll.clientWidth) / pixelsPerTick + step);
    for (let tick = first; tick <= last; tick += step) {
        const label = document.createElement('span');
        label.textContent = String(tick); label.style.left = `${tick * pixelsPerTick}px`;
        ruler.append(label);
    }
    const playhead = document.createElement('div');
    playhead.className = 'animation-playhead';
    ruler.append(playhead);
    if (lastKeyTick > 0) {
        const end = document.createElement('div');
        end.className = 'animation-end-marker';
        end.style.left = `${lastKeyTick * pixelsPerTick}px`;
        end.title = `재생 종료 · ${lastKeyTick}틱`;
        ruler.append(end);
    }
    timelineScroll.style.setProperty('--animation-end-left', lastKeyTick > 0 ? `${lastKeyTick * pixelsPerTick}px` : '100%');
}

function revealCurrentTick(): void {
    const position = animationSession(root).tick * pixelsPerTick;
    const width = Math.max(1, timelineScroll.clientWidth - 238);
    if (position < timelineScroll.scrollLeft || position > timelineScroll.scrollLeft + width) {
        timelineScroll.scrollLeft = Math.max(0, position - width / 4);
    }
}

function setSelectedKeys(keys: Iterable<{ id: string; tick: number }>): boolean {
    const next = new Map<string, Set<number>>();
    for (const { id, tick } of keys) {
        if (!next.has(id)) next.set(id, new Set());
        next.get(id)!.add(tick);
    }
    if (next.size === selectedKeys.size && [...next].every(([id, ticks]) => ticks.size === selectedKeys.get(id)?.size
        && [...ticks].every(tick => selectedKeys.get(id)!.has(tick)))) return false;
    selectedKeys = next;
    return true;
}

function selectedKeyEntries() {
    return (animationData(root)?.tracks ?? []).flatMap(track => track.keys
        .filter(key => selectedKeys.get(track.id)?.has(key.tick) && (editChannel() === 'all' || keyHasChannel(key, editChannel() as AnimationChannel))).map(key => ({ track, key, tick: key.tick })));
}

function selectKeyParts(anchorMode: 'default' | 'center' = 'default'): void {
    const groups = new Set<string>(), objects = new Set<string>(), rig: string[] = [];
    const parts = new Set<string>(), rigNodes = rigNodeIds(root);
    for (const track of animationData(root)?.tracks ?? []) {
        if (!selectedKeys.has(track.id)) continue;
        if (track.type === 'group') groups.add(track.id);
        else if (track.type === 'object') {
            if (!root.userData.objectUuidToInstance?.has(track.id)) continue;
            objects.add(track.id);
        } else {
            if (!rigNodes.has(track.id)) continue;
            rig.push(track.id);
        }
        parts.add(track.id);
    }
    if (anchorMode === 'default' && parts.size === selectionIds.size && [...parts].every(id => selectionIds.has(id))) return;
    const primary = selectionPrimary;
    const keepPrimary = primary?.type === 'group' ? groups.has(primary.id)
        : primary?.type === 'object' && objects.has(primary.uuid);
    const firstId = selectedKeys.keys().next().value;
    const explicitPrimary: PrimarySelection | null = anchorMode === 'center' ? null : keepPrimary ? primary
        : groups.has(firstId) ? { type: 'group', id: firstId }
            : objects.has(firstId) ? { type: 'object', uuid: firstId } : null;
    // The display selection's event drops the keys of parts it does not hold, bones too; they are selected right after, so keep the keys.
    const keys = structuredClone(selectedKeys);
    root.userData.replaceSelectionWithGroupsAndObjects?.(groups, objects, { anchorMode, explicitPrimary });
    if (rig.length || selectedRigNodes().length) selectRigNodes(rig, { keepDisplays: true });
    selectedKeys = new Map([...keys].filter(([id]) => parts.has(id)));
}

function selectKey(id: string, tick: number, additive: boolean, preserve = false): void {
    const selected = selectedKeys.get(id)?.has(tick);
    if (preserve && !additive && selected) return;
    if (!additive && (!preserve || !selected)) selectedKeys.clear();
    if (!selectedKeys.has(id)) selectedKeys.set(id, new Set());
    if (additive && selected) selectedKeys.get(id)!.delete(tick);
    else selectedKeys.get(id)!.add(tick);
    if (!selectedKeys.get(id)!.size) selectedKeys.delete(id);
    selectKeyParts();
}

function captureTimelineDrag(event: PointerEvent) {
    event.preventDefault();
    cancelScrub?.();
    const drag = { clientX: event.clientX, clientY: event.clientY, released: false, canceled: false,
        rollback: undefined as (() => void) | undefined };
    let cleaned = false;
    const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        drag.released = true;
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancelPointer, true);
        window.removeEventListener('keydown', escape, true);
        timelineScroll.removeEventListener('lostpointercapture', cancelPointer);
        if (timelineScroll.hasPointerCapture(event.pointerId)) timelineScroll.releasePointerCapture(event.pointerId);
        if (cancelScrub === cancel) cancelScrub = undefined;
        const rescale = !!heldRanges?.size;
        heldRanges = undefined;
        if (rescale) syncAnimationPanel();
    };
    const cancel = () => { drag.canceled = true; cleanup(); drag.rollback?.(); };
    const cancelPointer = (next: PointerEvent) => { if (next.pointerId === event.pointerId) cancel(); };
    const move = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        drag.clientX = next.clientX; drag.clientY = next.clientY;
    };
    const up = (next: PointerEvent) => {
        if (next.pointerId !== event.pointerId) return;
        move(next); cleanup();
    };
    const escape = (next: KeyboardEvent) => {
        if (next.key !== 'Escape') return;
        next.preventDefault(); next.stopPropagation(); cancel();
    };
    cancelScrub = cancel;
    heldRanges = new Map();
    // Capture on the scroll container because selecting or moving a key replaces the rows.
    timelineScroll.setPointerCapture(event.pointerId);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancelPointer, true);
    window.addEventListener('keydown', escape, true);
    timelineScroll.addEventListener('lostpointercapture', cancelPointer);
    return Object.assign(drag, { cleanup });
}

// value: a graph diamond, which also moves its key's value on that axis.
function beginKeyDrag(event: PointerEvent, id: string, tick: number, value?: { axis: number; unitsPerPixel: number }): void {
    if (event.button !== 0 || !event.isPrimary || matchesPointerShortcut(event, 'boxSelect')) return;
    const startX = event.clientX, startY = event.clientY, startScroll = timelineScroll.scrollLeft;
    const additive = matchesPointerShortcut(event, 'multiSelect');
    const drag = captureTimelineDrag(event);
    void enqueue(async () => {
        try {
            if (drag.canceled || !await settle() || drag.canceled) return;
            const data = animationData(root);
            if (!data?.tracks.some(track => track.id === id && track.keys.some(key => key.tick === tick)) || !animationSession(root).enabled) return;
            selectKey(id, tick, additive, true);
            if (!selectedKeys.get(id)?.has(tick)) { syncAnimationPanel(); panel.focus(); return; }
            if (value) channelSelect.value = `${editChannel()}:${value.axis}`;
            previewAnimation(root, tick); changed(false); panel.focus();
            const entries = selectedKeyEntries();
            const tracks = new Set(entries.map(entry => entry.track));
            const originals = new Map([...tracks].map(track => [track, structuredClone(track.keys)]));
            const minimum = entries.reduce((minimum, entry) => Math.min(minimum, entry.tick), tick);
            const selectionBefore = structuredClone(selectedKeys);
            const before = captureAnimationSnapshot(root)!;
            drag.rollback = () => {
                if (animationData(root) !== data) return;
                restoreAnimationSnapshot(root, before);
                selectedKeys = selectionBefore; previewAnimation(root, tick); changed(false);
            };
            let delta = 0, shift = 0;
            while (!drag.canceled && animationData(root) === data && animationSession(root).enabled) {
                let next = Math.max(-minimum, Math.round((drag.clientX - startX + timelineScroll.scrollLeft - startScroll) / pixelsPerTick));
                const canMove = entries.every(entry => Number.isSafeInteger(entry.tick + next)
                    && !originals.get(entry.track)!.some(other => other.tick === entry.tick + next
                        && !entries.some(moving => moving.track === entry.track && moving.tick === other.tick)
                        && (editChannel() === 'all' || keyHasChannel(other, editChannel() as AnimationChannel))));
                // A few pixels of vertical slack keep a tick drag from nudging the value.
                const dy = startY - drag.clientY, nextShift = value && Math.abs(dy) >= 4 ? dy * value.unitsPerPixel : 0;
                if (canMove && next !== delta || nextShift !== shift) {
                    if (canMove) delta = next;
                    shift = nextShift;
                    if (editChannel() === 'all') {
                        for (const entry of entries) entry.key.tick = entry.tick + delta;
                        for (const track of tracks) track.keys.sort((a, b) => a.tick - b.tick);
                    } else {
                        for (const track of tracks) {
                            track.keys = structuredClone(originals.get(track)!);
                            removeKeyChannels(track, new Set(entries.filter(entry => entry.track === track).map(entry => entry.tick)), editChannel());
                        }
                        for (const entry of entries) mergeAnimationKey(entry.track, { ...shiftKeyValue(copyKeyChannels(entry.key, editChannel()), value?.axis, shift, value?.unitsPerPixel), tick: entry.tick + delta });
                    }
                    setSelectedKeys(entries.map(entry => ({ id: entry.track.id, tick: entry.tick + delta })));
                    previewAnimation(root, tick + delta); changed(false);
                }
                if (drag.released) break;
                await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            }
            if (!drag.canceled && animationData(root) === data && (delta !== 0 || shift !== 0)) {
                const after = captureAnimationSnapshot(root)!;
                recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
            }
        } catch (error) { drag.rollback?.(); throw error; }
        finally { drag.cleanup(); }
    });
}

// One axis of `key` (its values and split entry values) moved by `delta`, rounded to the graph's pixel precision; expressions stay.
function shiftKeyValue(key: AnimationKey, axis = 0, delta = 0, unitsPerPixel = 1): AnimationKey {
    const channel = editChannel();
    if (!delta || channel === 'all') return key;
    const step = 10 ** Math.floor(Math.log10(unitsPerPixel)), digits = Math.min(20, Math.max(0, -Math.log10(step)));
    for (const field of ['values', 'pre'] as const) {
        if (field === 'pre' && !key.pre?.[channel]) continue;
        const vector = [...(key[field]?.[channel] ?? keyChannelValues(key, channel, key.tick, animationData(root)?.tickRate))] as AnimationVector;
        const current = vector[axis];
        if (typeof current === 'string') continue;
        vector[axis] = Number((Math.round((current + delta) / step) * step).toFixed(digits));
        (key[field] ??= {})[channel] = vector;
    }
    return key;
}

function recordKeyEdit(before: NonNullable<ReturnType<typeof captureAnimationSnapshot>>): void {
    previewAnimation(root);
    const after = captureAnimationSnapshot(root)!;
    recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
    changed(false);
}

function editAnimation(action: () => void, focus?: string): void {
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle() || !animationSession(root).enabled) return;
        const before = captureAnimationSnapshot(root)!;
        try {
            action(); recordKeyEdit(before);
            if (focus) (rows.querySelector<HTMLElement>(focus) ?? panel).focus();
        }
        catch (error) { restoreAnimationSnapshot(root, before); changed(); throw error; }
    });
}

function syncKeyValues(): void {
    const channel = editChannel(), entries = selectedKeyEntries();
    keyValues.hidden = channel === 'all' || !entries.length;
    if (channel === 'all' || !entries.length) return;
    const preEnabled = keyValues.querySelector<HTMLInputElement>('#animation-pre-enabled')!;
    preEnabled.checked = entries.every(({ key }) => !!key.pre?.[channel]);
    keyValues.querySelector<HTMLElement>('.animation-pre-values')!.hidden = !preEnabled.checked;
    for (const input of keyValues.querySelectorAll<HTMLInputElement>('[data-animation-axis], [data-animation-pre]')) {
        if (document.activeElement === input) continue;
        const pre = input.dataset.animationPre !== undefined, axis = Number(input.dataset.animationPre ?? input.dataset.animationAxis);
        const values = entries.map(({ key }) => String((pre ? key.pre?.[channel] : key.values?.[channel])?.[axis]
            ?? key.values?.[channel]?.[axis] ?? keyChannelValues(key, channel, key.tick, animationData(root)?.tickRate)[axis]));
        input.value = values.every(value => value === values[0]) ? values[0] : '';
        input.placeholder = input.value ? '' : '여러 값';
        input.title = channel === 'rotation' ? '회전 각도(도). 360·720 등 회전수 또는 시간 기반 수식을 입력합니다.' : '숫자 또는 시간 기반 수식';
    }
}

for (const input of keyValues.querySelectorAll<HTMLInputElement>('[data-animation-axis], [data-animation-pre]')) {
    input.onchange = () => {
        const source = input.value.trim(), pre = input.dataset.animationPre !== undefined;
        const axis = Number(input.dataset.animationPre ?? input.dataset.animationAxis);
        editAnimation(() => {
            const channel = editChannel();
            if (channel === 'all' || !source) throw new Error('키 값을 입력해 주세요.');
            const value = Number.isFinite(Number(source)) ? Number(source) : source;
            for (const { key, track } of selectedKeyEntries()) {
                const fallback = keyChannelValues(key, channel, key.tick, animationData(root)?.tickRate);
                if (typeof value === 'string') animationExpression(value, key.tick, animationData(root)?.tickRate, 0, fallback[axis]);
                if (typeof value === 'number' && !Number.isFinite(Math.fround(value))) throw new Error('키 값이 너무 큽니다.');
                const field = pre ? 'pre' : 'values';
                const vector = key[field]?.[channel] ?? [...(key.values?.[channel] ?? fallback)] as AnimationVector;
                vector[axis] = value;
                (key[field] ??= {})[channel] = vector;
                if (!pre && key.tick === 0) offsetAnimationChannel(track, channel, fallback,
                    keyChannelValues(key, channel, 0, animationData(root)?.tickRate));
            }
        });
    };
    input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
}
keyValues.querySelector<HTMLInputElement>('#animation-pre-enabled')!.onchange = event => {
    const enabled = (event.target as HTMLInputElement).checked;
    editAnimation(() => {
        const channel = editChannel();
        if (channel === 'all') return;
        for (const { key } of selectedKeyEntries()) {
            if (enabled) (key.pre ??= {})[channel] = [...(key.values?.[channel] ?? keyChannelValues(key, channel, key.tick, animationData(root)?.tickRate))] as AnimationVector;
            else if (key.pre) delete key.pre[channel];
        }
    });
};

// Keys whose incoming segment the selection edits; in the graph, a first key stands for the segment it starts.
function selectedSegmentEntries() {
    return selectedKeyEntries().map(entry => ({ ...entry,
        key: graphMode && visibleKeys(entry.track).indexOf(entry.key) === 0 ? visibleKeys(entry.track)[1] : entry.key }))
        .filter(({ track, key }) => key && visibleKeys(track).indexOf(key) > 0);
}

async function connectSelectedKeys(connected: boolean): Promise<void> {
    if (!await settle()) return;
    const entries = selectedSegmentEntries().filter(({ key }) => connected ? keyCurve(key, editChannel()) === 'step' : keyCurve(key, editChannel()) !== 'step');
    if (!entries.length) return;
    const before = captureAnimationSnapshot(root)!;
    for (const { key } of entries) {
        setKeyCurve(key, editChannel(), connected ? undefined : 'step');
    }
    recordKeyEdit(before); panel.focus();
}

function curveControlSelector(tick: number, target: CurveTarget): string {
    return typeof target === 'number' ? `.animation-curve-handle[data-tick="${tick}"][data-handle="${target}"]`
        : `.animation-curve-handle[data-tick="${tick}"][data-point="${target.point}"]${target.handle ? `[data-side="${target.handle}"]` : '.animation-curve-point'}`;
}

function beginCurveDrag(event: PointerEvent, id: string, tick: number, target: CurveTarget, layout: GraphLayout): void {
    if (event.button !== 0 || !event.isPrimary || matchesPointerShortcut(event, 'boxSelect')) return;
    event.stopPropagation();
    const startX = event.clientX, startY = event.clientY, startScroll = timelineScroll.scrollLeft;
    const drag = captureTimelineDrag(event);
    void enqueue(async () => {
        try {
            if (drag.canceled || !await settle() || drag.canceled) return;
            const data = animationData(root), track = data?.tracks.find(track => track.id === id);
            const keys = track && visibleKeys(track);
            const index = keys?.findIndex(key => key.tick === tick) ?? -1;
            if (!track || index < 0 || !animationSession(root).enabled) return;
            selectKey(id, tick, false, true);
            changed(false); panel.focus();
            if (index < 1 || !selectedKeys.get(id)?.has(tick)) return;
            const key = keys[index], previous = keys[index - 1];
            const interpolation = keyCurve(key, editChannel());
            if (interpolation === 'step' || interpolation === 'bezier') return;
            const original = JSON.stringify(interpolation);
            const before = captureAnimationSnapshot(root)!;
            const width = (key.tick - previous.tick) * pixelsPerTick;
            const height = layout.y(layout.value(key)) - layout.y(layout.value(previous));
            drag.rollback = () => { if (animationData(root) === data) { restoreAnimationSnapshot(root, before); previewAnimation(root); changed(false); } };
            let lastX = 0, lastY = 0;
            while (!drag.canceled && animationData(root) === data && animationSession(root).enabled) {
                const dx = drag.clientX - startX + timelineScroll.scrollLeft - startScroll, dy = drag.clientY - startY;
                if (dx !== lastX || dy !== lastY) {
                    lastX = dx; lastY = dy;
                    // Back at the start, restore the exact original so an untouched preset stays a preset.
                    setKeyCurve(key, editChannel(), dx === 0 && dy === 0 ? interpolation
                        : moveCurveControl(interpolation, target, dx / width, dy / (Math.abs(height) > 1e-6 ? height : layout.y(layout.maximum) - layout.y(layout.minimum))));
                    previewAnimation(root); changed(false);
                }
                if (drag.released) break;
                await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            }
            if (!drag.canceled && animationData(root) === data && JSON.stringify(keyCurve(key, editChannel())) !== original) recordKeyEdit(before);
            const control = drag.canceled ? null : rows.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] ${curveControlSelector(tick, target)}`);
            (control ?? panel).focus();
        } catch (error) { drag.rollback?.(); throw error; }
        finally { drag.cleanup(); }
    });
}

// Applies one edit to the curves entering the given keys as one undo step, then focuses the control `focus` names in the first.
function editKeyCurves(targets: Array<{ id: string; tick: number }>, edit: (curve: AnimationCurve | undefined) => AnimationCurve | undefined,
    focus: (tick: number) => string, selectTick?: number): void {
    void enqueue(async () => {
        if (!await settle()) return;
        const edits = targets.flatMap(({ id, tick }) => {
            const track = animationData(root)?.tracks.find(track => track.id === id), keys = track && visibleKeys(track);
            const index = keys?.findIndex(key => key.tick === tick) ?? -1;
            if (!keys || index < 1) return [];
            const key = keys[index], curve = keyCurve(key, editChannel());
            const next = curve === 'step' || curve === 'bezier' ? curve : edit(curve);
            return JSON.stringify(next) === JSON.stringify(curve) ? [] : [{ id, tick, key, next }];
        });
        if (!edits.length) return;
        if (selectTick !== undefined) selectKey(edits[0].id, selectTick, false, true);
        const before = captureAnimationSnapshot(root)!;
        for (const { key, next } of edits) setKeyCurve(key, editChannel(), next);
        recordKeyEdit(before);
        (rows.querySelector<HTMLElement>(`[data-id="${CSS.escape(edits[0].id)}"] ${focus(edits[0].tick)}`) ?? panel).focus();
    });
}

function editCurveHandle(id: string, tick: number, target: CurveTarget, dx: number, dy: number): void {
    editKeyCurves([{ id, tick }], curve => moveCurveControl(curve, target, dx, dy), () => curveControlSelector(tick, target), tick);
}

const keySelector = (id: string, tick: number, axis: number) => `[data-id="${CSS.escape(id)}"] .animation-key[data-tick="${tick}"][data-axis="${axis}"]`;
const valueHandleSelector = (id: string, tick: number, axis: number, side: HandleSide) =>
    `[data-id="${CSS.escape(id)}"] .animation-value-handle[data-tick="${tick}"][data-axis="${axis}"][data-value-side="${side}"]`;

function nudgeKeyValue(id: string, tick: number, axis: number, delta: number, unitsPerPixel: number): void {
    editAnimation(() => {
        const key = animationData(root)?.tracks.find(track => track.id === id)?.keys.find(entry => entry.tick === tick);
        if (key) shiftKeyValue(key, axis, delta, unitsPerPixel);
    }, keySelector(id, tick, axis));
}

function setValueHandle(id: string, tick: number, axis: number, side: HandleSide, position: [number, number]): void {
    editAnimation(() => {
        const track = animationData(root)?.tracks.find(entry => entry.id === id), key = track?.keys.find(entry => entry.tick === tick);
        if (track && key && editChannel() !== 'all') moveKeyHandle(track.keys, key, editChannel() as AnimationChannel, axis, side, position, animationData(root)?.tickRate, loopTicks());
    }, valueHandleSelector(id, tick, axis, side));
}

function beginValueHandleDrag(event: PointerEvent, id: string, tick: number, axis: number, side: HandleSide, layout: GraphLayout): void {
    if (event.button !== 0 || !event.isPrimary || matchesPointerShortcut(event, 'boxSelect')) return;
    event.stopPropagation();
    const startX = event.clientX, startY = event.clientY, startScroll = timelineScroll.scrollLeft;
    const drag = captureTimelineDrag(event);
    void enqueue(async () => {
        try {
            if (drag.canceled || !await settle() || drag.canceled) return;
            const data = animationData(root), track = data?.tracks.find(entry => entry.id === id), channel = editChannel();
            const key = track?.keys.find(entry => entry.tick === tick);
            if (!track || !key || channel === 'all' || !animationSession(root).enabled) return;
            changed(false); // holds the row's range before the handle moves
            // The pointer maps through the layout at the start, so the row rescaling around the moving handle does not feed back.
            const period = loopTicks(), [startTick, startValue] = channelHandles(track.keys, channel, data!.tickRate, period)[channelKeys(track.keys, channel).indexOf(key)][side][axis];
            const original = JSON.stringify(key.handles), before = captureAnimationSnapshot(root)!;
            drag.rollback = () => { if (animationData(root) === data) { restoreAnimationSnapshot(root, before); previewAnimation(root); changed(false); } };
            let lastX = 0, lastY = 0;
            while (!drag.canceled && animationData(root) === data && animationSession(root).enabled) {
                const dx = drag.clientX - startX + timelineScroll.scrollLeft - startScroll, dy = drag.clientY - startY;
                if (dx !== lastX || dy !== lastY) {
                    lastX = dx; lastY = dy;
                    moveKeyHandle(track.keys, key, channel, axis, side, [startTick + dx / pixelsPerTick, startValue - dy * layout.unitsPerPixel(axis)], data!.tickRate, period);
                    previewAnimation(root); changed(false);
                }
                if (drag.released) break;
                await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            }
            if (!drag.canceled && animationData(root) === data && JSON.stringify(key.handles) !== original) recordKeyEdit(before);
            if (!drag.canceled) (rows.querySelector<HTMLElement>(valueHandleSelector(id, tick, axis, side)) ?? panel).focus();
        } catch (error) { drag.rollback?.(); throw error; }
        finally { drag.cleanup(); }
    });
}

// Without x, each curve gets a point in its widest span.
function addCurvePoints(targets: Array<{ id: string; tick: number }>, x?: number, selectTick?: number): void {
    let point: number | undefined;
    editKeyCurves(targets, curve => {
        const old = toBezierCurve(curve).points, next = insertCurvePoint(curve, x);
        // A conversion without a new point would silently turn a preset into points.
        if (next.points.length === old.length) return curve;
        point ??= next.points.findIndex((entry, index) => entry.x !== old[index]?.x);
        return next;
    }, tick => curveControlSelector(tick, { point: point! }), selectTick);
}

function removeCurvePointAt(id: string, tick: number, point: number): void {
    editKeyCurves([{ id, tick }], curve => removeCurvePoint(curve, point), () => curveControlSelector(tick, { point: point - 1 }), tick);
}

function beginKeyBoxSelection(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || !matchesPointerShortcut(event, 'boxSelect')
        || (event.target as HTMLElement).closest('.animation-ruler, .animation-part')) return;
    const rect = timelineScroll.getBoundingClientRect();
    if (event.clientX < rect.left + 220 || event.clientX >= rect.left + timelineScroll.clientWidth
        || event.clientY >= rect.top + timelineScroll.clientHeight) return;
    const startX = event.clientX + timelineScroll.scrollLeft, startY = event.clientY + timelineScroll.scrollTop;
    const additive = matchesPointerShortcut(event, 'multiSelect');
    const drag = captureTimelineDrag(event);
    const box = document.createElement('div'); box.className = 'animation-selection-box';
    void enqueue(async () => {
        try {
            if (drag.canceled || !await settle() || drag.canceled) return;
            const data = animationData(root), before = structuredClone(selectedKeys);
            const previous = additive ? selectedKeyEntries().map(entry => ({ id: entry.track.id, tick: entry.tick })) : [];
            drag.rollback = () => {
                if (animationData(root) !== data) return;
                selectedKeys = before; selectKeyParts(); syncAnimationPanel();
            };
            panel.append(box); panel.focus();
            while (!drag.canceled && animationData(root) === data && animationSession(root).enabled) {
                const bounds = timelineScroll.getBoundingClientRect();
                const viewportTop = ruler.getBoundingClientRect().bottom;
                const viewportBottom = bounds.top + timelineScroll.clientHeight;
                const edge = Math.min(48, (viewportBottom - viewportTop) / 3);
                if (!drag.released && Math.hypot(drag.clientX - event.clientX, drag.clientY - event.clientY) >= 4
                    && drag.clientX >= bounds.left + 220 && drag.clientX < bounds.left + timelineScroll.clientWidth) {
                    timelineScroll.scrollTop += drag.clientY < viewportTop + edge
                        ? -Math.min(12, Math.ceil((viewportTop + edge - drag.clientY) / 4))
                        : drag.clientY > viewportBottom - edge ? Math.min(12, Math.ceil((drag.clientY - viewportBottom + edge) / 4)) : 0;
                }
                const left = Math.min(startX - timelineScroll.scrollLeft, drag.clientX);
                const right = Math.max(startX - timelineScroll.scrollLeft, drag.clientX);
                const top = Math.min(startY - timelineScroll.scrollTop, drag.clientY);
                const bottom = Math.max(startY - timelineScroll.scrollTop, drag.clientY);
                const visibleLeft = Math.max(bounds.left + 220, left), visibleTop = Math.max(viewportTop, top);
                Object.assign(box.style, { left: `${visibleLeft}px`, top: `${visibleTop}px`,
                    width: `${Math.max(0, Math.min(bounds.left + timelineScroll.clientWidth, right) - visibleLeft)}px`,
                    height: `${Math.max(0, Math.min(viewportBottom, bottom) - visibleTop)}px` });
                const keys = [...previous];
                const rowTop = rows.getBoundingClientRect().top;
                const laneLeft = ruler.getBoundingClientRect().left + ruler.clientLeft;
                // Virtual rows outside the viewport still belong to the selection rectangle.
                const radius = 10 / Math.SQRT2;
                const first = rowAt(top - rowTop - radius), last = Math.min(timelineRows.length - 1, rowAt(bottom - rowTop + radius));
                for (let index = first; index <= last; index++) {
                    const id = timelineRows[index].id, track = timelineTracks.get(id);
                    if (!track) continue;
                    const graph = graphLayout(track);
                    for (const key of visibleKeys(track)) {
                        const x = laneLeft + key.tick * pixelsPerTick;
                        const hit = (graph?.axes ?? [0]).some(axis => {
                            const y = rowTop + rowTops[index] + (graph ? graph.y(graph.value(key, axis), axis) : 14);
                            return y - radius <= bottom && y + radius >= top;
                        });
                        if (x - radius <= right && x + radius >= left && hit) keys.push({ id, tick: key.tick });
                    }
                }
                if (setSelectedKeys(keys)) { selectKeyParts('center'); syncAnimationPanel(); }
                if (drag.released) break;
                await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            }
        } catch (error) { drag.rollback?.(); throw error; }
        finally { box.remove(); drag.cleanup(); }
    });
}

export function syncAnimationPanel(): void {
    const session = animationSession(root), data = animationData(root);
    const visibilityChanged = panel.hidden === session.enabled;
    panel.hidden = !session.enabled;
    document.body.classList.toggle('animation-active', session.enabled);
    button?.setAttribute('aria-pressed', String(session.enabled));
    const hasCamera = !!animationCameraObject(root);
    if (!hasCamera) setAnimationCameraPreview(root, false);
    cameraPreviewInput.checked = isAnimationCameraPreview(root);
    cameraPreviewInput.disabled = !hasCamera;
    const cameraId = animationCameraObject(root);
    cameraRestoreButton.disabled = !cameraId || root.userData.objectNames?.get(cameraId)?.split('[')[0] === animationCameraItem;
    cameraAddButton.title = `현재 시점을 ${session.tick}틱의 카메라 키로 추가 / 같은 틱의 키 갱신 (${getShortcuts('animationCameraKey').join(' / ')})`;
    const target = data?.cameraTarget;
    cameraTargetButton.textContent = target ? `바라보기 해제 (${partName(target)})` : '선택 오브젝트 바라보기';
    cameraTargetButton.title = target ? '카메라가 키의 회전대로 돌게 되돌립니다.' : '선택한 오브젝트의 가운데를 카메라가 계속 바라봅니다. 카메라 키의 회전은 무시됩니다.';
    cameraTargetButton.setAttribute('aria-pressed', String(!!target));
    for (const control of [cameraRetimeButton, cameraTargetButton, cameraShakeInput, cameraShakeRateInput]) control.disabled = !cameraId;
    if (document.activeElement !== cameraShakeInput) cameraShakeInput.value = String(data?.handheld?.amount ?? 0);
    if (document.activeElement !== cameraShakeRateInput) cameraShakeRateInput.value = String(data?.handheld?.frequency ?? 2);
    if (visibilityChanged) window.dispatchEvent(new Event('resize'));
    if (!session.enabled) { syncAnimationGhost(); return; }
    graphButton.setAttribute('aria-pressed', String(graphMode));
    graphChannels.hidden = graphOverlayButton.hidden = graphNormalizeButton.hidden = !graphMode;
    for (const channel of graphChannels.querySelectorAll('button')) channel.setAttribute('aria-pressed', String(channel.dataset.graphChannel === editChannel()));
    graphOverlayButton.disabled = graphNormalizeButton.disabled = editChannel() === 'all';
    graphOverlayButton.setAttribute('aria-pressed', String(graphOverlay));
    graphNormalizeButton.setAttribute('aria-pressed', String(graphNormalize));
    globalInterpolationButton.setAttribute('aria-pressed', String(!!data!.globalInterpolation));
    globalBakeButton.hidden = !data!.globalInterpolation;
    panel.classList.toggle('animation-graph-active', graphMode);
    for (const tab of tabButtons) tab.setAttribute('aria-selected', String(tab.dataset.timelineTab === timelineTab));
    panel.dataset.timelineTab = timelineTab;
    for (const element of panel.querySelectorAll<HTMLElement>('[data-tab]')) element.hidden = element.dataset.tab !== timelineTab;
    channelLabel.hidden = false;
    channelLabel.title = `그래프 다이아몬드: 틱·값 이동 · 선·원형 핸들: 중간 변화 조절 · 사각 핸들: 베지어 값 핸들 · ${getShortcuts('ungroup').join(' / ')}: 앞 구간 끊기 · ${getShortcuts('group').join(' / ')}: 앞 구간 연결`;
    graphButton.title = '키프레임 / 그래프 보기 전환';
    duplicateButton.title = `선택한 키 복제 (${getShortcuts('duplicate').join(' / ')})`;
    deleteButton.title = `선택한 키 삭제 (${getShortcuts('deleteSelection').join(' / ')})`;
    keyOffButton.title = '선택한 키를 잠시 끄기 / 다시 켜기 (꺼진 키는 남아 있지만 미리보기·내보내기에서 빠집니다)';
    mirroredPasteButton.title = `복사한 키를 좌우 반전해 붙여넣기 (${getShortcuts('animationPasteMirrored').join(' / ')})`;
    syncAnimationTime();
    const tracks = new Map(data!.tracks.map(track => [track.id, track]));
    syncTargetFilter();
    expandAddedKeyParents(data!);
    renderAnimationRows(tracks);
    clipControls.sync();
    syncKeyValues();
    particleEditor.sync();
    soundEditor.sync();
}

function syncAnimationTime(): void {
    const session = animationSession(root), data = animationData(root);
    lastKeyTick = data ? animationTimelineEnd(root.userData.animation, data) : 0;
    previousKeyButton.disabled = adjacentKeyTick(-1) === undefined;
    nextKeyButton.disabled = adjacentKeyTick(1) === undefined;
    startButton.disabled = session.tick === 0;
    endButton.disabled = session.tick === lastKeyTick;
    loopButton.disabled = lastKeyTick === 0;
    loopButton.setAttribute('aria-pressed', String(data?.loopMode === 'loop'));
    if (document.activeElement !== zoomValue) zoomValue.value = String(Number((pixelsPerTick / 6 * 100).toFixed(2)));
    timelineEnd = Math.max(timelineEnd, lastKeyTick, session.tick + Math.max(100, timelineScroll.clientWidth / pixelsPerTick));
    for (const track of data!.tracks) timelineEnd = Math.max(timelineEnd, track.keys[track.keys.length - 1]?.tick ?? 0);
    timelineEnd = Math.ceil(timelineEnd / 100) * 100;
    timelineScroll.style.setProperty('--animation-timeline-width', `${timelineEnd * pixelsPerTick + 18}px`);
    if (document.activeElement !== tickInput) {
        tickInput.value = String(session.tick);
        lastValidInputValues.set(tickInput, tickInput.value);
    }
    if (document.activeElement !== tickRateInput) {
        tickRateInput.value = String(data!.tickRate ?? ticksPerSecond);
        lastValidInputValues.set(tickRateInput, tickRateInput.value);
    }
    ruler.setAttribute('aria-valuemax', String(timelineEnd)); ruler.setAttribute('aria-valuenow', String(session.tick));
    ruler.setAttribute('aria-valuetext', `${session.tick}틱 · ${(session.tick / (data!.tickRate ?? ticksPerSecond)).toFixed(2)}초`);
    panel.style.setProperty('--animation-playhead-left', `${session.tick * pixelsPerTick}px`);
    renderTimelineRuler();
    syncAnimationGhost();
}

// Diffs key counts against the last sync so every key-adding path reveals its row; a new clip or project only seeds the counts.
function expandAddedKeyParents(clip: AnimationClip): void {
    const clipId = clip.id ?? 'default', seeding = clipId !== keyCountClip;
    const groups = root.userData.groups ?? new Map(), next = new Map<string, number>();
    for (const track of clip.tracks) {
        next.set(track.id, track.keys.length);
        if (seeding || track.keys.length <= (keyCounts.get(track.id) ?? 0)) continue;
        const rig = findRigNode(root, track.id);
        if (rig) {
            collapsedRigIds.delete(rig.armature.id);
            for (let at = (rig.bone ?? rig.null)?.parent; at; at = rig.armature.bones.find(bone => bone.id === at)?.parent) collapsedRigIds.delete(at);
            continue;
        }
        const seen = new Set<string>();
        let parent: string | null | undefined = track.type === 'group' ? groups.get(track.id)?.parent : root.userData.objectToGroup?.get(track.id);
        for (; parent && !seen.has(parent); parent = groups.get(parent)?.parent) { seen.add(parent); expandedGroupIds.add(parent); }
    }
    keyCountClip = clipId; keyCounts = next;
}

function setRowExpanded(id: string, expanded: boolean): void {
    if (root.userData.groups?.has(id)) { if (expanded) expandedGroupIds.add(id); else expandedGroupIds.delete(id); }
    else if (expanded) collapsedRigIds.delete(id); else collapsedRigIds.add(id);
}

function renderAnimationRows(tracks: Map<string, AnimationTrack>): void {
    const refs = root.userData.objectUuidToInstance ?? new Map();
    const groups = root.userData.groups ?? new Map();
    const filtering = !!targetFilter || !!nameFilter || keyframesOnlyInput.checked;
    setSelectedKeys(selectedKeyEntries().filter(entry => matchesTargetFilter(entry.track.id))
        .map(entry => ({ id: entry.track.id, tick: entry.tick })));
    const visited = new Set<string>();
    const matchingRows = new Set<string>();
    timelineRows = [];
    // Layer rows are not parts, so only part-targeting filters hide them.
    if (!graphMode && !targetFilter && !nameFilter) for (const clip of animationLayers(root.userData.animation)) {
        timelineRows.push({ type: 'clip', id: `clip:${clip.id ?? 'default'}`, depth: 0, clip });
    }
    const visit = (type: 'group' | 'object', id: string, depth: number, visible = true, inheritedAnimation = false): boolean => {
        if (!id || visited.has(id) || !(type === 'group' ? groups : refs).has(id)) return false;
        visited.add(id);
        const row = { type, id, depth, animated: !!tracks.get(id)?.keys.length, inheritedAnimation };
        if (filtering && matchesTargetFilter(id) && (!keyframesOnlyInput.checked || row.animated)) matchingRows.add(id);
        if (visible) timelineRows.push(row);
        let animated = row.animated;
        if (type === 'group') for (const child of groups.get(id).children ?? []) {
            const childId = child.id;
            const childAnimated = visit(child.type, childId, depth + 1,
                visible && expandedGroupIds.has(id), inheritedAnimation || row.animated);
            animated ||= childAnimated;
            if (matchingRows.has(childId)) matchingRows.add(id);
        }
        row.animated = animated;
        return animated;
    };
    for (const entry of root.userData.sceneOrder ?? []) visit(entry.type, entry.id, 0);
    for (const [id, group] of groups) if (!group.parent) visit('group', id, 0);
    for (const id of refs.keys()) visit('object', id, 0);
    // Bones and nulls follow the scene under their armature, nested by bone; a selected one shows even before its first key. A bone or
    // armature shows while a row under it does, as a group does.
    for (const armature of (root.userData.rig as RigData | undefined)?.armatures ?? []) {
        const visitRig = (parent: string | null, depth: number, visible: boolean): boolean => {
            let shown = false;
            for (const [type, node] of [...armature.bones.map(bone => ['bone', bone] as const), ...armature.nulls.map(point => ['null', point] as const)]) {
                if (node.parent !== parent || visited.has(node.id)) continue;
                visited.add(node.id);
                const animated = !!tracks.get(node.id)?.keys.length;
                const row = { type, id: node.id, depth, animated, expandable: false };
                if (visible) timelineRows.push(row);
                const below = row.expandable = type === 'bone' && visitRig(node.id, depth + 1, visible && !collapsedRigIds.has(node.id));
                if (below || (filtering ? matchesTargetFilter(node.id) && (!keyframesOnlyInput.checked || animated) : animated || selectionIds.has(node.id))) {
                    matchingRows.add(node.id); shown = true;
                }
            }
            return shown;
        };
        timelineRows.push({ type: 'armature', id: armature.id, depth: 0, expandable: true });
        if (visitRig(null, 1, !collapsedRigIds.has(armature.id))) matchingRows.add(armature.id);
    }
    timelineRows = timelineRows.filter(row => row.type === 'clip' || matchingRows.has(row.id) || !filtering && (row.animated || row.inheritedAnimation));
    // The particle and sound tabs list one row per key instead, in tick order.
    if (timelineTab !== 'keys') timelineRows = Array.from({ length: (timelineTab === 'particles' ? particleEditor : soundEditor).count() },
        (_, index) => ({ type: timelineTab as 'particles' | 'sounds', id: String(index), depth: 0 }));
    timelineTracks = filtering ? new Map([...tracks].filter(([id]) => matchesTargetFilter(id))) : tracks;
    renderedRows.clear(); rows.replaceChildren();
    placeRows();
    renderVisibleAnimationRows();
    deleteButton.disabled = !selectedKeys.size;
    duplicateButton.disabled = !selectedKeys.size;
    optimizeButton.disabled = ![...tracks.values()].some(track => track.keys.length > 2);
    const rigNodes = rigNodeIds(root);
    addButton.disabled = ![...selectionIds].some(id => refs.has(id) || groups.has(id) || rigNodes.has(id));
    const entries = selectedKeyEntries();
    keyOffButton.disabled = !entries.length;
    keyOffButton.setAttribute('aria-pressed', String(entries.length > 0 && entries.every(({ key }) => key.disabled)));
    selectionCount.textContent = `키 ${entries.length}개 선택`;
    const curves = new Set(entries.filter(({ track, key }) => visibleKeys(track).indexOf(key) > 0).map(({ key }) => {
        const curve = keyCurve(key, editChannel());
        return curve === undefined ? 'linear' : typeof curve === 'string' ? curve
            : JSON.stringify(curve) === '[0.42,0,0.58,1]' ? 'smooth' : 'custom';
    }));
    interpolationSelect.disabled = curves.size === 0;
    interpolationSelect.value = curves.size === 0 ? '' : curves.size === 1 ? [...curves][0] : 'custom';
    curveAddButton.hidden = !graphMode;
    curveAddButton.disabled = !selectedSegmentEntries().some(({ key }) => !['step', 'bezier'].includes(keyCurve(key, editChannel()) as string));
    const handleKeys = bezierKeyEntries();
    const types = new Set(handleKeys.flatMap(({ key, channels }) => channels.map(channel => key.handles?.[channel]?.type ?? 'auto-clamped')));
    handleLabel.hidden = !types.size;
    handleSelect.value = types.size === 1 ? [...types][0] : types.size ? 'mixed' : '';
    mirroredPasteButton.disabled = !copiedKeys.length;
    emptyMessage.hidden = timelineRows.length > 0;
    if (timelineTab === 'keys') emptyMessage.innerHTML = '파츠를 선택한 뒤 키 추가로 시작하세요.<br>포즈를 바꾸면 현재 틱에 키가 자동으로 기록됩니다.';
    else emptyMessage.textContent = `오브젝트를 선택한 뒤 왼쪽의 ${timelineTab === 'particles' ? '파티클' : '사운드'} 키 추가로 시작하세요. 선택한 오브젝트에 붙습니다.`;
}

function renderVisibleAnimationRows(): void {
    if (panel.hidden) return;
    const first = Math.max(0, rowAt(timelineScroll.scrollTop - 28) - 8);
    const last = Math.min(timelineRows.length - 1, rowAt(timelineScroll.scrollTop + timelineScroll.clientHeight) + 8);
    for (const [index, row] of renderedRows) {
        if (index >= first && index <= last || row.contains(document.activeElement)) continue;
        row.remove(); renderedRows.delete(index);
    }
    const groups = root.userData.groups ?? new Map();
    for (let index = first; index <= last; index++) {
        if (renderedRows.has(index)) continue;
        const { type, id, depth, clip, animated, expandable } = timelineRows[index];
        if (type === 'clip' || type === 'particles' || type === 'sounds') {
            const row = type === 'clip' ? renderAnimationLayerRow(clip!, pixelsPerTick, editAnimation, seekTick)
                : (type === 'particles' ? particleEditor : soundEditor).renderRow(Number(id), pixelsPerTick);
            row.dataset.id = id; row.style.top = `${rowTops[index]}px`;
            const next = [...renderedRows].filter(([other]) => other > index).sort(([a], [b]) => a - b)[0]?.[1];
            rows.insertBefore(row, next ?? null); renderedRows.set(index, row);
            continue;
        }
        const row = document.createElement('div');
        row.className = 'animation-row'; row.dataset.id = id;
        row.style.top = `${rowTops[index]}px`;
        row.classList.toggle('selected', selectionIds.has(id));
        const part = document.createElement('div'); part.className = 'animation-part-cell';
        part.style.paddingLeft = `${10 + depth * 16}px`;
        const label = document.createElement('button'); label.type = 'button';
        label.className = 'animation-part';
        const rigRow = type === 'armature' || type === 'bone' || type === 'null';
        label.textContent = type === 'group' ? groups.get(id).name : rigRow ? rigName(id) ?? id : getObjectLabel(root.userData, id) ?? root.userData.objectNames?.get(id) ?? id;
        label.title = label.textContent;
        label.onclick = event => {
            selectedKeys.clear();
            const additive = matchesPointerShortcut(event, 'multiSelect'), boxSelect = matchesPointerShortcut(event, 'boxSelect');
            if (rigRow) selectRigNode(id, additive || boxSelect);
            else if (!(additive && boxSelect && selectPartRange(type, id))) selectPart(type, id, additive || boxSelect);
            syncAnimationPanel(); panel.focus();
        };
        if (type === 'group' || expandable) {
            const expanded = rigRow ? !collapsedRigIds.has(id) : expandedGroupIds.has(id);
            const toggle = document.createElement('button'); toggle.type = 'button';
            toggle.className = 'animation-group-toggle scene-toggle';
            toggle.textContent = expanded ? '\uE06D' : '\uE06F';
            toggle.setAttribute('aria-expanded', String(expanded));
            toggle.title = `${label.textContent} ${expanded ? '접기' : '펼치기'}`;
            toggle.setAttribute('aria-label', toggle.title);
            toggle.onpointerdown = event => event.stopPropagation();
            toggle.onclick = event => {
                event.stopPropagation(); cancelScrub?.();
                setRowExpanded(id, !expanded);
                syncAnimationPanel();
                rows.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(id)}"] .animation-group-toggle`)?.focus();
            };
            part.append(toggle);
        }
        part.append(label);
        if (!rigRow) {
            const visibility = document.createElement('button');
            visibility.type = 'button';
            visibility.className = 'animation-visibility lucide-icon';
            const enabled = isSceneItemEnabled(root, type, id);
            visibility.textContent = enabled ? '\uE0BA' : '\uE0BB';
            visibility.title = `${label.textContent}: ${enabled ? '숨기기' : '보이기'}`;
            visibility.setAttribute('aria-label', visibility.title);
            visibility.setAttribute('aria-pressed', String(enabled));
            visibility.onpointerdown = event => event.stopPropagation();
            visibility.onclick = event => {
                event.stopPropagation();
                void enqueue(async () => {
                    if (!await settle()) return;
                    const next = !isSceneItemEnabled(root, type, id);
                    const apply = (value: boolean) => setSceneItemEnabled(root, type, id, value);
                    apply(next);
                    record({ undo: () => apply(!next), redo: () => apply(next) });
                    rows.querySelector<HTMLButtonElement>(`[data-id="${CSS.escape(id)}"] .animation-visibility`)?.focus();
                });
            };
            part.append(visibility);
        }
        if (type === 'group' && animated) {
            part.classList.add('has-animation');
            const indicator = document.createElement('span');
            indicator.className = 'animation-group-indicator';
            indicator.title = '애니메이션 있음'; indicator.setAttribute('aria-label', indicator.title);
            indicator.textContent = '◆';
            part.append(indicator);
        }
        const lane = document.createElement('div'); lane.className = 'animation-lane';
        const track = timelineTracks.get(id);
        const graph = graphLayout(track);
        if (graph && track) {
            const pickAxis = (axis: number) => {
                pickGraphChannel(graph.channel, axis);
                rows.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"] [data-graph-axis="${axis}"]`)?.focus();
            };
            row.classList.add('animation-graph-row');
            row.style.height = `${graph.height}px`;
            part.style.paddingBottom = `${graph.height - 28}px`; // the name and its buttons keep a plain row's height
            renderGraphScale(part, graph, pickAxis);
            renderAnimationGraph(lane, track, pixelsPerTick, graph, selectedKeys.get(id), {
                beginCurveDrag: (event, key, target) => beginCurveDrag(event, id, key.tick, target, graph),
                editCurve: (key, target, dx, dy) => editCurveHandle(id, key.tick, target, dx, dy),
                removePoint: (key, point) => removeCurvePointAt(id, key.tick, point),
                beginHandleDrag: (event, key, axis, side) => beginValueHandleDrag(event, id, key.tick, axis, side, graph),
                setHandle: (key, axis, side, position) => setValueHandle(id, key.tick, axis, side, position),
                pickAxis,
            });
        }
        const keys = track ? visibleKeys(track) : [];
        for (const axis of graph?.axes ?? [0]) for (const key of keys) {
            const interpolation = keyCurve(key, editChannel());
            const marker = document.createElement('button'); marker.type = 'button'; marker.className = 'animation-key';
            marker.dataset.tick = String(key.tick); marker.style.left = `${key.tick * pixelsPerTick}px`;
            marker.classList.toggle('disconnected', interpolation === 'step');
            marker.classList.toggle('curved', typeof interpolation === 'object');
            marker.title = `${key.tick}틱 · ${(key.tick / (animationData(root)!.tickRate ?? ticksPerSecond)).toFixed(2)}초 · ${interpolation === 'step' ? '단계' : interpolation ? '곡선' : '선형'} 보간 · 드래그하여 이동`;
            if (graph) {
                const value = graph.value(key, axis), axisLabel = graph.axes.length > 1 ? `${'XYZ'[axis]} ` : '';
                const unitsPerPixel = graph.unitsPerPixel(axis), movesValue = graph.channel !== 'all';
                marker.dataset.axis = String(axis); marker.style.top = `${graph.y(value, axis)}px`;
                if (movesValue) marker.classList.add('axis-colored', `axis-${axis}`);
                marker.classList.toggle('inactive', axis !== graph.axis);
                marker.title = `${key.tick}틱 · ${axisLabel}${Number(value.toFixed(4))}${graph.unit}${interpolation === 'step' ? ' · 앞 구간 끊김' : ''} · 드래그: ${movesValue ? '틱·값' : '틱'} 이동${movesValue ? ' · 위아래 방향키: 값 조절' : ''}`;
                marker.onpointerdown = event => beginKeyDrag(event, id, key.tick, movesValue ? { axis, unitsPerPixel } : undefined);
                if (movesValue) marker.onkeydown = event => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                    event.preventDefault(); event.stopPropagation();
                    nudgeKeyValue(id, key.tick, axis, (event.key === 'ArrowUp' ? 4 : -4) * unitsPerPixel, unitsPerPixel);
                };
            }
            marker.setAttribute('aria-label', `${label.textContent} ${key.tick}틱 키프레임${graph ? ` · ${channelSelect.selectedOptions[0].textContent} ${graph.axes.length > 1 ? `${'XYZ'[axis]} ` : ''}${Number(graph.value(key, axis).toFixed(4))}${graph.unit}` : ''}`);
            if (key.disabled) { marker.classList.add('muted'); marker.title += ' · 꺼진 키'; }
            marker.classList.toggle('selected', selectedKeys.get(id)?.has(key.tick) ?? false);
            marker.setAttribute('aria-pressed', String(marker.classList.contains('selected')));
            if (!graph) marker.onpointerdown = event => beginKeyDrag(event, id, key.tick);
            marker.onclick = event => {
                if (event.detail !== 0) return;
                const additive = matchesPointerShortcut(event, 'multiSelect');
                void enqueue(async () => {
                    if (!await settle()) return;
                    selectKey(id, key.tick, additive);
                    previewAnimation(root, key.tick); changed(); panel.focus();
                });
            };
            lane.append(marker);
        }
        const line = document.createElement('div'); line.className = 'animation-playhead';
        lane.append(line);
        row.append(part, lane);
        syncRowValues(row);
        const next = [...renderedRows].filter(([other]) => other > index).sort(([a], [b]) => a - b)[0]?.[1];
        rows.insertBefore(row, next ?? null);
        renderedRows.set(index, row);
    }
}
let lastClickedPart: { type: string; id: string } | undefined;
// Ctrl+Shift+click mirrors the scene panel: add the visible rows between the last clicked part and this one.
function selectPartRange(type: string, id: string): boolean {
    const anchor = lastClickedPart;
    const from = anchor ? timelineRows.findIndex(row => row.type === anchor.type && row.id === anchor.id) : -1;
    const to = timelineRows.findIndex(row => row.type === type && row.id === id);
    if (from < 0 || to < 0 || from === to) return false;
    const groupIds = root.userData.groups, objectIds = root.userData.objectUuidToInstance;
    const groups = new Set<string>(), objects = new Set<string>();
    const add = (rowType: string, rowId: string) => {
        if (rowType === 'group' && groupIds?.has(rowId)) groups.add(rowId);
        else if (rowType === 'object' && objectIds?.has(rowId)) objects.add(rowId);
    };
    add(anchor!.type, anchor!.id); // range start first so it becomes the primary
    for (const selected of selectionIds) add(groupIds?.has(selected) ? 'group' : 'object', selected);
    for (let index = Math.min(from, to); index <= Math.max(from, to); index++) add(timelineRows[index].type, timelineRows[index].id);
    root.userData.replaceSelectionWithGroupsAndObjects?.(groups, objects, { anchorMode: 'default', primaryIsRangeStart: true });
    return true;
}
function selectPart(type: string, id: string, additive = false): void {
    lastClickedPart = { type, id };
    const groups = new Set(type === 'group' ? [id] : []);
    const objects = new Set(type === 'object' && root.userData.objectUuidToInstance?.has(id) ? [id] : []);
    if (additive) root.userData.addOrToggleInSelection?.(groups, objects);
    else root.userData.replaceSelectionWithGroupsAndObjects?.(groups, objects, { anchorMode: 'default', primaryIsRangeStart: true });
}
function changed(reveal = true): void {
    syncAnimationPanel();
    notifyAnimationPreview(reveal);
}
function animationTimeChanged(reveal = true): void {
    syncAnimationTime();
    if (graphMode) for (const row of renderedRows.values()) syncRowValues(row);
    notifyAnimationPreview(reveal);
}
function notifyAnimationPreview(reveal: boolean): void {
    if (reveal && (!playing || followPlayback)) revealCurrentTick();
    window.dispatchEvent(new CustomEvent('pde:animation-preview'));
}
export async function toggleAnimation(): Promise<void> {
    if (!await settle()) return;
    const enabled = !animationSession(root).enabled;
    setAnimationEnabled(root, enabled); changed(); window.dispatchEvent(new Event('resize'));
}
button?.addEventListener('click', () => void enqueue(toggleAnimation));
graphButton.onclick = () => {
    cancelScrub?.(); graphMode = !graphMode;
    syncAnimationPanel(); panel.focus();
};
for (const tab of tabButtons) tab.onclick = () => {
    cancelScrub?.();
    timelineTab = tab.dataset.timelineTab as typeof timelineTab;
    // Graphs and keyframe selection belong to the keyframe tab.
    graphMode = false; selectedKeys.clear(); timelineScroll.scrollTop = 0;
    syncAnimationPanel();
};
channelSelect.onchange = () => { cancelScrub?.(); syncAnimationPanel(); };
window.addEventListener('pde:shortcuts-changed', syncAnimationPanel);
function seekTick(tick: number): void {
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle()) return;
        previewAnimation(root, tick); changed(); panel.focus();
    });
}
startButton.onclick = () => seekTick(0);
endButton.onclick = () => seekTick(lastKeyTick);
loopButton.onclick = () => {
    const before = captureAnimationSnapshot(root)!;
    const clip = animationData(root)!;
    const elapsed = animationSession(root).playbackTick ?? animationSession(root).tick;
    const timed = animationLayers(root.userData.animation).some(layer => clip.layerTimings?.some(timing => timing.id === (layer.id ?? 'default')));
    const tick = timed ? elapsed : animationPlayback(clip, elapsed).tick;
    clip.loopMode = clip.loopMode === 'loop' ? 'hold' : 'loop';
    const after = captureAnimationSnapshot(root)!;
    recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
    playbackStartTick = tick;
    playbackStartSeconds = animationSession(root).playbackSeconds ?? playbackStartTick / (clip.tickRate ?? 20);
    animationSession(root).playbackTick = playbackStartTick;
    playbackStartedAt = performance.now();
    syncAnimationPanel();
};
addButton.onclick = () => {
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle() || !animationSession(root).enabled) return;
        const targets = [...selectionIds].filter(id => animationSession(root).local.has(id));
        if (!targets.length) return;
        const before = captureAnimationSnapshot(root)!;
        try {
            recordAnimationTransform(root, before, targets, editChannel() === 'all' ? animationChannels : [editChannel() as AnimationChannel]);
            setSelectedKeys(targets.map(id => ({ id, tick: animationSession(root).tick })));
            recordKeyEdit(before); panel.focus();
        } catch (error) { restoreAnimationSnapshot(root, before); changed(); throw error; }
    });
};
duplicateButton.onclick = () => { cancelScrub?.(); void enqueue(duplicateKeys); };
curveAddButton.onclick = () => {
    cancelScrub?.();
    addCurvePoints(selectedSegmentEntries().map(({ track, key }) => ({ id: track.id, tick: key.tick })));
};
interpolationSelect.onchange = () => {
    const value = interpolationSelect.value;
    if (!['linear', 'step', 'smooth', 'bezier', ...animationEasings].includes(value)) return;
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle()) return;
        const entries = selectedKeyEntries().filter(({ track, key }) => visibleKeys(track).indexOf(key) > 0);
        if (!entries.length) return;
        const before = captureAnimationSnapshot(root)!;
        for (const { key } of entries) {
            setKeyCurve(key, editChannel(), value === 'linear' ? undefined : value === 'smooth' ? [.42, 0, .58, 1] : value as AnimationCurve);
        }
        recordKeyEdit(before); panel.focus();
    });
};
handleSelect.onchange = () => {
    const type = handleSelect.value as HandleType;
    if (!handleTypes.includes(type)) return;
    editAnimation(() => {
        for (const { track, key, channels } of bezierKeyEntries()) for (const channel of channels) setKeyHandleType(track.keys, key, channel, type, animationData(root)?.tickRate, loopTicks());
    });
};
mirroredPasteButton.onclick = () => { cancelScrub?.(); void enqueue(() => pasteKeys(true)); };
for (const [button, toggle] of [[graphOverlayButton, () => graphOverlay = !graphOverlay], [graphNormalizeButton, () => graphNormalize = !graphNormalize]] as const) {
    button.onclick = () => { cancelScrub?.(); toggle(); syncAnimationPanel(); };
}
for (const button of graphChannels.querySelectorAll('button')) button.onclick = () => pickGraphChannel(button.dataset.graphChannel as GraphChannel);
function clampTimelineZoom(value: number): number {
    const fit = Math.max(1, timelineScroll.clientWidth - 258) / Math.max(20, lastKeyTick);
    return Math.max(Math.min(.05, fit), Math.min(80, value));
}
function setTimelineZoom(value: number, tick = animationSession(root).tick): void {
    cancelScrub?.(); zoomAnchor = undefined; followPlayback = false;
    const offset = tick * pixelsPerTick - timelineScroll.scrollLeft;
    pixelsPerTick = clampTimelineZoom(value);
    syncAnimationPanel();
    timelineScroll.scrollLeft = Math.max(0, tick * pixelsPerTick - Math.max(0, Math.min(timelineScroll.clientWidth - 238, offset)));
    renderTimelineRuler();
}
zoomValue.onchange = () => {
    const value = zoomValue.value.trim(), percentage = Number(value);
    if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) && Number.isFinite(percentage) && percentage > 0) {
        setTimelineZoom(percentage / 100 * 6);
    }
    zoomValue.value = String(Number((pixelsPerTick / 6 * 100).toFixed(2)));
};
zoomValue.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); zoomValue.blur(); }
};
panel.querySelector<HTMLButtonElement>('#animation-zoom-in')!.onclick = () => setTimelineZoom(pixelsPerTick * 1.25);
panel.querySelector<HTMLButtonElement>('#animation-zoom-out')!.onclick = () => setTimelineZoom(pixelsPerTick / 1.25);
ghostButton.onclick = () => {
    ghostShown = !ghostShown;
    localStorage.setItem('pdeAnimationGhost', String(ghostShown));
    ghostButton.setAttribute('aria-pressed', String(ghostShown));
    syncAnimationGhost();
};
globalInterpolationButton.onclick = () => editAnimation(() => {
    const clip = animationData(root)!;
    clip.globalInterpolation = !clip.globalInterpolation || undefined;
});
globalBakeButton.onclick = () => editAnimation(() => {
    const { baked, left } = bakeClipGlobalInterpolation(root, selectedKeys.size ? selectedKeys : undefined);
    // Nothing baked leaves the clip as it was; throwing skips the empty undo step and says why.
    if (!baked) throw new Error(left ? `굳힐 수 있는 구간이 없습니다. ${left}개 구간은 수식 값·따로 키한 채널 등으로 전체 보간에 맡겨 둡니다.` : '굳힐 전체 보간 구간이 없습니다.');
});
panel.querySelector<HTMLButtonElement>('#animation-fit')!.onclick = () => {
    setTimelineZoom(Math.max(1, timelineScroll.clientWidth - 258) / Math.max(20, lastKeyTick), 0);
    timelineScroll.scrollLeft = 0;
};
for (const [skipButton, direction] of [[previousKeyButton, -1], [nextKeyButton, 1]] as const) {
    skipButton.onclick = () => {
        cancelScrub?.();
        void enqueue(async () => {
            if (!await settle()) return;
            const tick = adjacentKeyTick(direction);
            if (tick === undefined) return;
            selectedKeys.clear();
            previewAnimation(root, tick); changed(); panel.focus();
        });
    };
}
pauseButton.onclick = () => {
    cancelScrub?.();
    void enqueue(async () => {
        if (playing) { pausePlayback(); panel.focus(); return; }
        if (!await settle()) return;
        const session = animationSession(root);
        if (!session.enabled) return;
        const clip = animationData(root)!;
        const layered = animationLayers(root.userData.animation).length > 0;
        const restart = session.playbackFinished || !session.transition && !layered && clip.loopMode !== 'loop' && session.tick >= animationEndTick(clip);
        playbackStartTick = restart ? 0 : session.playbackTick ?? session.tick;
        playbackStartSeconds = restart ? 0 : session.playbackSeconds ?? session.tick / (clip.tickRate ?? 20);
        playbackStartedAt = performance.now();
        // Keys at the start tick play too, as the pack runs that tick's commands when playback reaches it.
        soundSeconds = playbackStartSeconds - 1e-6;
        playing = true;
        followPlayback = true;
        revealCurrentTick();
        syncPlaybackButton();
        playbackFrame = requestAnimationFrame(advancePlayback);
        panel.focus();
    });
};
tickInput.onchange = () => { const value = tickInput.valueAsNumber; if (Number.isFinite(value)) void enqueue(async () => { if (!await settle()) return; previewAnimation(root, value); animationTimeChanged(); }); };
tickRateInput.onchange = () => {
    const value = tickRateInput.valueAsNumber;
    void enqueue(() => {
        const data = animationData(root)!;
        if (!data || !animationSession(root).enabled) return;
        if (!Number.isFinite(value) || value < 1 || value > 10000) {
            tickRateInput.value = String(data.tickRate ?? ticksPerSecond);
            report('틱 속도는 1~10000틱/초여야 합니다.'); return;
        }
        if ((data.tickRate ?? ticksPerSecond) === value) return;
        const before = captureAnimationSnapshot(root)!;
        if (playing) {
            const now = performance.now();
            playbackStartTick += (now - playbackStartedAt) * (data.tickRate ?? ticksPerSecond) / 1000;
            playbackStartSeconds += (now - playbackStartedAt) / 1000;
            playbackStartedAt = now;
            previewAnimationPlayback(root, playbackStartTick, playbackStartSeconds);
        }
        data.tickRate = value;
        const after = captureAnimationSnapshot(root)!;
        recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
        changed();
    });
};
for (const input of [tickInput, tickRateInput]) {
    const validate = (): boolean => {
        const value = input.valueAsNumber;
        if (/^\d+(?:\.\d*)?$/.test(input.value) && Number.isFinite(value) && value >= Number(input.min)
            && (input === tickInput ? Number.isSafeInteger(Math.round(value)) : value <= Number(input.max))) {
            lastValidInputValues.set(input, input.value);
            return true;
        }
        input.value = lastValidInputValues.get(input)!;
        return false;
    };
    input.addEventListener('beforeinput', event => {
        if (event.data && /[^0-9.]/.test(event.data)) event.preventDefault();
    });
    input.addEventListener('input', validate);
    input.addEventListener('blur', validate);
    input.addEventListener('change', event => {
        if (!validate()) event.stopImmediatePropagation();
    }, true);
}
deleteButton.onclick = () => void enqueue(async () => {
    if (!await settle()) return;
    if (!selectedKeys.size) return;
    const before = captureAnimationSnapshot(root)!;
    const data = animationData(root)!;
    for (const track of data.tracks) removeKeyChannels(track, selectedKeys.get(track.id) ?? new Set(), editChannel());
    data.tracks = data.tracks.filter(track => track.keys.length);
    selectedKeys.clear(); previewAnimation(root);
    const after = captureAnimationSnapshot(root)!;
    recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
    changed(); panel.focus();
});

keyOffButton.onclick = () => void enqueue(async () => {
    if (!await settle()) return;
    const keys = selectedKeyEntries().map(({ key }) => key);
    if (!keys.length) return;
    const before = captureAnimationSnapshot(root)!, off = keys.some(key => !key.disabled);
    for (const key of keys) if (off) key.disabled = true; else delete key.disabled;
    previewAnimation(root);
    const after = captureAnimationSnapshot(root)!;
    recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
    changed(); panel.focus();
});

optimizeButton.onclick = () => editAnimation(() => {
    const channel = editChannel();
    // Nothing removed leaves the clip as it was; throwing skips the empty undo step and says why.
    if (!optimizeAnimationKeys(root, channel === 'all' ? animationChannels : [channel], selectedKeys.size ? selectedKeys : undefined)) {
        throw new Error('동작을 바꾸지 않고 지울 수 있는 키가 없습니다.');
    }
});

async function duplicateKeys(): Promise<void> {
    if (!await settle()) return;
    const entries = selectedKeyEntries();
    if (!entries.length) return;
    const first = entries.reduce((tick, entry) => Math.min(tick, entry.tick), Infinity);
    let offset = entries.reduce((tick, entry) => Math.max(tick, entry.tick), 0) - first + 1;
    while (entries.some(entry => entry.track.keys.some(key => key.tick === entry.tick + offset && (editChannel() === 'all' || keyHasChannel(key, editChannel() as AnimationChannel))))) offset++;
    if (entries.some(entry => !Number.isSafeInteger(entry.tick + offset))) throw new Error('키프레임을 복제할 수 있는 시간 범위를 초과했습니다.');
    const before = captureAnimationSnapshot(root)!;
    for (const entry of entries) mergeAnimationKey(entry.track, { ...copyKeyChannels(entry.key, editChannel()), tick: entry.tick + offset });
    setSelectedKeys(entries.map(entry => ({ id: entry.track.id, tick: entry.tick + offset })));
    previewAnimation(root, first + offset);
    const after = captureAnimationSnapshot(root)!;
    recordStateChange({ before, after, apply: state => restoreAnimationSnapshot(root, state), refresh: () => { refreshHistory(root); changed(); } });
    changed(); panel.focus();
}

async function copyKeys(): Promise<void> {
    if (!await settle()) return;
    copiedKeys = selectedKeyEntries().map(({ track, key }) => ({ id: track.id, key: copyKeyChannels(key, editChannel()) }));
    mirroredPasteButton.disabled = !copiedKeys.length;
}

// The other side of `id`: its mirror-modeling twin, else the part named for the other side (arm.L → arm.R) of the same kind.
// Parts without a side, and every part for the y/z mirrors, mirror onto themselves.
function mirrorTarget(id: string, axis: MirrorAxis = 'x'): string {
    if (axis !== 'x') return id;
    const twin = root.userData.objectMirrorPairs?.get(id) ?? root.userData.groupMirrorPairs?.get(id);
    if (twin && animationSession(root).local.has(twin)) return twin;
    const name = mirrorName(partName(id)), groups = root.userData.groups, rigNodes = rigNodeIds(root);
    if (!name) return id;
    const candidates = groups?.has(id) ? [...groups.keys()] : rigNodes.has(id) ? [...rigNodes] : [...root.userData.objectUuidToInstance?.keys() ?? []];
    return candidates.find(other => other !== id && partName(other) === name) ?? id;
}

// mirrored: Blender's paste flipped. Keys go to the other side's part, or to the one selected part when that is not the source.
async function pasteKeys(mirrored = false): Promise<void> {
    if (!await settle() || !copiedKeys.length || !animationSession(root).enabled) return;
    const data = animationData(root)!, session = animationSession(root);
    const first = copiedKeys.reduce((tick, entry) => Math.min(tick, entry.key.tick), Infinity);
    const target = new Set(copiedKeys.map(entry => entry.id)).size === 1 && selectionIds.size === 1 ? [...selectionIds][0] : undefined;
    placeKeys(copiedKeys.map(entry => {
        const id = !mirrored ? target ?? entry.id : target && target !== entry.id ? target : mirrorTarget(entry.id);
        const key = mirrored ? mirrorAnimationKey(entry.key, session.local, session.base, entry.id, id, data.tickRate) : structuredClone(entry.key);
        return { id, key: { ...key, tick: session.tick + (entry.key.tick - first) } };
    }));
}

/** While animating, the right-click flip has selected parts (bones too) to mirror. */
export function canFlipAnimation(): boolean { return animationSession(root).enabled && selectionIds.size > 0; }

/**
 * The viewport's right-click flip while animating: the selected parts' shown pose at this tick goes mirrored onto their other side
 * at this tick, so two selected sides swap and parts without a side flip in place. False outside animation mode.
 */
export function flipAnimationSelection(axis: MirrorAxis): boolean {
    if (!animationSession(root).enabled) return false;
    cancelScrub?.();
    void enqueue(async () => {
        if (!await settle() || !animationSession(root).enabled) return;
        const session = animationSession(root), data = animationData(root)!, pose = captureAnimationPose(root);
        const ids = [...selectionIds].filter(id => pose.has(id) && session.local.has(id) && session.base.has(id));
        const targets = axis === 'x' ? pairMirrorParts(ids.map(id => ({ id, kind: session.base.get(id)!.type,
            position: new Vector3().setFromMatrixPosition(new Matrix4().fromArray(session.base.get(id)!.matrix)) })), id => mirrorTarget(id))
            : new Map(ids.map(id => [id, id]));
        // Every pose is read before any key lands, so two selected sides swap.
        placeKeys(ids.map(id => {
            const node = pose.get(id)!, parent = node.parent ? pose.get(node.parent) : undefined, local = new Matrix4().fromArray(node.matrix);
            if (parent) local.premultiply(new Matrix4().fromArray(parent.matrix).invert());
            const to = targets.get(id)!, key: AnimationKey = { tick: session.tick, transform: keyTransform(local), channels: [...animationChannels] };
            const mirrored = mirrorAnimationKey(key, session.local, session.base, id, to, data.tickRate, axis);
            // The pose keeps the interpolation of a key already there.
            const existing = data.tracks.find(track => track.id === to)?.keys.find(entry => entry.tick === session.tick);
            if (existing) Object.assign(mirrored, { curve: existing.curve, curves: existing.curves, handles: existing.handles });
            return { id: to, key: mirrored };
        }));
    });
    return true;
}

// Puts keys on their parts' tracks as one undo step and selects them; ids that are no longer parts are skipped.
function placeKeys(keys: Array<{ id: string; key: AnimationKey }>): void {
    const data = animationData(root)!, rigNodes = rigNodeIds(root);
    const entries = keys.filter(entry => root.userData.groups?.has(entry.id) || root.userData.objectUuidToInstance?.has(entry.id) || rigNodes.has(entry.id));
    if (!entries.length) return;
    if (entries.some(entry => !Number.isSafeInteger(entry.key.tick))) throw new Error('키프레임을 붙여넣을 수 있는 시간 범위를 초과했습니다.');
    const before = captureAnimationSnapshot(root)!;
    try {
        for (const entry of entries) {
            let track = data.tracks.find(track => track.id === entry.id);
            if (!track) data.tracks.push(track = { type: root.userData.groups?.has(entry.id) ? 'group' : !rigNodes.has(entry.id) ? 'object'
                : findRigNode(root, entry.id)?.null ? 'null' : 'bone', id: entry.id, keys: [] });
            // Bones and nulls have no model or texture to key.
            if (track.type === 'bone' || track.type === 'null') { delete entry.key.properties; delete entry.key.texture; }
            const missing = (entry.key.channels ?? animationChannels).filter(channel => !track.keys.some(key => keyHasChannel(key, channel)));
            const node = animationSession(root).local.get(entry.id);
            if (entry.key.tick > 0 && missing.length && node) {
                mergeAnimationKey(track, { tick: 0, transform: keyTransform(new Matrix4().fromArray(node.matrix)), channels: missing });
            }
            mergeAnimationKey(track, entry.key);
        }
        setSelectedKeys(entries.map(entry => ({ id: entry.id, tick: entry.key.tick })));
        selectKeyParts(); recordKeyEdit(before); panel.focus();
    } catch (error) { restoreAnimationSnapshot(root, before); changed(); throw error; }
}

panel.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')
        || document.querySelector('dialog[open], .settings-overlay:not([hidden])')) return;
    if ((event.key === 'Home' || event.key === 'End') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        event.preventDefault(); event.stopPropagation();
        seekTick(event.key === 'Home' ? 0 : lastKeyTick);
    } else if (matchesShortcut(event, 'animationPasteMirrored')) {
        event.preventDefault(); event.stopPropagation();
        cancelScrub?.();
        if (!event.repeat) void enqueue(() => pasteKeys(true));
    } else if (matchesShortcut(event, 'copySelection') || matchesShortcut(event, 'pasteSelection')) {
        event.preventDefault(); event.stopPropagation();
        cancelScrub?.();
        if (!event.repeat) void enqueue(matchesShortcut(event, 'copySelection') ? copyKeys : pasteKeys);
    } else if (matchesShortcut(event, 'selectAll')) {
        event.preventDefault(); event.stopPropagation();
        cancelScrub?.();
        if (!event.repeat) void enqueue(async () => {
            if (!await settle()) return;
            const keys = (animationData(root)?.tracks ?? []).filter(track => matchesTargetFilter(track.id))
                .flatMap(track => visibleKeys(track).map(key => ({ id: track.id, tick: key.tick })));
            const selection = getSelectAllSceneSelection(root);
            root.userData.replaceSelectionWithGroupsAndObjects?.(selection.groups, selection.objects, { anchorMode: selection.anchorMode });
            const rigNodes = rigNodeIds(root);
            selectRigNodes(keys.map(key => key.id).filter(id => rigNodes.has(id)), { keepDisplays: true });
            setSelectedKeys(keys);
            syncAnimationPanel(); panel.focus();
        });
    } else if (matchesShortcut(event, 'deleteSelection')) {
        event.preventDefault(); event.stopPropagation();
        if (timelineTab === 'keys') deleteButton.click(); else (timelineTab === 'particles' ? particleEditor : soundEditor).remove();
    } else if (matchesShortcut(event, 'duplicate')) {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) void enqueue(duplicateKeys);
    } else if (matchesShortcut(event, 'ungroup') || matchesShortcut(event, 'group')) {
        event.preventDefault(); event.stopPropagation();
        const connected = !matchesShortcut(event, 'ungroup');
        cancelScrub?.();
        if (!event.repeat) void enqueue(() => connectSelectedKeys(connected));
    }
});
ruler.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const drag = captureTimelineDrag(event);
    void enqueue(async () => {
        try {
            if (!await settle()) return;
            do {
                if (drag.canceled) break;
                const bounds = timelineScroll.getBoundingClientRect();
                const left = bounds.left + 220, right = bounds.left + timelineScroll.clientWidth - 8;
                if (!drag.released && Math.abs(drag.clientX - event.clientX) >= 4) {
                    timelineScroll.scrollLeft += drag.clientX < left + 32 ? -Math.min(20, (left + 32 - drag.clientX) / 2)
                        : drag.clientX > right - 32 ? Math.min(20, (drag.clientX - right + 32) / 2) : 0;
                }
                const origin = ruler.getBoundingClientRect().left + ruler.clientLeft;
                const minimum = Math.max(0, Math.ceil((left - origin) / pixelsPerTick));
                const maximum = Math.max(minimum, Math.floor((right - origin) / pixelsPerTick));
                const tick = Math.max(minimum, Math.min(maximum, Math.round((drag.clientX - origin) / pixelsPerTick)));
                if (tick !== animationSession(root).tick) { previewAnimation(root, tick); animationTimeChanged(false); }
                if (!drag.released) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            } while (!drag.released);
        } finally { drag.cleanup(); panel.focus(); }
    });
});
timelineScroll.addEventListener('scroll', () => { renderTimelineRuler(); renderVisibleAnimationRows(); });
timelineScroll.addEventListener('pointerdown', event => {
    followPlayback = false; zoomAnchor = undefined;
    if (event.button !== 0 || !event.isPrimary || matchesPointerShortcut(event, 'multiSelect') || matchesPointerShortcut(event, 'boxSelect')
        || (event.target as HTMLElement).closest('.animation-key, .animation-curve-handle, .animation-part-cell, .animation-ruler')) return;
    const bounds = timelineScroll.getBoundingClientRect();
    if (event.clientX >= bounds.left + timelineScroll.clientWidth || event.clientY >= bounds.top + timelineScroll.clientHeight) return;
    cancelScrub?.();
    void enqueue(() => { selectedKeys.clear(); selectKeyParts(); syncAnimationPanel(); panel.focus(); });
});
timelineScroll.addEventListener('pointerdown', beginKeyBoxSelection);
// Read the curve under the pointer: the click may land on the capturing scroll container after rows re-render.
timelineScroll.addEventListener('dblclick', event => {
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest<SVGPathElement>('.animation-graph-hit');
    const id = hit?.closest<HTMLElement>('.animation-row')?.dataset.id, tick = Number(hit?.dataset.tick);
    const track = animationData(root)?.tracks.find(track => track.id === id);
    const keys = track && visibleKeys(track), index = keys?.findIndex(key => key.tick === tick) ?? -1;
    if (!hit || !keys || index < 1) return;
    event.preventDefault();
    const start = keys[index - 1].tick, at = (event.clientX - hit.ownerSVGElement!.getBoundingClientRect().left) / pixelsPerTick;
    addCurvePoints([{ id: track!.id, tick }], (at - start) / (tick - start), tick);
});
timelineScroll.addEventListener('wheel', event => {
    if (event.shiftKey && (event.deltaX || event.deltaY)) {
        event.preventDefault(); followPlayback = false; zoomAnchor = undefined;
        timelineScroll.scrollLeft += event.deltaX || event.deltaY;
        return;
    }
    if (!event.deltaY || event.clientX < timelineScroll.getBoundingClientRect().left + 220) return;
    event.preventDefault();
    cancelScrub?.();
    followPlayback = false;
    const scrollLeft = timelineScroll.scrollLeft;
    const offset = scrollLeft === 0 ? 0 : event.clientX - ruler.getBoundingClientRect().left - ruler.clientLeft;
    const anchor = offset - scrollLeft;
    // Pin tick zero at the start; elsewhere retain the anchor across native scroll rounding.
    if (scrollLeft === 0 || !zoomAnchor || zoomAnchor.clientX !== event.clientX || zoomAnchor.scrollLeft !== scrollLeft) {
        zoomAnchor = { clientX: event.clientX, tick: offset / pixelsPerTick, scrollLeft };
    }
    pixelsPerTick = clampTimelineZoom(pixelsPerTick * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
    syncAnimationPanel();
    timelineScroll.scrollLeft = zoomAnchor.tick * pixelsPerTick - anchor;
    renderTimelineRuler();
    zoomAnchor.scrollLeft = timelineScroll.scrollLeft;
}, { passive: false });
window.addEventListener('pde:selection-changed', (event: CustomEvent) => {
    // Display-side dispatches (gizmo refresh after undo/scene updates, head painter) carry no rig field; bones stay as rig-view holds them.
    selectionIds = new Set([...event.detail?.groups ?? [], ...event.detail?.objects ?? [], ...event.detail?.rig ?? selectedRigNodes()]);
    selectionPrimary = event.detail?.primary ?? null;
    for (const id of selectedKeys.keys()) if (!selectionIds.has(id)) selectedKeys.delete(id);
    syncAnimationPanel();
});
window.addEventListener('keydown', event => {
    if (!animationSession(root).enabled || event.defaultPrevented) return;
    if (event.target === tickRateInput) return;
    const target = event.target as HTMLElement;
    if (target?.closest?.('#animation-panel button, #animation-panel summary') && (event.key === ' ' || event.key === 'Enter')) return;
    if (target?.closest?.('.animation-curve-handle') && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    if (target?.closest?.('.animation-graph-row .animation-key') && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return;
    if (!target?.closest?.('.animation-resizer') && handleExpandCollapseShortcut(event, expanded => {
        // Outside the timeline the keys fold the bone panel's own tree.
        const inTimeline = !!target?.closest?.('#animation-panel');
        const ids = [...selectionIds].filter(id => root.userData.groups?.has(id) || inTimeline && timelineRows.some(row => row.expandable && row.id === id));
        if (!ids.length) return false;
        cancelScrub?.();
        for (const id of ids) setRowExpanded(id, expanded);
        syncAnimationPanel();
        return true;
    })) return;
    if (event.isComposing || target?.closest?.('input, textarea, select') || target?.isContentEditable
        || document.querySelector('dialog[open], .settings-overlay:not([hidden])')) return;
    const tickDirection = matchesShortcut(event, 'animationPreviousTick') ? -1
        : matchesShortcut(event, 'animationNextTick') ? 1 : 0;
    const action = matchesShortcut(event, 'animationPlay') ? pauseButton
        : matchesShortcut(event, 'animationPreviousKey') ? previousKeyButton
        : matchesShortcut(event, 'animationNextKey') ? nextKeyButton
        : matchesShortcut(event, 'animationCameraKey') ? cameraAddButton : null;
    if (!action && !tickDirection) {
        if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key) && !matchesShortcut(event, 'focusSelection')) pausePlayback();
        return;
    }
    event.preventDefault(); event.stopImmediatePropagation();
    if (tickDirection) {
        cancelScrub?.();
        void enqueue(async () => {
            if (!await settle()) return;
            selectedKeys.clear();
            previewAnimation(root, animationSession(root).tick + tickDirection); changed(); panel.focus();
        });
    } else if (!event.repeat || action === previousKeyButton || action === nextKeyButton) action.click();
}, true);
window.addEventListener('pointerdown', event => {
    const target = event.target as HTMLElement;
    if (target?.closest?.('#main-content canvas') && !root.userData.headPainterActive) return;
    if (!target?.closest?.('.animation-transport, .animation-rate, #animation-clip')) pausePlayback();
}, true);
window.addEventListener('focusin', event => {
    const target = event.target as HTMLElement;
    if (target !== tickRateInput && target?.id !== 'animation-clip' && (target?.matches?.('input, textarea, select') || target?.isContentEditable)) pausePlayback();
});
window.addEventListener('blur', () => {
    pausePlayback();
    cancelScrub?.();
});
window.addEventListener('pde:transform-start', pausePlayback);
window.addEventListener('pde:before-history-change', () => { pausePlayback(); cancelScrub?.(); });
let resumeAnimationAfterLoad = false;
window.addEventListener('pde:scene-updated', event => {
    if ((event as CustomEvent<{ texturesOnly?: boolean }>).detail?.texturesOnly) return;
    if (resumeAnimationAfterLoad) {
        resumeAnimationAfterLoad = false;
        setAnimationEnabled(root, true);
    }
    pausePlayback(); syncAnimationTargets(root); syncAnimationPanel();
    previewCamera(root); // an edited camera object moves the previewed view with it
});
window.addEventListener('pde:animation-changed', syncAnimationPanel);
window.addEventListener('pde:camera-type-applied', syncAnimationPanel);
window.addEventListener('pde:scene-visibility-changed', syncAnimationPanel);
window.addEventListener('pde:animation-properties-updated', () => {
    if (panel.hidden) return;
    if (nameFilter) { syncAnimationPanel(); return; }
    for (const row of rows.children as HTMLCollectionOf<HTMLElement>) {
        if (row.dataset.clipId !== undefined || row.classList.contains('animation-event-row')) continue; // clip, particle and sound rows keep their own labels
        const id = row.dataset.id!;
        const group = root.userData.groups?.get(id);
        const name = group ? group.name : rigName(id) ?? getObjectLabel(root.userData, id) ?? root.userData.objectNames?.get(id) ?? id;
        const label = row.querySelector<HTMLElement>('.animation-part')!;
        if (label.textContent !== name) { label.textContent = name; label.title = name; }
    }
});
window.addEventListener('pde:history-restored', () => { if (animationSession(root).enabled) previewAnimation(root); changed(); });
window.addEventListener('pde:head-painter-enabling', () => {
    pausePlayback();
    revision++; cancelScrub?.();
});
window.addEventListener('pde:before-project-load', (event: CustomEvent<{ isMerge?: boolean }>) => {
    pausePlayback();
    revision++; cancelScrub?.();
    keyCountClip = undefined;
    if (event.detail?.isMerge) return;
    targetFilter = undefined;
    nameFilter = ''; nameFilterInput.value = '';
    keyframesOnlyInput.checked = true;
    copiedKeys = [];
    expandedGroupIds.clear(); collapsedRigIds.clear();
    timelineEnd = 100; pixelsPerTick = 6; timelineScroll.scrollLeft = 0; zoomAnchor = undefined;
    resumeAnimationAfterLoad ||= animationSession(root).enabled;
    if (animationSession(root).enabled) setAnimationEnabled(root, false);
    selectedKeys.clear(); selectionIds.clear(); selectionPrimary = null;
});
window.addEventListener('pde:active-project-changed', () => {
    setAnimationCameraPreview(root, false);
    targetFilter = undefined;
    nameFilter = ''; nameFilterInput.value = '';
    keyframesOnlyInput.checked = true;
    pausePlayback(); revision++; cancelScrub?.();
    copiedKeys = [];
    expandedGroupIds.clear(); collapsedRigIds.clear(); keyCountClip = undefined;
    selectedKeys.clear(); selectionIds.clear(); selectionPrimary = null;
    timelineEnd = 100; pixelsPerTick = 6; timelineScroll.scrollLeft = 0; zoomAnchor = undefined;
    if (!resumeAnimationAfterLoad) syncAnimationPanel();
    queueMicrotask(() => {
        if (animationSession(root).enabled) { previewAnimation(root); changed(); }
    });
});
