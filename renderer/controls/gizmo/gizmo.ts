import { setupGizmo } from './gizmo-setup';
import { isRigJointLocked, rigJointLockEvents } from '../../rig/rig-joint-preview';
import { readGizmoDragValues } from './drag-values';
import { assertAnimationParentsInvertible, renderModelTransform } from '../../animation/animation-state';
import type { GizmoLines, GizmoMaterial, GizmoPlaneDirection, GizmoPlaneName, GizmoPlanes } from './gizmo-setup';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import {
    Mesh,
    Vector3,
    Scene,
    Camera,
    Renderer,
    Group,
    Object3D,
    Matrix4,
    type PerspectiveCamera,
    Quaternion,
    Box3,
    Vector2,
    Raycaster,
    BoxGeometry,
    MeshBasicMaterial } from 'three/webgpu';
import { dragDeltaMatrix, dragSelectedAttributeName } from '../../entity-material';
import {
    blockbenchScaleMode,
    computeBlockbenchPivotFrame,
    transformBoxToPivotFrame,
    detectBlockbenchScaleAxes,
    computeBlockbenchScaleShift
} from './blockbench-scale';
import * as GroupUtils from '../grouping/group';
import { knifeSelection } from '../grouping/knife';
import * as Overlay from '../selection/overlay';
import * as CustomPivot from '../pivot/custom-pivot';
import { initDrag, applyDeltaToSelection } from '../selection/drag';
import { mergeInstanceIds } from '../selection/instance-ranges';
import { initHandleKey, type HandleKeyState, type TransformToolbarControls } from '../input/handle-key';
import { getFaceDragDelta, getFaceMatrix, getFacePose, pickBoxFace, type BoxFace } from './face-drag';
import { getScaleFrame } from './scale-frame';
import { isShortcutPressed } from '../input/shortcuts';
import {
    captureGroupStructureState,
    applyGeometryHistoryState,
    captureHistoryUiState,
    captureSelectionGeometryState,
    captureSelectionTransformState,
    captureTransformState,
    captureVertexHistoryState,
    recordCreationChange,
    recordGeometryChange,
    recordGeometryAndCreationChange,
    recordGroupStructureChange,
    recordReplacementTransformChange,
    recordStateChange,
    recordTransformChange,
    refreshHistory,
    restoreHistoryUiState,
    setHistoryGizmoState,
    setHistorySelection,
    type GeometryHistoryState,
    type TransformHistoryState
} from '../undo-redo/scene-history';
import type { DragInterface } from '../selection/drag';
import type { InstanceIdRange } from '../selection/instance-ranges';
import { processVertexSnap } from '../vertex/vertex-translate';
import { processVertexRotate } from '../vertex/vertex-rotate';
import { processVertexScale } from '../vertex/vertex-scale';
import * as Select from '../selection/select';
import type { SelectionState } from '../selection/select';
import type { GroupData } from '../grouping/group';
import type { QueueItem } from '../vertex/vertex-swap';
import * as VertexQueue from '../vertex/vertex-queue';
import { flipObjectUuids, reflectGroups, resolveMirroredBlockNames, type FlipAxis } from '../transform/flip';
import { pseudoInvert } from '../transform/pseudo-invert';
import {
    applyLinkedMirrorDelta,
    getLinkedMirrorSelection,
    inheritLinkedMirrorPlane,
    getMirrorPairs,
    isMirrorModelingEnabled,
    linkMirrorGroupPair,
    linkMirrorPair,
    mirrorModelingPivot,
    setMirrorModeling
} from '../transform/mirroring';
import {
    createGroupCommand,
    deleteSelectedItemsCommand,
    duplicateSelectedCommand,
    ungroupGroupsCommand,
    type DuplicateCommandCallbacks
} from './gizmo-commands';
import {
    beginSmartScaleDrag,
    endSmartScaleDrag,
    getSmartScaleVisualPivot,
    isSmartScaleEnabled,
    normalizeSmartScaleDrag,
    resetSmartScaleSession,
    toggleSmartScale,
    updateSmartScaleDuringDrag
} from './smart-scale';
import { getInstanceCount, getInstanceMatrix, getInstancePivot, objectUuidAt, setInstanceValue, setInstanceValueRange, type ObjectBatch } from '../../scene-store/object-access';
import { warmSceneRaycast } from '../selection/instance-raycast';

// Interfaces 


interface SceneUpdatedDetail {
    skipGizmoRefresh?: boolean;
    pivotChanged?: boolean;
}

export interface OrbitControlsLike {
    enabled: boolean;
    target: Vector3;
    screenSpacePanning: boolean;
    dispose(): void;
    update(): boolean;
}

export interface GizmoState {
    pivotMode: string;
    isCustomPivot: boolean;
    pivotOffset: Vector3;
    _gizmoAnchorValid: boolean;
    _gizmoAnchorPosition: Vector3;
    _multiSelectionOriginAnchorValid: boolean;
    _multiSelectionOriginAnchorPosition: Vector3;
    _multiSelectionOriginAnchorInitialValid: boolean;
    _multiSelectionOriginAnchorInitialPosition: Vector3;
    selectionAnchorMode?: 'default' | 'center';
    _multiSelectionExplicitPivot?: boolean;
}

export interface InitGizmoParams {
    scene: Scene;
    camera: Camera;
    renderer: Renderer;
    controls: OrbitControlsLike;
    loadedObjectGroup: Group;
    setControls?: (c: OrbitControlsLike) => void;
}

export interface InitGizmoResult extends TransformToolbarControls {
    getTransformControls: () => TransformControls;
    updateGizmo: () => void;
    resetSelection: () => void;
    getSelectedObject: () => Object3D | null;
    createGroup: () => string | undefined;
    getGroups: () => Map<string, GroupData>;
    setCamera: (nextCamera: Camera) => void;
    hasSelection: () => boolean;
    flipSelected: (axis: FlipAxis) => Promise<void>;
    setMirrorModeling: (enabled: boolean) => void;
}

//  Aliases 
const getSelectionBoundingBox = () => Overlay.getSelectionBoundingBox(currentSelection);

//  Shared temporaries 

const _TMP_MAT4_A = new Matrix4();
const _TMP_MAT4_B = new Matrix4();
const _TMP_VEC3_A = new Vector3();
const _TMP_VEC3_B = new Vector3();
const _TMP_QUAT_A = new Quaternion();

//  Selection state 

function _beginSelectionReplace(options?: { anchorMode?: string; detachTransform?: boolean; preserveAnchors?: boolean }): void {
    Select.beginSelectionReplace({
        revertEphemeralPivotUndoIfAny: _revertEphemeralPivotUndoIfAny,
        detachTransformControls: () => { if (transformControls) transformControls.detach(); },
        pushToVertexQueue: _pushToVertexQueue,
        clearGizmoAnchor: _clearGizmoAnchor,
        setSelectionAnchorMode: (mode: 'default' | 'center') => { _selectionAnchorMode = mode; },
        resetPivotState: () => {
            pivotOffset.set(0, 0, 0);
            isCustomPivot = false;
            currentSelection.primary = null;
        }
    }, options);
}


//  Group helpers 

function getGroups(): Map<string, GroupData> {
    return GroupUtils.getGroups(loadedObjectGroup);
}

function getObjectToGroup(): Map<string, string> {
    return GroupUtils.getObjectToGroup(loadedObjectGroup);
}

function getGroupKey(mesh: Object3D, instanceId: number): string {
    return GroupUtils.getGroupKey(mesh, instanceId);
}

function getGroupChain(startGroupId: string): string[] {
    return GroupUtils.getGroupChain(loadedObjectGroup, startGroupId);
}

//  Group pivot helpers 

const _DEFAULT_GROUP_PIVOT = GroupUtils.DEFAULT_GROUP_PIVOT;
const _ZERO_VEC3 = new Vector3(0, 0, 0);

function normalizePivotToVector3(pivot: Vector3 | undefined, out = new Vector3()): Vector3 | null {
    return GroupUtils.normalizePivotToVector3(pivot, out);
}

function getGroupWorldMatrix(group: GroupData, out = new Matrix4()): Matrix4 {
    return GroupUtils.getGroupWorldMatrix(group, out);
}

function shouldUseGroupPivot(group: GroupData): boolean {
    return GroupUtils.shouldUseGroupPivot(group);
}

//  Selection caches 

const _isMultiSelection = Select.isMultiSelection;

function _revertEphemeralPivotUndoIfAny(): void {
    CustomPivot.revertEphemeralPivotUndoIfAny();
}

const _hasAnySelection = Select.hasAnySelection;
const _getSingleSelectedGroupId = Select.getSingleSelectedGroupId;
const _setPrimaryToFirstAvailable = Select.setPrimaryToFirstAvailable;

function _clearSelectionState(): void {
    Select.clearSelectionState({
        pushToVertexQueue: _pushToVertexQueue
    });
}

function _recomputePivotStateForSelection(): void {
    isCustomPivot = CustomPivot.recomputePivotStateForSelection(
        pivotMode,
        _isMultiSelection(),
        isCustomPivot,
        pivotOffset,
        currentSelection,
        loadedObjectGroup,
        {
            getSingleSelectedGroupId: Select.getSingleSelectedGroupId,
            getSingleSelectedMeshEntry: Select.getSingleSelectedMeshEntry
        }
    );
}

const invalidateSelectionCaches = Select.invalidateSelectionCaches;
const getSelectedItems = Select.getSelectedItems;

//  Module-level scene references 

let scene: Scene;
let camera: Camera;
let renderer: Renderer;
let controls: OrbitControlsLike;
let loadedObjectGroup: Group;
let transformControls: TransformControls | null = null;
let selectionHelper: Mesh | null = null;
let previousHelperMatrix = new Matrix4();
let positionDragValue: number | null = null;
let rotationDragValue: number | null = null;
let scaleDragValue: number | null = null;
let finePositionDragValue: number | null = null;
let fineRotationDragValue: number | null = null;
let fineScaleDragValue: number | null = null;
let dragAlign = false;
let rotationSensitivity = 1;
let rotateStartPointer: { x: number; y: number } | null = null;
let gizmoDistanceScale = true;
// Handle scale used when distance scaling is off; the translate arrows end up roughly one block long.
const fixedGizmoHandleScale = 1.6;

function applyRotationDragValue(): void {
    const step = isShortcutPressed('fineAdjust') ? fineRotationDragValue : rotationDragValue;
    transformControls?.setRotationSnap(step === null ? null : step * Math.PI / 180);
}

function applyGizmoDragValues(): void {
    const values = readGizmoDragValues();
    positionDragValue = values.position;
    rotationDragValue = values.rotation;
    scaleDragValue = values.scale;
    finePositionDragValue = values.finePosition;
    fineRotationDragValue = values.fineRotation;
    fineScaleDragValue = values.fineScale;
    dragAlign = values.align;
    rotationSensitivity = values.rotationSensitivity;
    gizmoDistanceScale = values.distanceScale;
    transformControls?.setTranslationSnap(null);
    applyRotationDragValue();
    transformControls?.setScaleSnap(null);
}

window.addEventListener('pde:gizmo-drag-values-changed', applyGizmoDragValues);
window.addEventListener('pde:shortcuts-changed', applyRotationDragValue);
window.addEventListener('pde:fine-adjust-changed', applyRotationDragValue);
window.addEventListener('keydown', applyRotationDragValue);
window.addEventListener('keyup', applyRotationDragValue);
window.addEventListener('blur', applyRotationDragValue);

//  Selection state 

const currentSelection: SelectionState = Select.currentSelection;
const selectedVertexKeys = new Set<string>();
const vertexQueue: QueueItem[] = [];
let suppressVertexQueue = false;

function _pushToVertexQueue(): void {
    VertexQueue.pushToVertexQueue({
        suppressVertexQueue,
        isVertexMode,
        selectionAnchorMode: _selectionAnchorMode,
        isCustomPivot,
        pivotOffset,
        multiSelectionExplicitPivot: _multiSelectionExplicitPivot,
        multiSelectionOriginAnchorValid: _multiSelectionOriginAnchorValid,
        multiSelectionOriginAnchorPosition: _multiSelectionOriginAnchorPosition,
        currentSelection,
        selectedVertexKeys,
        vertexQueue,
        selectionHelper,
        getSelectionCenterWorld: _getSelectionCenterWorld,
        getSelectionOriginWorld: (out = new Vector3()) => {
            const origin = SelectionCenter('origin', false, _ZERO_VEC3);
            return out.copy(origin);
        }
    });
}

//  Pivot / anchor state 

let pivotMode = 'origin';
let currentSpace: 'world' | 'local' = 'world';
let lastDirections: Record<string, string | null> = { X: null, Y: null, Z: null, XY: null, YZ: null, XZ: null };

const _gizmoAnchorPosition = new Vector3();
let _gizmoAnchorValid = false;

const _multiSelectionOriginAnchorPosition = new Vector3();
let _multiSelectionOriginAnchorValid = false;

const _multiSelectionOriginAnchorInitialPosition = new Vector3();
let _multiSelectionOriginAnchorInitialValid = false;
const _multiSelectionOriginAnchorInitialLocal = new Vector3();
let _multiSelectionOriginAnchorInitialLocalValid = false;

let _multiSelectionExplicitPivot = false;
const _multiSelectionAccumulatedRotation = new Quaternion();
let _selectionAnchorMode: 'default' | 'center' = 'default';

function _clearGizmoAnchor(): void {
    _gizmoAnchorValid = false;
    _gizmoAnchorPosition.set(0, 0, 0);

    _multiSelectionOriginAnchorValid = false;
    _multiSelectionOriginAnchorPosition.set(0, 0, 0);

    _multiSelectionOriginAnchorInitialValid = false;
    _multiSelectionOriginAnchorInitialPosition.set(0, 0, 0);
    _multiSelectionOriginAnchorInitialLocalValid = false;
    _multiSelectionOriginAnchorInitialLocal.set(0, 0, 0);

    _multiSelectionExplicitPivot = false;
    _multiSelectionAccumulatedRotation.set(0, 0, 0, 1);
}

function _getPrimaryWorldMatrix(out = new Matrix4()): Matrix4 | null {
    if (!currentSelection.primary) return null;
    const prim = currentSelection.primary;
    if (prim.type === 'group') {
        const groups = getGroups();
        const group = groups.get(prim.id);
        if (!group) return null;
        getGroupWorldMatrix(group, out);
    } else {
        const ref = Select.getPrimaryObjectRef();
        if (!ref) return null;
        Overlay.getInstanceWorldMatrix(ref.mesh, ref.instanceId, out);
    }
    if (_dragPreviewActive) out.premultiply(dragDeltaMatrix);
    return out;
}

function _getMultiSelectionPivotLocal(): Vector3 | undefined {
    if (!_isMultiSelection()) return undefined;
    const primaryWorld = _getPrimaryWorldMatrix(_TMP_MAT4_B);
    if (primaryWorld && selectionHelper) {
        return selectionHelper.position.clone().applyMatrix4(pseudoInvert(primaryWorld));
    }
    return _multiSelectionOriginAnchorInitialLocalValid
        ? _multiSelectionOriginAnchorInitialLocal.clone()
        : new Vector3();
}

function _setMultiAnchorInitial(worldPos: Vector3): void {
    _multiSelectionOriginAnchorInitialPosition.copy(worldPos);
    _multiSelectionOriginAnchorInitialValid = true;
    const mat = _getPrimaryWorldMatrix(_TMP_MAT4_B);
    if (mat) {
        _multiSelectionOriginAnchorInitialLocal.copy(worldPos).applyMatrix4(pseudoInvert(_TMP_MAT4_B.clone()));
        _multiSelectionOriginAnchorInitialLocalValid = true;
    } else {
        _multiSelectionOriginAnchorInitialLocalValid = false;
    }
}

function _captureMultiAnchorInitialIfNeeded(worldPos: Vector3): void {
    if (_multiSelectionOriginAnchorInitialValid) return;
    _setMultiAnchorInitial(worldPos);
}

function _resolveMultiAnchorInitialWorld(out = new Vector3()): Vector3 | null {
    if (_multiSelectionOriginAnchorInitialLocalValid) {
        const mat = _getPrimaryWorldMatrix(_TMP_MAT4_B);
        if (mat) {
            out.copy(_multiSelectionOriginAnchorInitialLocal).applyMatrix4(mat);
            return out;
        }
    }
    return null;
}

function _getSelectionCenterWorld(out = new Vector3()): Vector3 {
    const box = getSelectionBoundingBox();
    if (box && !box.isEmpty()) {
        return box.getCenter(out);
    }
    return out.copy(Select.calculateAvgOrigin());
}

function getSelectionCallbacks(): Select.SelectionCallbacks {
    return {
        revertEphemeralPivotUndoIfAny: () => _revertEphemeralPivotUndoIfAny(),
        detachTransformControls: () => transformControls!.detach(),
        clearGizmoAnchor: () => _clearGizmoAnchor(),
        setSelectionAnchorMode: (mode: 'default' | 'center') => { _selectionAnchorMode = mode; },
        resetPivotState: () => {
            pivotOffset.set(0, 0, 0);
            isCustomPivot = false;
        },
        recomputePivotState: () => _recomputePivotStateForSelection(),
        updateHelperPosition: () => updateHelperPosition(),
        updateSelectionOverlay: () => updateSelectionOverlay(),
        pushToVertexQueue: () => {
            vertexQueue.length = 0;
            selectedVertexKeys.clear();
        },
        hasVertexQueue: () => vertexQueue.length > 0
    };
}

function _replaceSelectionWithObjects(objectUuids: Iterable<string>, options?: { anchorMode?: string }): void {
    Select.replaceSelectionWithObjects(objectUuids, getSelectionCallbacks(), options);
}

function _replaceSelectionWithGroupsAndObjects(
    groupIds: Iterable<string>,
    objectUuids: Iterable<string>,
    options?: {
        anchorMode?: string;
        preserveAnchors?: boolean;
        primaryIsRangeStart?: boolean;
        explicitPrimary?: Select.PrimarySelection | null;
    }
): void {
    Select.replaceSelectionWithGroupsAndObjects(groupIds, objectUuids, getSelectionCallbacks(), options);
}

function _selectAllObjectsVisibleInScene(): Set<string> {
    return Select.selectAllObjectsVisibleInScene(loadedObjectGroup);
}

//  Drag state 

let gizmoLines: GizmoLines = {
    X: { original: [], negative: [] },
    Y: { original: [], negative: [] },
    Z: { original: [], negative: [] }
};
let gizmoPlanes: GizmoPlanes = {
    XY: { variants: { '++': [], '+-': [], '-+': [], '--': [] } },
    YZ: { variants: { '++': [], '+-': [], '-+': [], '--': [] } },
    XZ: { variants: { '++': [], '+-': [], '-+': [], '--': [] } }
};

const dragInitialMatrix = new Matrix4();
const dragInitialSelectionMatrix = new Matrix4();
const dragScaleFrame = new Matrix4();
const dragInitialQuaternion = new Quaternion();
const dragInitialScale = new Vector3();
// Scale snap restarts from these whenever fine adjust toggles mid-drag.
const scaleSnapBaseScale = new Vector3();
const scaleSnapBaseRatio = new Vector3();
const scaleSnapLastScale = new Vector3();
const scaleSnapLastRatio = new Vector3();
let scaleSnapFine = false;
const dragInitialPosition = new Vector3();
const dragInitialBoundingBox = new Box3();
const dragStartPivotBaseWorld = new Vector3();
let draggingMode: string | null = null;
let isFaceMode = false;
let isFaceDrag = false;
let selectedFace: BoxFace | null = null;
let selectedFaceKey = '';
// Face mode attaches the gizmo here, so the selection helper stays the pivot.
const faceHelper = new Object3D();
// The selection overlay outlines only this face while the face gizmo is shown.
const faceOverlayMatrix = new Matrix4();
const faceFrame = new Matrix4();
const faceBox = new Box3();
const faceDragFrame = new Matrix4();
const faceDragBox = new Box3();
const faceDragStart = new Vector3();
let isGizmoBusy = false;
let dragAnchorDirections: { x: boolean; y: boolean; z: boolean } = { x: true, y: true, z: true };
let previousGizmoMode = 'translate';
let isPivotEditMode = false;
let isVertexMode = false;
let isUniformScale = false;
let isCustomPivot = false;
let pivotOffset = new Vector3(0, 0, 0);

const _tmpPrevInvMatrix = new Matrix4();
const _tmpDeltaMatrix = new Matrix4();
const _dragTotalDeltaMatrix = new Matrix4();
const _identityMatrix = new Matrix4();
const _pendingHelperMatrix = new Matrix4();
const _meshToInstanceRanges = new Map<Object3D, InstanceIdRange[]>();
let selectionTransformDirty = false;
let dragHistoryBefore: TransformHistoryState | GeometryHistoryState | null = null;
let smartScaleCreationBefore: { objectUuids: Set<string>; groupIds: Set<string> } | null = null;
let _dragPreviewActive = false;
let _dragSelectedIdsByMesh = new Map<ObjectBatch, Set<number>>();

function getAffinePreviewRotation(): Quaternion {
    const matrix = _TMP_MAT4_A.copy(dragInitialMatrix).invert()
        .premultiply(_pendingHelperMatrix).multiply(dragInitialSelectionMatrix);
    return Overlay.getRotationFromMatrix(matrix);
}

// The selection's box in its own (possibly sheared) frame: face mode picks and drags its faces.
function getFaceFrameBox(frame: Matrix4, box: Box3): boolean {
    if (!_getPrimaryWorldMatrix(frame)) frame.makeRotationFromQuaternion(_multiSelectionAccumulatedRotation).setPosition(selectionHelper!.position);
    box.makeEmpty();
    if (Math.abs(frame.determinant()) < 1e-12) return false;
    const inverse = _TMP_MAT4_B.copy(frame).invert();
    const singleGroupId = _getSingleSelectedGroupId();
    if (singleGroupId) {
        const groupBox = Overlay.getGroupLocalBoundingBox(singleGroupId);
        if (!groupBox.isEmpty()) {
            Overlay.unionTransformedBox3(box, groupBox, Overlay.getGroupWorldMatrixWithFallback(singleGroupId, _TMP_MAT4_A).premultiply(inverse));
        }
    } else {
        for (const { mesh, instanceId } of getSelectedItems()) {
            const localBox = Overlay.getInstanceLocalBox(mesh, instanceId);
            if (localBox) Overlay.unionTransformedBox3(box, localBox, Overlay.getInstanceWorldMatrix(mesh, instanceId, _TMP_MAT4_A).premultiply(inverse));
        }
    }
    return !box.isEmpty();
}

function getFaceSelectionKey(): string {
    return [...currentSelection.groups, ...currentSelection.objects].join();
}

/** Puts the face gizmo on the picked face; false when there is none to show. */
function placeFaceGizmo(): boolean {
    if (getFaceSelectionKey() !== selectedFaceKey) selectedFace = null;
    if (!selectedFace || !getFaceFrameBox(faceFrame, faceBox)) return false;
    getFacePose(selectedFace, faceBox, faceFrame, faceHelper.position, faceHelper.quaternion);
    faceHelper.updateMatrixWorld();
    getFaceMatrix(selectedFace, faceBox, faceFrame, faceOverlayMatrix);
    return true;
}

function getSmartScaleCreatedSelection(): { groups: Set<string>; objects: Map<ObjectBatch, Set<number>> } {
    const before = smartScaleCreationBefore;
    const objects = new Map<ObjectBatch, Set<number>>();
    const refs = loadedObjectGroup.userData.objectUuidToInstance as Map<string, { mesh: ObjectBatch; instanceId: number }> | undefined;
    refs?.forEach(({ mesh, instanceId }, uuid) => {
        if (before?.objectUuids.has(uuid)) return;
        const ids = objects.get(mesh) ?? new Set<number>();
        ids.add(instanceId);
        objects.set(mesh, ids);
    });
    return {
        groups: new Set([...getGroups().keys()].filter(id => !before?.groupIds.has(id))),
        objects
    };
}

function captureDragHistoryBefore(): void {
    if (dragHistoryBefore) return;
    const objects = Select.toMeshMap(currentSelection.objects);
    const groups = new Set(currentSelection.groups);
    if (isMirrorModelingEnabled()) {
        const linked = getLinkedMirrorSelection(loadedObjectGroup, getDirectSelectedItems(), currentSelection.groups);
        linked.objects.forEach((ids, mesh) => {
            const affectedIds = objects.get(mesh) ?? new Set<number>();
            ids.forEach(id => affectedIds.add(id));
            objects.set(mesh, affectedIds);
        });
        linked.groups.forEach(id => groups.add(id));
    }
    const smartScale = transformControls!.mode === 'scale' && isSmartScaleEnabled();
    if (smartScale && !smartScaleCreationBefore) {
        const refs = loadedObjectGroup.userData.objectUuidToInstance as Map<string, unknown> | undefined;
        smartScaleCreationBefore = { objectUuids: new Set(refs?.keys()), groupIds: new Set(getGroups().keys()) };
    }
    dragHistoryBefore = isVertexMode || smartScale
        ? captureSelectionGeometryState(loadedObjectGroup, objects, groups)
        : captureSelectionTransformState(loadedObjectGroup, objects, groups);
}

function snapFromStart(current: number, start: number, step: number): number {
    return start + Math.round((current - start) / step) * step;
}

// Selection scale along each scale-frame axis: after a 90° turn a world-space handle scales another property axis.
function getFrameAxisScale(selection: Matrix4, frame: Matrix4, out: Vector3): Vector3 {
    out.setFromMatrixScale(selection);
    // A flat or nearly flat selection measures ~0 off its plane, which would explode the drag gain: use its column scales.
    if (Math.abs(selection.determinant()) <= 1e-6 * out.x * out.y * out.z) return out;
    const inverse = _TMP_VEC3_B.setFromMatrixScale(_TMP_MAT4_B.copy(selection).invert().multiply(frame));
    return out.set(1 / inverse.x, 1 / inverse.y, 1 / inverse.z);
}

function applyRelativeDragSnap(target: Object3D | null = selectionHelper, start = dragInitialPosition, startQuaternion = dragInitialQuaternion): void {
    if (!target || !transformControls) return;
    const fineAdjust = isShortcutPressed('fineAdjust');
    const positionStep = fineAdjust ? finePositionDragValue : positionDragValue;
    const scaleStep = fineAdjust ? fineScaleDragValue : scaleDragValue;
    if (transformControls.mode === 'translate' && positionStep !== null) {
        // Align snaps the gizmo onto the step grid; otherwise only the moved distance is stepped.
        const origin = dragAlign ? _TMP_VEC3_B.set(0, 0, 0) : start;
        const delta = _TMP_VEC3_A.copy(target.position).sub(origin);
        if (currentSpace === 'local') delta.applyQuaternion(_TMP_QUAT_A.copy(startQuaternion).invert());
        for (const axis of ['x', 'y', 'z'] as const) {
            // Undragged axes keep their off-grid value instead of jumping.
            if (dragAlign && !transformControls.axis?.includes(axis.toUpperCase())) continue;
            delta[axis] = Math.round(delta[axis] / positionStep) * positionStep;
        }
        if (currentSpace === 'local') delta.applyQuaternion(startQuaternion);
        target.position.copy(origin).add(delta);
    } else if (selectionHelper && transformControls.mode === 'scale' && (scaleDragValue !== null || fineScaleDragValue !== null)) {
        // The helper stores ratios; the drag setting is an increment of the actual selection scale.
        const scaleMatrix = _TMP_MAT4_A.copy(dragInitialSelectionMatrix);
        const primary = currentSelection.primary;
        const primaryRef = Select.getPrimaryObjectRef();
        if (primary?.type === 'object' && primaryRef) {
            // Match property values by excluding batch and player-head rendering transforms.
            scaleMatrix.multiply(renderModelTransform(loadedObjectGroup, primary.uuid,
                primaryRef.mesh, primaryRef.instanceId, _TMP_MAT4_B).invert());
        }
        const sourceScale = getFrameAxisScale(scaleMatrix, dragScaleFrame, _TMP_VEC3_A);
        const uniformScale = Math.max(sourceScale.x, sourceScale.y, sourceScale.z);
        if (fineAdjust !== scaleSnapFine) {
            // Toggling fine adjust restarts the drag here, so snapping needs a full step from this value.
            scaleSnapBaseScale.copy(scaleSnapLastScale);
            scaleSnapBaseRatio.copy(scaleSnapLastRatio);
            scaleSnapFine = fineAdjust;
        }
        for (const axis of ['x', 'y', 'z'] as const) {
            if (!transformControls.axis?.includes(axis.toUpperCase())) continue;
            const referenceScale = transformControls.axis === 'XYZ' ? uniformScale : sourceScale[axis];
            const step = scaleStep === null ? null : scaleStep * dragInitialScale[axis] / (referenceScale || 1);
            let ratio = selectionHelper.scale[axis] / dragInitialScale[axis];
            let gain = 1;
            if (referenceScale > 0 && referenceScale < 1) {
                // Read the pointer ratio so repeated change events cannot amplify the corrected scale.
                gain = 1 / referenceScale;
                if (transformControls.axis === 'XYZ') {
                    ratio = transformControls.pointEnd.length() / transformControls.pointStart.length();
                    if (transformControls.pointEnd.dot(transformControls.pointStart) < 0) ratio *= -1;
                } else {
                    const direction = _TMP_VEC3_B.set(0, 0, 0);
                    direction[axis] = 1;
                    direction.applyQuaternion(transformControls.worldQuaternionStart);
                    ratio = transformControls.pointEnd.dot(direction) / transformControls.pointStart.dot(direction);
                }
            }
            if (!Number.isFinite(ratio)) ratio = scaleSnapLastRatio[axis];
            const baseScale = scaleSnapBaseScale[axis];
            const current = baseScale + dragInitialScale[axis] * (ratio - scaleSnapBaseRatio[axis]) * gain;
            const next = step === null ? current : snapFromStart(current, dragAlign ? 0 : baseScale, step) || step;
            selectionHelper.scale[axis] = next;
            scaleSnapLastScale[axis] = next;
            scaleSnapLastRatio[axis] = ratio;
        }
    }
}

if (import.meta.env.DEV) {
    console.assert(Math.abs(snapFromStart(0.63, 0.37, 0.5) - 0.87) < 1e-9, 'Relative gizmo snapping moved the drag start value.');
    console.assert(Math.abs(getFrameAxisScale(new Matrix4().makeRotationY(Math.PI / 2).scale(new Vector3(1, 1, 0.5)), new Matrix4(), new Vector3()).x - 0.5) < 1e-9,
        'World-space scale snapping read the wrong axis after a 90° turn.');
}
function getItemUuid({ mesh, instanceId }: Select.SelectedItem): string | undefined {
    return objectUuidAt(loadedObjectGroup, mesh, instanceId);
}

function getDirectSelectedItems(): Select.SelectedItem[] {
    return Array.from(Select.toMeshMap(currentSelection.objects), ([mesh, ids]) =>
        [...ids].map(instanceId => ({ type: 'object' as const, mesh, instanceId }))
    ).flat();
}

//  Selection helpers 

function getGroupRotationQuaternion(groupId: string | null, out = new Quaternion()): Quaternion {
    if (!groupId) return out.set(0, 0, 0, 1);
    const m = Overlay.getGroupWorldMatrixWithFallback(groupId, _TMP_MAT4_A);
    const q = Overlay.getRotationFromMatrix(m);
    return out.copy(q);
}

function SelectionCenter(pivotMode: string, isCustomPivot: boolean, pivotOffset: Vector3): Vector3 {
    return CustomPivot.SelectionCenter(
        pivotMode,
        isCustomPivot,
        pivotOffset,
        currentSelection,
        loadedObjectGroup,
        {
            getSelectedItems,
            getSelectionBoundingBox,
            getSingleSelectedGroupId: _getSingleSelectedGroupId,
            getSingleSelectedMeshEntry: Select.getSingleSelectedMeshEntry,
            calculateAvgOrigin: Select.calculateAvgOrigin
        }
    );
}

function syncDragSelectionMask(): void {
    const nextIdsByMesh = new Map<ObjectBatch, Set<number>>();
    for (const { mesh, instanceId } of getSelectedItems()) {
        // Slots past the count hold no object.
        if (instanceId >= getInstanceCount(mesh)) continue;
        let ids = nextIdsByMesh.get(mesh);
        if (!ids) nextIdsByMesh.set(mesh, ids = new Set<number>());
        ids.add(instanceId);
    }

    const meshes = new Set([..._dragSelectedIdsByMesh.keys(), ...nextIdsByMesh.keys()]);
    for (const mesh of meshes) {
        const previousIds = _dragSelectedIdsByMesh.get(mesh) ?? new Set<number>();
        const nextIds = nextIdsByMesh.get(mesh) ?? new Set<number>();

        // A wholly (de)selected batch is one write. Selected slots are rewritten: other code resets the mask (head rebuilds, slot reuse).
        const count = getInstanceCount(mesh);
        if (!nextIds.size && previousIds.size === count) setInstanceValueRange(mesh, 0, count, dragSelectedAttributeName, 0);
        else for (const id of previousIds) if (!nextIds.has(id)) setInstanceValue(mesh, id, dragSelectedAttributeName, 0);
        if (count && nextIds.size === count) setInstanceValueRange(mesh, 0, count, dragSelectedAttributeName, 1);
        else for (const id of nextIds) setInstanceValue(mesh, id, dragSelectedAttributeName, 1);
    }
    _dragSelectedIdsByMesh = nextIdsByMesh;
}

function updateSelectionOverlay(notifySelection = true): void {
    if (notifySelection) syncDragSelectionMask();
    Overlay.updateSelectionOverlay(scene, renderer, currentSelection, vertexQueue, isVertexMode, selectionHelper, selectedVertexKeys,
        transformControls?.object === faceHelper ? faceOverlayMatrix : null);
    if (!notifySelection) {
        window.dispatchEvent(new CustomEvent('pde:object-transform-changed', {
            detail: { selection: currentSelection, pivotWorld: selectionHelper?.position.clone(), pivotMode,
                multiCustomPivotLocal: _getMultiSelectionPivotLocal(), dragging: true }
        }));
        return;
    }
    window.dispatchEvent(new CustomEvent('pde:selection-changed', { detail: currentSelection }));
    window.dispatchEvent(new CustomEvent('pde:selection-transform-context', {
        detail: {
            selection: currentSelection,
            pivotWorld: selectionHelper?.position.clone(),
            pivotMode,
            multiCustomPivotLocal: _getMultiSelectionPivotLocal()
        }
    }));
}

function _updateMultiSelectionOverlayDuringDrag(): void {
    Overlay.updateMultiSelectionOverlayDuringDrag(currentSelection, _pendingHelperMatrix, dragInitialMatrix);
}

function flushSelectionTransform(): void {
    if (!selectionTransformDirty) return;
    selectionTransformDirty = false;
    if (_pendingHelperMatrix.equals(previousHelperMatrix)) return;
    captureDragHistoryBefore();

    _tmpPrevInvMatrix.copy(previousHelperMatrix).invert();
    _tmpDeltaMatrix.multiplyMatrices(_pendingHelperMatrix, _tmpPrevInvMatrix);
    previousHelperMatrix.copy(_pendingHelperMatrix);
    _tmpPrevInvMatrix.copy(dragInitialMatrix).invert();
    _dragTotalDeltaMatrix.multiplyMatrices(_pendingHelperMatrix, _tmpPrevInvMatrix);
    dragDeltaMatrix.copy(_dragTotalDeltaMatrix);
    _dragPreviewActive = true;
    if (isMirrorModelingEnabled()) {
        applyLinkedMirrorDelta(loadedObjectGroup, _tmpDeltaMatrix, getDirectSelectedItems(), currentSelection.groups);
    }
    Overlay.syncSelectionOverlay(_tmpDeltaMatrix);
    _updateMultiSelectionOverlayDuringDrag();
    window.dispatchEvent(new CustomEvent('pde:object-transform-changed', {
        detail: {
            selection: currentSelection,
            pivotWorld: selectionHelper!.position.clone(),
            pivotMode,
            multiCustomPivotLocal: _getMultiSelectionPivotLocal(),
            deltaMatrix: _tmpDeltaMatrix.clone(),
            dragging: true
        }
    }));
}

function commitSelectionTransform(): void {
    flushSelectionTransform();
    if (!_dragPreviewActive) return;

    if (!_dragTotalDeltaMatrix.equals(_identityMatrix)) {
        applyDeltaToSelection({
            deltaMatrix: _dragTotalDeltaMatrix,
            meshToInstanceRanges: _meshToInstanceRanges,
            selectedGroupIds: currentSelection.groups,
            loadedObjectGroup
        });
        Overlay.commitSelectionOverlay(_dragTotalDeltaMatrix, currentSelection);
    }
    _dragPreviewActive = false;
    dragDeltaMatrix.identity();
}

function resetSelectionAndDeselect(): void {
    resetSmartScaleSession();
    if (_hasAnySelection() || vertexQueue.length > 0) {
        _revertEphemeralPivotUndoIfAny();
        transformControls!.detach();
        _clearSelectionState();
        vertexQueue.length = 0;
        selectedVertexKeys.clear();
        _clearGizmoAnchor();

        pivotOffset.set(0, 0, 0);
        isCustomPivot = false;
        _selectionAnchorMode = 'default';

        invalidateSelectionCaches();
        updateSelectionOverlay();
        lastDirections = { X: null, Y: null, Z: null, XY: null, YZ: null, XZ: null };
        console.log('선택 제거');
    }
}

function setGizmoMaterialOpacity(meshes: Mesh[], opacity: number): void {
    meshes.forEach(mesh => {
        if (!mesh.material) return;
        const material = mesh.material as GizmoMaterial;
        material.transparent = true;
        material.opacity = opacity;
        material._opacity = opacity;
    });
}

function getPlaneDirection(planeName: GizmoPlaneName, direction: Vector3): GizmoPlaneDirection {
    if (planeName === 'XY') return `${direction.x > 0 ? '+' : '-'}${direction.y > 0 ? '+' : '-'}` as GizmoPlaneDirection;
    if (planeName === 'YZ') return `${direction.y > 0 ? '+' : '-'}${direction.z > 0 ? '+' : '-'}` as GizmoPlaneDirection;
    return `${direction.x > 0 ? '+' : '-'}${direction.z > 0 ? '+' : '-'}` as GizmoPlaneDirection;
}

function refreshAnimationPivotState(): void {
    CustomPivot.clearEphemeralPivotUndo();
    // A center-anchored selection (select all, marquee) follows its bounds, not the primary's pivot.
    if (_isMultiSelection() && (_multiSelectionExplicitPivot || _selectionAnchorMode === 'center')) return;
    if (_isMultiSelection()) {
        const primary = currentSelection.primary;
        let pivot: Vector3 | null = null;
        if (primary?.type === 'group') {
            const group = getGroups().get(primary.id);
            if (shouldUseGroupPivot(group)) pivot = normalizePivotToVector3(group.pivot);
        } else if (primary?.type === 'object') {
            const ref = Select.getPrimaryObjectRef();
            const local = ref && getInstancePivot(ref.mesh, ref.instanceId);
            if (ref && local) pivot = local.clone().applyMatrix4(Overlay.getInstanceWorldMatrix(ref.mesh, ref.instanceId, _TMP_MAT4_A));
        }
        isCustomPivot = !!pivot;
        _multiSelectionOriginAnchorValid = !!pivot;
        _multiSelectionOriginAnchorInitialValid = false;
        _multiSelectionOriginAnchorInitialLocalValid = false;
        if (pivot) {
            _multiSelectionOriginAnchorPosition.copy(pivot);
            _setMultiAnchorInitial(pivot);
        }
    }
    _recomputePivotStateForSelection();
}

function updateHelperPosition(): void {
    const items = getSelectedItems();
    if (items.length === 0 && !_hasAnySelection()) return;

    const isMulti = _isMultiSelection();
    if (!isMulti && !currentSelection.primary) _setPrimaryToFirstAvailable();

    if (!isCustomPivot && !_multiSelectionOriginAnchorValid && _isMultiSelection() && currentSelection.primary && _selectionAnchorMode !== 'center') {
        let primaryPivotWorld: Vector3 | null = null;
        const prim = currentSelection.primary;

        if (prim.type === 'group') {
            const groups = getGroups();
            const group = groups.get(prim.id);
            if (group) {
                if (shouldUseGroupPivot(group)) {
                    primaryPivotWorld = normalizePivotToVector3(group.pivot, _TMP_VEC3_A);
                }
                if (!primaryPivotWorld) {
                    primaryPivotWorld = Overlay.getGroupOriginWorld(prim.id, _TMP_VEC3_A);
                }
            }
        } else if (prim.type === 'object') {
            const ref = Select.getPrimaryObjectRef();
            if (ref) {
                const { mesh, instanceId } = ref;
                const custom = getInstancePivot(mesh, instanceId);

                if (custom) {
                    const tempMat = _TMP_MAT4_A;
                    getInstanceMatrix(mesh, instanceId, tempMat);
                    tempMat.premultiply(mesh.matrixWorld);
                    primaryPivotWorld = custom.clone().applyMatrix4(tempMat);
                } else {
                    primaryPivotWorld = CustomPivot.getObjectOriginWorld(mesh, instanceId, _TMP_VEC3_B);
                }
            }
        }

        if (primaryPivotWorld) {
            _multiSelectionOriginAnchorPosition.copy(primaryPivotWorld);
            _multiSelectionOriginAnchorValid = true;
            _captureMultiAnchorInitialIfNeeded(primaryPivotWorld);
        }
    }

    if (pivotMode === 'origin' && isMulti && !_multiSelectionOriginAnchorValid && _gizmoAnchorValid) {
        _multiSelectionOriginAnchorPosition.copy(_gizmoAnchorPosition);
        _multiSelectionOriginAnchorValid = true;
        // NOTE: _gizmoAnchorPosition 은 이전 모드의 world 좌표일 수 있으므로
        // _captureMultiAnchorInitialIfNeeded 를 호출하지 않음.
        // 로컬 초기값 캡처는 Block 1(primaryPivotWorld)에서만 수행.
    }

    const shouldPrioritizeMultiCustomPivot = _multiSelectionExplicitPivot || isCustomPivot;
    const lockMultiOrigin =
        (pivotMode === 'origin') &&
        isMulti &&
        _multiSelectionOriginAnchorValid &&
        (_selectionAnchorMode !== 'center' || shouldPrioritizeMultiCustomPivot);
    if (lockMultiOrigin) {
        // 로컬 좌표에서 world 위치 재계산: center 모드에서 이동 후 world 앵커가 stale 되는 문제 원천 차단
        const refreshedFromLocal = _resolveMultiAnchorInitialWorld(new Vector3());
        if (refreshedFromLocal) {
            _multiSelectionOriginAnchorPosition.copy(refreshedFromLocal);
        }
        selectionHelper!.position.copy(_multiSelectionOriginAnchorPosition);
        _gizmoAnchorPosition.copy(_multiSelectionOriginAnchorPosition);
        _gizmoAnchorValid = true;
    } else {
        const useCenterAnchorMode = (_selectionAnchorMode === 'center') && !shouldPrioritizeMultiCustomPivot;
        const center = useCenterAnchorMode
            ? _getSelectionCenterWorld(new Vector3())
            : SelectionCenter(pivotMode, isCustomPivot, pivotOffset);
        selectionHelper!.position.copy(center);
        _gizmoAnchorPosition.copy(center);
        _gizmoAnchorValid = true;

        if (pivotMode === 'origin' && isMulti) {
            _multiSelectionOriginAnchorPosition.copy(center);
            _multiSelectionOriginAnchorValid = true;
            // drag 선택처럼 primary가 없는 경우: 첫 번째 오브젝트를 primary로 설정하고
            // center를 그 primary의 로컬 좌표에 저장. 이후 이동 후 pivot mode 전환 시
            // _resolveMultiAnchorInitialWorld()가 올바른 현재 중앙을 반환하게 됨.
            if (!currentSelection.primary) _setPrimaryToFirstAvailable();
            _captureMultiAnchorInitialIfNeeded(center);
        }
    }

    const gizmoPos = selectionHelper!.position;

    let localPos: Vector3 | null = null;
    if (currentSelection.primary) {
        const prim = currentSelection.primary;
        const tempMat = _TMP_MAT4_A;
        if (prim.type === 'group') {
            Overlay.getGroupWorldMatrixWithFallback(prim.id, tempMat);
        } else {
            const ref = Select.getPrimaryObjectRef();
            if (ref) Overlay.getInstanceWorldMatrix(ref.mesh, ref.instanceId, tempMat);
            else tempMat.identity();
        }

        const inv = pseudoInvert(_TMP_MAT4_B.copy(tempMat));
        localPos = gizmoPos.clone().applyMatrix4(inv);
    }

    if (localPos && currentSelection.primary) {
        const prim = currentSelection.primary;
        const idStr = prim.type === 'group' ? `G_${prim.id}` : `O_${prim.uuid}`;
        const queueKey = `QUEUE_${idStr}_${localPos.x.toFixed(4)}_${localPos.y.toFixed(4)}_${localPos.z.toFixed(4)}`;
        if (selectedVertexKeys.has(queueKey)) {
            selectedVertexKeys.delete(queueKey);
            const centerKey = `CENTER_${gizmoPos.x.toFixed(4)}_${gizmoPos.y.toFixed(4)}_${gizmoPos.z.toFixed(4)}`;
            selectedVertexKeys.add(centerKey);
        }
    }

    const singleGroupId = _getSingleSelectedGroupId();
    if (singleGroupId) {
        const groups = getGroups();
        const group = groups.get(singleGroupId);
        if (currentSpace === 'world') {
            selectionHelper!.quaternion.set(0, 0, 0, 1);
        } else if (group) {
            getGroupRotationQuaternion(singleGroupId, selectionHelper!.quaternion);
        } else {
            selectionHelper!.quaternion.set(0, 0, 0, 1);
        }
        selectionHelper!.scale.set(1, 1, 1);
    } else if (items.length > 0) {
        if (currentSpace === 'world') {
            selectionHelper!.quaternion.set(0, 0, 0, 1);
        } else {
            if (currentSelection.primary) {
                if (currentSelection.primary.type === 'group') {
                    getGroupRotationQuaternion(currentSelection.primary.id, selectionHelper!.quaternion);
                } else if (currentSelection.primary.type === 'object') {
                    const ref = Select.getPrimaryObjectRef();
                    if (ref) {
                        const { mesh, instanceId } = ref;
                        const instanceMatrix = _TMP_MAT4_A;
                        getInstanceMatrix(mesh, instanceId, instanceMatrix);
                        const worldMatrix = instanceMatrix.premultiply(mesh.matrixWorld);
                        selectionHelper!.quaternion.copy(Overlay.getRotationFromMatrix(worldMatrix));
                    }
                }
            } else {
                selectionHelper!.quaternion.copy(_multiSelectionAccumulatedRotation);
            }
        }
        selectionHelper!.scale.set(1, 1, 1);
    } else {
        selectionHelper!.quaternion.set(0, 0, 0, 1);
        selectionHelper!.scale.set(1, 1, 1);
    }

    selectionHelper!.updateMatrixWorld();
    const gizmoLocked = isVertexMode || isRigJointLocked(loadedObjectGroup, currentSelection.objects);
    const faceShown = isFaceMode && !gizmoLocked && placeFaceGizmo();
    if (!gizmoLocked && (!isFaceMode || faceShown)) {
        transformControls!.attach(faceShown ? faceHelper : selectionHelper!);
    } else {
        transformControls!.detach();
    }
    previousHelperMatrix.copy(selectionHelper!.matrixWorld);
}

let _pivotEditPreviousPivotMode: string | null = null;

function applySelection(mesh: Object3D | null, instanceIds: number[], groupId: string | null = null): void {
    _revertEphemeralPivotUndoIfAny();
    _clearSelectionState();
    _clearGizmoAnchor();
    _selectionAnchorMode = 'default';

    if (groupId) {
        currentSelection.groups.add(groupId);
        currentSelection.primary = { type: 'group', id: groupId };
    } else if (mesh && Array.isArray(instanceIds) && instanceIds.length > 0) {
        currentSelection.objects = Select.toObjectUuids(new Map([[mesh as ObjectBatch, new Set(instanceIds)]]));
        Select.setPrimaryToFirstAvailable();
    }

    invalidateSelectionCaches();
    _recomputePivotStateForSelection();

    updateHelperPosition();
    updateSelectionOverlay();

    if (groupId) {
        console.log(`그룹 선택: ${groupId}`);
    } else if (mesh && Array.isArray(instanceIds)) {
        console.log(`선택됨 InstancedMesh (IDs: ${instanceIds.join(',')})`);
    }
}

function _commitSelectionChange(): void {
    invalidateSelectionCaches();
    if (_hasAnySelection() && !currentSelection.primary) {
        _setPrimaryToFirstAvailable();
    }
    _recomputePivotStateForSelection();
    updateHelperPosition();
    updateSelectionOverlay();
}

function _promoteVertexQueueBundleOnExit(): boolean {
    return VertexQueue.promoteVertexQueueBundleOnExit({
        vertexQueue,
        replaceSelectionWithGroupsAndObjects: _replaceSelectionWithGroupsAndObjects
    });
}

function _emitSceneUpdated(): void {
    window.dispatchEvent(new CustomEvent<SceneUpdatedDetail>('pde:scene-updated', {
        detail: { skipGizmoRefresh: true }
    }));
}

function _handleSceneUpdated(event: Event): void {
    // The first click must not build every picking tree.
    warmSceneRaycast(loadedObjectGroup);
    const detail = (event as CustomEvent<SceneUpdatedDetail>).detail;
    if (detail?.skipGizmoRefresh) return;
    if (detail?.pivotChanged) pivotMode = 'origin';
    if (!_hasAnySelection()) {
        transformControls?.detach();
        _clearGizmoAnchor();
    }
    invalidateSelectionCaches();
    _recomputePivotStateForSelection();
    updateHelperPosition();
    updateSelectionOverlay();
}

function _runWithoutVertexQueue<T>(fn: () => T): T {
    suppressVertexQueue = true;
    vertexQueue.length = 0;
    try {
        return fn();
    } finally {
        suppressVertexQueue = false;
    }
}

function _getGizmoCommandCallbacks() {
    return {
        getSelectedItems,
        hasAnySelection: _hasAnySelection,
        getGroups,
        getSingleSelectedGroupId: _getSingleSelectedGroupId,
        getGroupKey,
        invalidateSelectionCaches,
        applySelection,
        resetSelectionAndDeselect,
        emitSceneUpdated: _emitSceneUpdated
    };
}

function createGroup(): string | undefined {
    const linkedBefore = getLinkedMirrorSelection(loadedObjectGroup, getDirectSelectedItems(), currentSelection.groups);
    const objectsBefore = [
        ...getDirectSelectedItems(),
        ...Array.from(linkedBefore.objects, ([mesh, ids]) => [...ids].map(instanceId => ({ mesh, instanceId }))).flat()
    ];
    const groupIdsBefore = new Set([...currentSelection.groups, ...linkedBefore.groups]);
    const knownGroupIds = new Set(getGroups().keys());
    const before = captureGroupStructureState(loadedObjectGroup, groupIdsBefore, objectsBefore);
    const groupId = _runWithoutVertexQueue(() => {
        const linked = getLinkedMirrorSelection(loadedObjectGroup, getDirectSelectedItems(), currentSelection.groups);
        const sourceGroupId = createGroupCommand(loadedObjectGroup, currentSelection, _getGizmoCommandCallbacks());
        if (!sourceGroupId || (linked.objects.size === 0 && linked.groups.size === 0)) return sourceGroupId;

        _replaceSelectionWithGroupsAndObjects(linked.groups, Select.toObjectUuids(linked.objects));
        const mirrorGroupId = createGroupCommand(loadedObjectGroup, currentSelection, _getGizmoCommandCallbacks());
        linkMirrorPair(getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs'), sourceGroupId, mirrorGroupId);
        if (mirrorGroupId) inheritLinkedMirrorPlane(loadedObjectGroup, linked, sourceGroupId, mirrorGroupId);
        applySelection(null, [], sourceGroupId);
        return sourceGroupId;
    });
    if (groupId) recordGroupStructureChange(
        loadedObjectGroup,
        before,
        [...getGroups().keys()].filter(id => !knownGroupIds.has(id)),
        objectsBefore
    );
    return groupId;
}

function ungroupGroup(groupIds: string | readonly string[], deselect = false): void {
    const groups = getGroups();
    const requestedIds = [...new Set(typeof groupIds === 'string' ? [groupIds] : groupIds)].filter(id => groups.has(id));
    if (requestedIds.length === 0) return;
    try {
        const pairs = getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs');
        assertAnimationParentsInvertible(loadedObjectGroup, requestedIds.flatMap(id => [
            groups.get(id)?.parent, isMirrorModelingEnabled() ? groups.get(pairs.get(id))?.parent : null
        ]));
    } catch (error) { window.alert(error instanceof Error ? error.message : String(error)); return; }
    const before = captureGroupStructureState(loadedObjectGroup, requestedIds);
    let changed = false;
    _runWithoutVertexQueue(() => {
        const pairs = getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs');
        const targets: string[] = [];
        const seen = new Set<string>();
        for (const groupId of requestedIds) {
            const partnerId = isMirrorModelingEnabled() ? pairs.get(groupId) : undefined;
            for (const id of [partnerId, groupId]) {
                if (id && !seen.has(id)) {
                    seen.add(id);
                    targets.push(id);
                }
            }
            pairs.delete(groupId);
            if (partnerId) pairs.delete(partnerId);
        }
        changed = ungroupGroupsCommand(loadedObjectGroup, targets, _getGizmoCommandCallbacks(), !deselect);
    });
    if (changed) recordGroupStructureChange(loadedObjectGroup, before, requestedIds);
}

function deleteSelectedItems(): void {
    if (!_hasAnySelection()) return;
    const beforeUi = captureHistoryUiState();
    const delta = _runWithoutVertexQueue(() => {
        const linked = getLinkedMirrorSelection(loadedObjectGroup, getDirectSelectedItems(), currentSelection.groups);
        if (linked.objects.size > 0 || linked.groups.size > 0) {
            _replaceSelectionWithGroupsAndObjects([...currentSelection.groups, ...linked.groups],
                [...currentSelection.objects, ...Select.toObjectUuids(linked.objects)]);
        }
        return deleteSelectedItemsCommand(loadedObjectGroup, currentSelection, _getGizmoCommandCallbacks());
    });
    if (!delta) return;
    const afterUi = captureHistoryUiState();
    recordStateChange({
        before: { deleted: false, ui: beforeUi },
        after: { deleted: true, ui: afterUi },
        apply: state => {
            if (state.deleted) delta.redo();
            else delta.undo();
            restoreHistoryUiState(state.ui);
        },
        refresh: () => refreshHistory(loadedObjectGroup),
        dispose: () => delta.dispose()
    });
}

function getDuplicateCommandCallbacks(): DuplicateCommandCallbacks {
    return {
        hasAnySelection: _hasAnySelection,
        isMultiSelection: _isMultiSelection,
        beginSelectionReplace: _beginSelectionReplace,
        setPrimaryToFirstAvailable: _setPrimaryToFirstAvailable,
        invalidateSelectionCaches,
        recomputePivotStateForSelection: _recomputePivotStateForSelection,
        updateHelperPosition,
        updateSelectionOverlay,
        emitSceneUpdated: _emitSceneUpdated,
        getCustomPivotState: () => ({ isCustomPivot, pivotOffset: pivotOffset.clone() }),
        restoreCustomPivotState: state => {
            isCustomPivot = true;
            pivotOffset.copy(state.pivotOffset);
        }
    };
}

function duplicateSelected(): void {
    if (!_hasAnySelection()) return;
    const beforeUi = captureHistoryUiState();
    _runWithoutVertexQueue(() => {
        let sourceUuids = getSelectedItems().map(getItemUuid);
        let sourceGroupIds = [...currentSelection.groups];
        let sourceObjects = new Set(currentSelection.objects);
        let sourcePrimary = currentSelection.primary;
        const mirrorModeling = isMirrorModelingEnabled();
        const hasMirrorPair = mirrorModeling && (
            sourceUuids.some(uuid => uuid && getMirrorPairs(loadedObjectGroup, 'objectMirrorPairs').has(uuid))
            || sourceGroupIds.some(id => getMirrorPairs(loadedObjectGroup, 'groupMirrorPairs').has(id))
        );
        const duplicateCallbacks = getDuplicateCommandCallbacks();
        const firstCreated = duplicateSelectedCommand(loadedObjectGroup, currentSelection, _selectionAnchorMode, duplicateCallbacks);
        if (!firstCreated) return;
        if (!mirrorModeling) {
            recordCreationChange(loadedObjectGroup, firstCreated, beforeUi);
            return;
        }

        let secondCreated: typeof firstCreated | null = null;
        if (hasMirrorPair) {
            sourceUuids = getSelectedItems().map(getItemUuid);
            sourceGroupIds = [...currentSelection.groups];
            sourceObjects = new Set(currentSelection.objects);
            sourcePrimary = currentSelection.primary;
            secondCreated = duplicateSelectedCommand(loadedObjectGroup, currentSelection, _selectionAnchorMode, duplicateCallbacks);
        }
        const mirroredUuids = getSelectedItems().map(getItemUuid);
        const mirroredGroupIds = [...currentSelection.groups];
        _replaceSelectionWithGroupsAndObjects(new Set(sourceGroupIds), sourceObjects, {
            preserveAnchors: true,
            explicitPrimary: sourcePrimary
        });
        reflectGroups(loadedObjectGroup, new Set(mirroredGroupIds), 'x', mirrorModelingPivot);
        const flipPromise = flipObjectUuids(loadedObjectGroup, mirroredUuids, 'x', mirrorModelingPivot, mirroredGroupIds.length > 0 ? 'center' : pivotMode, undefined, mirrorModelingPivot);
        sourceGroupIds.forEach((id, index) => linkMirrorGroupPair(loadedObjectGroup, id, mirroredGroupIds[index]));
        updateHelperPosition();
        updateSelectionOverlay();
        _emitSceneUpdated();

        void flipPromise.then(finalUuids => {
            sourceUuids.forEach((uuid, index) => linkMirrorPair(getMirrorPairs(loadedObjectGroup, 'objectMirrorPairs'), uuid, finalUuids[index]));
            const createdGroups = new Set(hasMirrorPair
                ? [...firstCreated.groups, ...(secondCreated?.groups ?? [])]
                : firstCreated.groups);
            const createdObjects = new Map<ObjectBatch, Set<number>>();
            if (hasMirrorPair) firstCreated.objects.forEach((ids, mesh) => createdObjects.set(mesh, new Set(ids)));
            for (const uuid of finalUuids) {
                const ref = uuid ? (loadedObjectGroup.userData.objectUuidToInstance as Map<string, { mesh: ObjectBatch; instanceId: number }> | undefined)?.get(uuid) : undefined;
                if (!ref) continue;
                const ids = createdObjects.get(ref.mesh) ?? new Set<number>();
                ids.add(ref.instanceId);
                createdObjects.set(ref.mesh, ids);
            }
            updateHelperPosition();
            updateSelectionOverlay();
            _emitSceneUpdated();
            recordCreationChange(loadedObjectGroup, { groups: createdGroups, objects: createdObjects }, beforeUi);
            finalUuids.history?.dispose();
        }).catch(error => console.error('미러링 복제에 실패했습니다.', error))
            ;
    });
}

function knifeSelected(): void {
    if (!_hasAnySelection()) return;
    const x = Number(document.querySelector<HTMLInputElement>('.toolbar-dimensions input[name="x"]')?.value);
    const y = Number(document.querySelector<HTMLInputElement>('.toolbar-dimensions input[name="y"]')?.value);
    const z = Number(document.querySelector<HTMLInputElement>('.toolbar-dimensions input[name="z"]')?.value);
    const linked = getLinkedMirrorSelection(loadedObjectGroup, getDirectSelectedItems(), currentSelection.groups);
    const affectedObjects = Select.toMeshMap(currentSelection.objects);
    linked.objects.forEach((ids, mesh) => {
        const affectedIds = affectedObjects.get(mesh) ?? new Set<number>();
        ids.forEach(id => affectedIds.add(id));
        affectedObjects.set(mesh, affectedIds);
    });
    const before = captureSelectionGeometryState(
        loadedObjectGroup, affectedObjects, new Set([...currentSelection.groups, ...linked.groups])
    );
    const primary = currentSelection.primary;

    _runWithoutVertexQueue(() => {
        try {
            const result = knifeSelection(loadedObjectGroup, currentSelection, x, y, z, isMirrorModelingEnabled());
            if (!result.changed) return;
            _replaceSelectionWithGroupsAndObjects(result.groups, Select.toObjectUuids(result.objects), {
                anchorMode: isCustomPivot || _multiSelectionOriginAnchorValid ? _selectionAnchorMode : 'center',
                preserveAnchors: true,
                explicitPrimary: primary
            });
            _emitSceneUpdated();
            recordGeometryAndCreationChange(loadedObjectGroup, before, result.created);
        } catch (error) {
            applyGeometryHistoryState(loadedObjectGroup, before);
            invalidateSelectionCaches();
            updateHelperPosition();
            updateSelectionOverlay();
            console.error('나이프 실행에 실패했습니다.', error);
            window.alert(error instanceof Error ? error.message : '나이프 실행에 실패했습니다.');
        }
    });
}

async function flipSelected(axis: FlipAxis): Promise<void> {
    if (!_hasAnySelection() || !selectionHelper) return;
    const isMulti = _isMultiSelection();
    const activePivotMode = pivotMode;
    const selectedGroupIds = new Set(currentSelection.groups);
    // Groups and center-anchored selections (select all, marquee) pivot on the bounds center, so they flip in place.
    const preserveBounds = selectedGroupIds.size > 0
        || isMulti && _selectionAnchorMode === 'center' && !_multiSelectionExplicitPivot && !isCustomPivot;
    updateHelperPosition();
    const pivotWorld = activePivotMode === 'center' || preserveBounds
        ? _getSelectionCenterWorld()
        : selectionHelper.position.clone();
    const multiPivotState = isMulti ? {
        isCustomPivot,
        pivotOffset: pivotOffset.clone(),
        explicitPivot: _multiSelectionExplicitPivot,
        anchorMode: _selectionAnchorMode
    } : null;
    const selectedUuids = getSelectedItems().map(getItemUuid);
    const selected = new Set(selectedUuids);
    const pairs = getMirrorPairs(loadedObjectGroup, 'objectMirrorPairs');
    const linkedUuids = selectedUuids.map(uuid => uuid && !selected.has(pairs.get(uuid)) ? pairs.get(uuid) : undefined);
    const allUuids = [...selectedUuids, ...linkedUuids];
    const resolvedNextNames = await resolveMirroredBlockNames(loadedObjectGroup, allUuids, axis);
    const names = loadedObjectGroup.userData.objectNames as Map<string, string> | undefined;
    const headUuids = allUuids.filter((uuid): uuid is string => !!uuid && (names?.get(uuid) ?? '').startsWith('player_head'));
    const captureHeadAtlases = loadedObjectGroup.userData.capturePlayerHeadAtlasState as ((uuids?: Iterable<string>) => unknown) | undefined;
    const restoreHeadAtlases = loadedObjectGroup.userData.restorePlayerHeadAtlasState as ((state: unknown) => void) | undefined;
    const beforeHeadAtlases = headUuids.length ? captureHeadAtlases?.(headUuids) : undefined;
    const refs = loadedObjectGroup.userData.objectUuidToInstance as Map<string, { mesh: ObjectBatch; instanceId: number }> | undefined;
    const affectedObjects = new Map<ObjectBatch, Set<number>>();
    for (const uuid of allUuids) {
        const ref = uuid ? refs?.get(uuid) : undefined;
        if (!ref) continue;
        const ids = affectedObjects.get(ref.mesh) ?? new Set<number>();
        ids.add(ref.instanceId);
        affectedObjects.set(ref.mesh, ids);
    }
    const before = captureSelectionTransformState(loadedObjectGroup, affectedObjects, selectedGroupIds);
    reflectGroups(loadedObjectGroup, selectedGroupIds, axis, pivotWorld);
    const sourceResult = await flipObjectUuids(
        loadedObjectGroup, selectedUuids, axis, pivotWorld,
        preserveBounds ? 'center' : activePivotMode,
        updateSelectionOverlay, undefined, false, resolvedNextNames.slice(0, selectedUuids.length)
    );
    const linkedResult = await flipObjectUuids(
        loadedObjectGroup, linkedUuids, axis, undefined, activePivotMode,
        undefined, undefined, false, resolvedNextNames.slice(selectedUuids.length)
    );
    if (multiPivotState) {
        isCustomPivot = multiPivotState.isCustomPivot;
        pivotOffset.copy(multiPivotState.pivotOffset);
        _multiSelectionExplicitPivot = multiPivotState.explicitPivot;
        _selectionAnchorMode = multiPivotState.anchorMode;
    }
    _recomputePivotStateForSelection();
    if (isMulti) {
        _gizmoAnchorPosition.copy(pivotWorld);
        _gizmoAnchorValid = true;
        if (activePivotMode === 'origin') {
            _multiSelectionOriginAnchorPosition.copy(pivotWorld);
            _multiSelectionOriginAnchorValid = true;
            _setMultiAnchorInitial(pivotWorld);
        } else if (_multiSelectionOriginAnchorValid) {
            const axisIndex = { x: 0, y: 1, z: 2 }[axis];
            _multiSelectionOriginAnchorPosition.setComponent(
                axisIndex,
                2 * pivotWorld.getComponent(axisIndex) - _multiSelectionOriginAnchorPosition.getComponent(axisIndex)
            );
            _setMultiAnchorInitial(_multiSelectionOriginAnchorPosition);
        }
    }
    updateHelperPosition();
    updateSelectionOverlay();
    _emitSceneUpdated();
    const replacements = [sourceResult.history, linkedResult.history].filter((history): history is NonNullable<typeof history> => !!history);
    if (replacements.length || beforeHeadAtlases !== undefined) {
        const afterObjects = new Map<ObjectBatch, Set<number>>();
        for (const uuid of [...sourceResult, ...linkedResult]) {
            const ref = uuid ? refs?.get(uuid) : undefined;
            if (!ref) continue;
            const ids = afterObjects.get(ref.mesh) ?? new Set<number>();
            ids.add(ref.instanceId);
            afterObjects.set(ref.mesh, ids);
        }
        await recordReplacementTransformChange(
            loadedObjectGroup,
            before,
            captureTransformState(loadedObjectGroup, afterObjects, selectedGroupIds),
            replacements,
            beforeHeadAtlases !== undefined && restoreHeadAtlases ? {
                before: beforeHeadAtlases,
                after: captureHeadAtlases?.(sourceResult.filter((uuid): uuid is string => !!uuid).concat(linkedResult.filter((uuid): uuid is string => !!uuid))),
                apply: restoreHeadAtlases
            } : undefined
        );
    } else recordTransformChange(loadedObjectGroup, before);
}

//  Main entry point 

export function initGizmo({
    scene: s,
    camera: cam,
    renderer: rend,
    controls: orbitControls,
    loadedObjectGroup: lg,
    setControls
}: InitGizmoParams): InitGizmoResult {
    scene = s; camera = cam; renderer = rend; controls = orbitControls; loadedObjectGroup = lg;
    Overlay.setLoadedObjectGroup(lg);
    Select.setLoadedObjectGroup(lg);
    setHistorySelection(currentSelection);
    setHistoryGizmoState(
        () => ({
            isVertexMode,
            pivotMode,
            vertexQueue,
            selectedVertexKeys,
            isCustomPivot,
            pivotOffset: pivotOffset.clone(),
            gizmoAnchorValid: _gizmoAnchorValid,
            gizmoAnchorPosition: _gizmoAnchorPosition.clone(),
            multiSelectionOriginAnchorValid: _multiSelectionOriginAnchorValid,
            multiSelectionOriginAnchorPosition: _multiSelectionOriginAnchorPosition.clone(),
            multiSelectionOriginAnchorInitialValid: _multiSelectionOriginAnchorInitialValid,
            multiSelectionOriginAnchorInitialPosition: _multiSelectionOriginAnchorInitialPosition.clone(),
            multiSelectionOriginAnchorInitialLocalValid: _multiSelectionOriginAnchorInitialLocalValid,
            multiSelectionOriginAnchorInitialLocal: _multiSelectionOriginAnchorInitialLocal.clone(),
            multiSelectionExplicitPivot: _multiSelectionExplicitPivot,
            multiSelectionAccumulatedRotation: _multiSelectionAccumulatedRotation.clone(),
            selectionAnchorMode: _selectionAnchorMode
        }),
        state => {
            isVertexMode = state.isVertexMode;
            pivotMode = state.pivotMode;
            vertexQueue.splice(0, vertexQueue.length, ...state.vertexQueue);
            selectedVertexKeys.clear();
            state.selectedVertexKeys.forEach(key => selectedVertexKeys.add(key));
            isCustomPivot = state.isCustomPivot;
            pivotOffset.copy(state.pivotOffset);
            _gizmoAnchorValid = state.gizmoAnchorValid;
            _gizmoAnchorPosition.copy(state.gizmoAnchorPosition);
            _multiSelectionOriginAnchorValid = state.multiSelectionOriginAnchorValid;
            _multiSelectionOriginAnchorPosition.copy(state.multiSelectionOriginAnchorPosition);
            _multiSelectionOriginAnchorInitialValid = state.multiSelectionOriginAnchorInitialValid;
            _multiSelectionOriginAnchorInitialPosition.copy(state.multiSelectionOriginAnchorInitialPosition);
            _multiSelectionOriginAnchorInitialLocalValid = state.multiSelectionOriginAnchorInitialLocalValid;
            _multiSelectionOriginAnchorInitialLocal.copy(state.multiSelectionOriginAnchorInitialLocal);
            _multiSelectionExplicitPivot = state.multiSelectionExplicitPivot;
            _multiSelectionAccumulatedRotation.copy(state.multiSelectionAccumulatedRotation);
            _selectionAnchorMode = state.selectionAnchorMode;
        }
    );

    if (!loadedObjectGroup.userData.groups) loadedObjectGroup.userData.groups = new Map();
    if (!loadedObjectGroup.userData.objectToGroup) loadedObjectGroup.userData.objectToGroup = new Map<string, string>();

    selectionHelper = new Mesh(
        new BoxGeometry(0.1, 0.1, 0.1),
        new MeshBasicMaterial({ visible: false })
    );
    scene.add(selectionHelper);
    // TransformControls needs its object in the scene graph.
    scene.add(faceHelper);

    const setupResult = setupGizmo(camera, renderer as Renderer, scene);
    transformControls = setupResult.transformControls;
    const gizmoContainer = transformControls.getHelper().children[0];
    const updateGizmoMatrixWorld = gizmoContainer.updateMatrixWorld.bind(gizmoContainer);
    gizmoContainer.updateMatrixWorld = (force?: boolean): void => {
        const tc = transformControls!;
        const camera = tc.camera as PerspectiveCamera;
        // TransformControls scales handles by camera distance; cancel that factor to keep a fixed world size.
        const factor = !gizmoDistanceScale && camera.isPerspectiveCamera
            ? tc.worldPosition.distanceTo(tc.cameraPosition) * Math.min(1.9 * Math.tan(Math.PI * camera.fov / 360) / camera.zoom, 7)
            : 0;
        (gizmoContainer as Object3D & { size: number }).size = factor > 0 ? 4 * fixedGizmoHandleScale / factor : tc.size;
        const dragStartPivot = transformControls!.worldPositionStart.clone();
        const smartScaleVisualPivot = getSmartScaleVisualPivot();
        if (smartScaleVisualPivot) transformControls!.worldPositionStart.copy(smartScaleVisualPivot);
        updateGizmoMatrixWorld(force);
        transformControls!.worldPositionStart.copy(dragStartPivot);
    };
    // TransformControls hardcodes its rotate speed, so scale the pointer's offset from the drag start instead.
    type GizmoPointer = { x: number; y: number; button: number } | null;
    const pointerDown = transformControls.pointerDown.bind(transformControls);
    const pointerMove = transformControls.pointerMove.bind(transformControls);
    transformControls.pointerDown = (pointer: GizmoPointer): void => {
        rotateStartPointer = pointer && { x: pointer.x, y: pointer.y };
        pointerDown(pointer);
    };
    transformControls.pointerMove = (pointer: GizmoPointer): void => {
        const tc = transformControls!;
        // The screen ring ('E') uses the true pointer angle, which is already 1:1.
        if (pointer && rotateStartPointer && tc.dragging && tc.mode === 'rotate' && tc.axis !== 'E') {
            pointer = {
                ...pointer,
                x: rotateStartPointer.x + (pointer.x - rotateStartPointer.x) * rotationSensitivity,
                y: rotateStartPointer.y + (pointer.y - rotateStartPointer.y) * rotationSensitivity
            };
        }
        pointerMove(pointer);
    };
    applyGizmoDragValues();
    gizmoLines = setupResult.gizmoLines;
    gizmoPlanes = setupResult.gizmoPlanes;

    transformControls.addEventListener('dragging-changed', (event: { value: boolean }) => {
        controls.enabled = !event.value;
        if (event.value) {
            window.dispatchEvent(new Event('pde:transform-start'));
            dragHistoryBefore = null;
            smartScaleCreationBefore = null;
            const items = getSelectedItems();
            const meshToInstanceIds = new Map<Object3D, number[]>();
            for (const { mesh, instanceId } of items) {
                if (!mesh) continue;
                let list = meshToInstanceIds.get(mesh);
                if (!list) {
                    list = [];
                    meshToInstanceIds.set(mesh, list);
                }
                list.push(instanceId);
            }
            _meshToInstanceRanges.clear();
            for (const [mesh, instanceIds] of meshToInstanceIds) {
                // Selected items are distinct live slots: as many as the batch holds is the whole batch, no sort needed.
                const count = getInstanceCount(mesh as ObjectBatch);
                _meshToInstanceRanges.set(mesh, instanceIds.length === count ? [{ start: 0, count }] : mergeInstanceIds(instanceIds));
            }
            Overlay.prepareMultiSelectionDrag(currentSelection);
            draggingMode = transformControls!.mode;
            isFaceDrag = transformControls!.object === faceHelper;
            selectionTransformDirty = false;
            _dragPreviewActive = false;
            _dragTotalDeltaMatrix.identity();
            dragDeltaMatrix.identity();

            if (transformControls!.axis === 'XYZ') isUniformScale = true;

            selectionHelper!.updateMatrixWorld();
            dragInitialMatrix.copy(selectionHelper!.matrixWorld);
            previousHelperMatrix.copy(dragInitialMatrix);
            _pendingHelperMatrix.copy(dragInitialMatrix);
            dragInitialQuaternion.copy(selectionHelper!.quaternion);
            dragInitialScale.copy(selectionHelper!.scale);
            scaleSnapBaseScale.copy(dragInitialScale);
            scaleSnapLastScale.copy(dragInitialScale);
            scaleSnapBaseRatio.set(1, 1, 1);
            scaleSnapLastRatio.set(1, 1, 1);
            scaleSnapFine = isShortcutPressed('fineAdjust');
            transformControls!.pointEnd.copy(transformControls!.pointStart);
            dragInitialPosition.copy(selectionHelper!.position);
            const primaryMatrix = _getPrimaryWorldMatrix(_TMP_MAT4_A);
            dragInitialSelectionMatrix.copy(primaryMatrix ?? dragInitialMatrix);
            if (!primaryMatrix && currentSpace === 'world') {
                dragInitialSelectionMatrix.makeRotationFromQuaternion(_multiSelectionAccumulatedRotation).setPosition(dragInitialPosition);
            }
            const scaleSourceMatrix = currentSpace === 'local' ? dragInitialSelectionMatrix : null;
            dragScaleFrame.copy(getScaleFrame(dragInitialMatrix, scaleSourceMatrix));
            if (isFaceDrag) {
                faceDragStart.copy(faceHelper.position);
                getFaceFrameBox(faceDragFrame, faceDragBox);
            }

            if (isPivotEditMode) {
                dragStartPivotBaseWorld.copy(SelectionCenter('origin', false, _ZERO_VEC3));
                CustomPivot.setPivotEditUndoCapture(null);
            }

            if ((blockbenchScaleMode || isSmartScaleEnabled()) && draggingMode === 'scale' && !isUniformScale) {
                dragAnchorDirections = detectBlockbenchScaleAxes(
                    transformControls!.pointStart,
                    transformControls!.worldQuaternionStart
                );
            }

            beginSmartScaleDrag(
                draggingMode,
                transformControls!.axis,
                dragAnchorDirections,
                items,
                dragInitialMatrix,
                dragInitialScale,
                dragInitialPosition,
                scaleSourceMatrix
            );

            if ((blockbenchScaleMode || isSmartScaleEnabled()) && draggingMode === 'scale' && !isUniformScale) {
                dragInitialBoundingBox.makeEmpty();

                selectionHelper!.updateMatrixWorld();
                computeBlockbenchPivotFrame(selectionHelper!, currentSpace, dragScaleFrame);

                const singleGroupId = _getSingleSelectedGroupId();
                if (singleGroupId) {
                    const groupLocalBox = Overlay.getGroupLocalBoundingBox(singleGroupId);
                    if (!groupLocalBox.isEmpty()) {
                        const groupWorldMat = Overlay.getGroupWorldMatrixWithFallback(singleGroupId, _TMP_MAT4_A);
                        const combinedMat = transformBoxToPivotFrame(groupWorldMat, _TMP_MAT4_B);
                        Overlay.unionTransformedBox3(dragInitialBoundingBox, groupLocalBox, combinedMat);
                    }
                } else {
                    if (items.length > 0) {
                        const tempMat = new Matrix4();
                        items.forEach(({ mesh, instanceId }) => {
                            const localBox = Overlay.getInstanceLocalBox(mesh, instanceId);
                            if (!localBox) return;
                            Overlay.getInstanceWorldMatrix(mesh, instanceId, tempMat);
                            const combinedMat = transformBoxToPivotFrame(tempMat, _TMP_MAT4_A);
                            Overlay.unionTransformedBox3(dragInitialBoundingBox, localBox, combinedMat);
                        });
                    }
                }
            }

        } else {
            selectionHelper!.updateMatrixWorld();
            const changed = !(isFaceDrag ? _pendingHelperMatrix : selectionHelper!.matrixWorld).equals(dragInitialMatrix);
            const smartScaleExtruded = endSmartScaleDrag();
            commitSelectionTransform();

            if ((draggingMode === 'rotate' || isFaceDrag) && _isMultiSelection() && !currentSelection.primary) {
                _multiSelectionAccumulatedRotation.copy(isFaceDrag ? getAffinePreviewRotation() : selectionHelper!.quaternion);
            }

            const faceDragged = isFaceDrag;
            draggingMode = null;
            isFaceDrag = false;
            isUniformScale = false;

            if (isPivotEditMode && !faceDragged) {
                const commitResult = CustomPivot.commitPivotEditFromDragEnd({
                    pivotWorldPos: selectionHelper!.position.clone(),
                    isMultiPivotEdit: _isMultiSelection(),
                    singleGroupId: _getSingleSelectedGroupId(),
                    currentSelection,
                    loadedObjectGroup
                });

                pivotOffset.copy(commitResult.newPivotOffset);
                isCustomPivot = commitResult.newIsCustomPivot;
                if (!isCustomPivot && currentSelection.objects && currentSelection.objects.size > 0) {
                    // Object pivot edits need a live offset, not just stored userData.
                    const originBase = SelectionCenter('origin', false, _ZERO_VEC3);
                    pivotOffset.copy(selectionHelper!.position).sub(originBase);
                    isCustomPivot = true;
                }
                if (commitResult.setMultiExplicitPivot) _multiSelectionExplicitPivot = true;

                if (_pivotEditPreviousPivotMode) {
                    pivotMode = _pivotEditPreviousPivotMode === 'center' ? 'origin' : _pivotEditPreviousPivotMode;
                }

                _gizmoAnchorPosition.copy(selectionHelper!.position);
                _gizmoAnchorValid = true;
                // _selectionAnchorMode 는 변경하지 않음:
                // drag 선택('center') → reset 시 bbox 중심으로 복귀 보장
                // 수동 선택('default') → reset 시 primary origin 유지

                if (_isMultiSelection()) {
                    _multiSelectionOriginAnchorPosition.copy(selectionHelper!.position);
                    _multiSelectionOriginAnchorValid = true;
                    // 커스텀 피벗이 새로 커밋되었으므로 로컬 초기값을 강제 갱신.
                    // _captureMultiAnchorInitialIfNeeded(already-valid 시 무시) 대신
                    // _setMultiAnchorInitial을 써서 항상 덮어씀.
                    _setMultiAnchorInitial(selectionHelper!.position);
                }
            } else {
                _recomputePivotStateForSelection();

                if (_isMultiSelection() && pivotMode === 'origin') {
                    _multiSelectionOriginAnchorPosition.copy(selectionHelper!.position);
                    _multiSelectionOriginAnchorValid = true;
                }
            }

            // A face drag reshapes the selection, so its pivot rotation and the face gizmo follow.
            if (smartScaleExtruded || faceDragged) updateHelperPosition();

            if (selectionHelper) {
                selectionHelper.scale.set(1, 1, 1);
                selectionHelper.updateMatrixWorld();
                previousHelperMatrix.copy(selectionHelper.matrixWorld);
                window.dispatchEvent(new CustomEvent('pde:object-transform-changed', {
                    detail: {
                        selection: currentSelection,
                        pivotWorld: selectionHelper.position.clone(),
                        pivotMode,
                        multiCustomPivotLocal: _getMultiSelectionPivotLocal()
                    }
                }));
            }
            const historyBefore = dragHistoryBefore;
            dragHistoryBefore = null;
            const smartScaleCreated = smartScaleExtruded ? getSmartScaleCreatedSelection() : null;
            smartScaleCreationBefore = null;
            if (changed && historyBefore) {
                if ('headValues' in historyBefore && smartScaleCreated && (smartScaleCreated.groups.size || smartScaleCreated.objects.size)) {
                    recordGeometryAndCreationChange(loadedObjectGroup, historyBefore, smartScaleCreated);
                } else if ('headValues' in historyBefore) recordGeometryChange(loadedObjectGroup, historyBefore);
                else recordTransformChange(loadedObjectGroup, historyBefore);
            }
        }
    });

    window.addEventListener('pde:finish-transform', () => {
        if (transformControls?.dragging) {
            transformControls.dragging = false;
        }
    });
    // A joint piece's gizmo comes and goes with the joint preview.
    for (const event of rigJointLockEvents) window.addEventListener(event, () => { if (!transformControls?.dragging) updateHelperPosition(); });
    let lastAnimationPreviewRevision: number | undefined;
    for (const event of ['pde:selection-changed', 'pde:scene-updated', 'pde:history-restored', 'pde:camera-changed']) {
        window.addEventListener(event, () => { lastAnimationPreviewRevision = undefined; });
    }
    window.addEventListener('pde:animation-preview', () => {
        const revision = loadedObjectGroup.userData.animationPreviewRevision;
        if (revision !== undefined && revision === lastAnimationPreviewRevision) return;
        lastAnimationPreviewRevision = revision;
        refreshAnimationPivotState();
        updateHelperPosition();
        updateSelectionOverlay(false);
    });

    const smartScaleCallbacks = {
        cancelPreview: () => {
            if (_dragPreviewActive) {
                applyLinkedMirrorDelta(
                    loadedObjectGroup,
                    _dragTotalDeltaMatrix.clone().invert(),
                    getDirectSelectedItems(),
                    currentSelection.groups
                );
            }
            dragDeltaMatrix.identity();
            _dragPreviewActive = false;
            selectionTransformDirty = false;
        },
        duplicateSelected: () => {
            const duplicateCallbacks = {
                ...getDuplicateCommandCallbacks(),
                updateHelperPosition: () => {}
            };
            duplicateSelectedCommand(loadedObjectGroup, currentSelection, _selectionAnchorMode, duplicateCallbacks);
            const sourceItems = getSelectedItems();
            if (!isMirrorModelingEnabled()) return sourceItems;

            const sourceUuids = sourceItems.map(getItemUuid);
            const sourceGroupIds = [...currentSelection.groups];
            const sourceObjects = new Set(currentSelection.objects);
            const sourcePrimary = currentSelection.primary;
            duplicateSelectedCommand(loadedObjectGroup, currentSelection, _selectionAnchorMode, duplicateCallbacks);
            const mirroredUuids = getSelectedItems().map(getItemUuid);
            const mirroredGroupIds = [...currentSelection.groups];
            Select.replaceSelectionWithGroupsAndObjects(
                new Set(sourceGroupIds),
                sourceObjects,
                { ...getSelectionCallbacks(), updateHelperPosition: undefined },
                { preserveAnchors: true, explicitPrimary: sourcePrimary, detachTransform: false }
            );
            reflectGroups(loadedObjectGroup, new Set(mirroredGroupIds), 'x', mirrorModelingPivot);
            sourceGroupIds.forEach((id, index) => linkMirrorGroupPair(loadedObjectGroup, id, mirroredGroupIds[index]));
            void flipObjectUuids(
                loadedObjectGroup,
                mirroredUuids,
                'x',
                mirrorModelingPivot,
                mirroredGroupIds.length > 0 ? 'center' : pivotMode,
                () => sourceUuids.forEach((uuid, index) => linkMirrorPair(
                    getMirrorPairs(loadedObjectGroup, 'objectMirrorPairs'), uuid, mirroredUuids[index]
                )),
                mirrorModelingPivot,
                true
            ).catch(error => console.error('스마트 스케일 미러링 복제에 실패했습니다.', error));
            return getSelectedItems();
        },
        deleteSelectedAndRestore: (selection: Select.SelectionState) => {
            const linked = getLinkedMirrorSelection(loadedObjectGroup, getDirectSelectedItems(), currentSelection.groups);
            linked.groups.forEach(groupId => currentSelection.groups.add(groupId));
            Select.toObjectUuids(linked.objects).forEach(uuid => currentSelection.objects.add(uuid));
            deleteSelectedItemsCommand(loadedObjectGroup, currentSelection, {
                ..._getGizmoCommandCallbacks(),
                resetSelectionAndDeselect: _clearSelectionState,
                emitSceneUpdated: () => {}
            });
            Object.assign(currentSelection, Select.cloneSelection(selection));
            invalidateSelectionCaches();
            _recomputePivotStateForSelection();
            updateSelectionOverlay();
            _emitSceneUpdated();
        },
        applyMirrorDelta: (deltaMatrix: Matrix4) => applyLinkedMirrorDelta(
            loadedObjectGroup,
            deltaMatrix,
            getDirectSelectedItems(),
            currentSelection.groups
        ),
        commitSelectionOverlay: (deltaMatrix: Matrix4) => {
            Overlay.syncSelectionOverlay(deltaMatrix);
            Overlay.commitSelectionOverlay(deltaMatrix, currentSelection);
            window.dispatchEvent(new CustomEvent('pde:object-transform-changed', {
                detail: {
                    selection: currentSelection,
                    pivotWorld: selectionHelper!.position.clone(),
                    pivotMode,
                    multiCustomPivotLocal: _getMultiSelectionPivotLocal(),
                    dragging: true
                }
            }));
        }
    };

    // General change events also fire when a click merely starts dragging.
    transformControls.addEventListener('objectChange', (_event: object) => {
        if (transformControls!.dragging && _hasAnySelection()) {
            if (isFaceDrag && selectedFace) {
                applyRelativeDragSnap(faceHelper, faceDragStart, faceHelper.quaternion);
                const displacement = _TMP_VEC3_A.subVectors(faceHelper.position, faceDragStart);
                getFaceDragDelta(selectedFace, faceDragBox, faceDragFrame, displacement, _pendingHelperMatrix);
                // The displacement comes back clamped, so the gizmo stays on the face.
                faceHelper.position.copy(faceDragStart).add(displacement);
                _pendingHelperMatrix.multiply(dragInitialMatrix);
                selectionHelper!.position.setFromMatrixPosition(_pendingHelperMatrix);
                selectionHelper!.updateMatrixWorld();
                selectionTransformDirty = true;
                return;
            }
            selectionHelper!.updateMatrixWorld();
            if (selectionHelper!.matrixWorld.equals(dragInitialMatrix)
                && _pendingHelperMatrix.equals(dragInitialMatrix)) return;
            applyRelativeDragSnap();

            if (isPivotEditMode && transformControls!.mode === 'translate') {
                const snapTarget = Overlay.findClosestVertexForSnapping(selectionHelper!.position, camera, renderer);
                if (snapTarget) {
                    selectionHelper!.position.copy(snapTarget);
                }

                selectionHelper!.updateMatrixWorld();
                if (!selectionHelper!.matrixWorld.equals(previousHelperMatrix)) captureDragHistoryBefore();
                pivotOffset.subVectors(selectionHelper!.position, dragStartPivotBaseWorld);
                isCustomPivot = true;

                if (_isMultiSelection()) {
                    _multiSelectionOriginAnchorPosition.copy(selectionHelper!.position);
                    _multiSelectionOriginAnchorValid = true;
                }
                previousHelperMatrix.copy(selectionHelper!.matrixWorld);
                window.dispatchEvent(new CustomEvent('pde:object-transform-changed', {
                    detail: {
                        selection: currentSelection,
                        pivot: pivotOffset.clone(),
                        pivotWorld: selectionHelper!.position.clone(),
                        pivotMode,
                        multiCustomPivotLocal: _getMultiSelectionPivotLocal(),
                        dragging: true
                    }
                }));
                return;
            }

            const scaleDirections = normalizeSmartScaleDrag(selectionHelper!, dragAnchorDirections);
            if ((blockbenchScaleMode || isSmartScaleEnabled()) && transformControls!.mode === 'scale' && !isUniformScale) {
                const shiftWorld = computeBlockbenchScaleShift(selectionHelper!, dragInitialScale, dragInitialPosition, dragInitialBoundingBox, scaleDirections, currentSpace);
                if (shiftWorld) {
                    selectionHelper!.position.copy(dragInitialPosition).add(shiftWorld);
                    selectionHelper!.updateMatrixWorld();
                }
            }

            selectionHelper!.updateMatrixWorld();
            if (isSmartScaleEnabled() && !selectionHelper!.matrixWorld.equals(previousHelperMatrix)) captureDragHistoryBefore();
            if (isSmartScaleEnabled() && updateSmartScaleDuringDrag(
                selectionHelper!, scaleDirections, currentSelection, loadedObjectGroup, smartScaleCallbacks
            )) {
                selectionTransformDirty = false;
                dragDeltaMatrix.identity();
                return;
            }
            _pendingHelperMatrix.copy(selectionHelper!.matrixWorld);
            if (transformControls!.mode === 'scale' && currentSpace === 'local') {
                // Scaling in the original basis preserves the other faces of a sheared object.
                _pendingHelperMatrix.copy(dragScaleFrame)
                    .scale(_TMP_VEC3_A.copy(selectionHelper!.scale).divide(dragInitialScale))
                    .multiply(_TMP_MAT4_A.copy(dragScaleFrame).invert())
                    .multiply(dragInitialMatrix)
                    .setPosition(selectionHelper!.position);
            }
            selectionTransformDirty = true;
        }
    });

    const handleKeyState: HandleKeyState = {
        get isFaceMode() { return isFaceMode; },
        set isFaceMode(v) { isFaceMode = v; selectedFace = null; },
        get isVertexMode() { return isVertexMode; },
        set isVertexMode(v) { isVertexMode = v; },
        get currentSpace() { return currentSpace; },
        set currentSpace(v) { currentSpace = v; },
        get pivotMode() { return pivotMode; },
        set pivotMode(v) { pivotMode = v; },
        get isCustomPivot() { return isCustomPivot; },
        set isCustomPivot(v) { isCustomPivot = v; },
        get isGizmoBusy() { return isGizmoBusy; },
        set isGizmoBusy(v) { isGizmoBusy = v; },
        get isPivotEditMode() { return isPivotEditMode; },
        set isPivotEditMode(v) { isPivotEditMode = v; },
        get previousGizmoMode() { return previousGizmoMode; },
        set previousGizmoMode(v) { previousGizmoMode = v; },
        get pivotEditPreviousPivotMode() { return _pivotEditPreviousPivotMode; },
        set pivotEditPreviousPivotMode(v) { _pivotEditPreviousPivotMode = v; },
        get multiSelectionExplicitPivot() { return _multiSelectionExplicitPivot; },
        set multiSelectionExplicitPivot(v) { _multiSelectionExplicitPivot = v; },
        get multiSelectionOriginAnchorValid() { return _multiSelectionOriginAnchorValid; },
        set multiSelectionOriginAnchorValid(v) { _multiSelectionOriginAnchorValid = v; },
        get multiSelectionOriginAnchorInitialValid() { return _multiSelectionOriginAnchorInitialValid; },
        set multiSelectionOriginAnchorInitialValid(v) { _multiSelectionOriginAnchorInitialValid = v; },
        get multiSelectionOriginAnchorInitialLocalValid() { return _multiSelectionOriginAnchorInitialLocalValid; },
        set multiSelectionOriginAnchorInitialLocalValid(v) { _multiSelectionOriginAnchorInitialLocalValid = v; },
        get gizmoAnchorValid() { return _gizmoAnchorValid; },
        set gizmoAnchorValid(v) { _gizmoAnchorValid = v; },
        get selectionAnchorMode() { return _selectionAnchorMode; },
        set selectionAnchorMode(v) { _selectionAnchorMode = v; },
        get controls() { return controls; },
        set controls(v) { controls = v; }
    };

    const transformToolbarControls = initHandleKey({
        state: handleKeyState,

        pivotOffset,
        multiSelectionOriginAnchorPosition:       _multiSelectionOriginAnchorPosition,
        gizmoAnchorPosition:                      _gizmoAnchorPosition,
        previousHelperMatrix,
        currentSelection,
        selectedVertexKeys,
        vertexQueue,
        dragInitialMatrix,
        dragInitialPosition,
        dragInitialQuaternion,
        dragInitialScale,
        loadedObjectGroup,

        get camera() { return camera; },
        renderer,
        getTransformControls:                     () => transformControls!,
        getSelectionHelper:                       () => selectionHelper!,
        setExternalControls:                      setControls,
        DEFAULT_GROUP_PIVOT:                      _DEFAULT_GROUP_PIVOT,

        updateHelperPosition,
        updateSelectionOverlay,
        hasAnySelection:                          _hasAnySelection,
        isMultiSelection:                         _isMultiSelection,
        getSingleSelectedGroupId:                 _getSingleSelectedGroupId,
        getSelectedItems,
        recomputePivotStateForSelection:          _recomputePivotStateForSelection,
        revertEphemeralPivotUndoIfAny:            _revertEphemeralPivotUndoIfAny,

        duplicateSelected,
        knifeSelected,
        toggleSmartScale,
        resetSelectionAndDeselect,
        deleteSelectedItems,
        createGroup,
        ungroupGroup,
        promoteVertexQueueBundleOnExit:           _promoteVertexQueueBundleOnExit,
        pushToVertexQueue:                        _pushToVertexQueue,
        replaceSelectionWithObjects:              _replaceSelectionWithObjects,
        replaceSelectionWithGroupsAndObjects:     _replaceSelectionWithGroupsAndObjects,
        selectAllObjectsVisibleInScene:           _selectAllObjectsVisibleInScene,

        SelectionCenter,
        getSelectionBoundingBox,
        getSelectionCenterWorld:                  _getSelectionCenterWorld,
        resolveMultiAnchorInitialWorld:           _resolveMultiAnchorInitialWorld,
        setMultiAnchorInitial:                    _setMultiAnchorInitial,

        getGroupChain,
        getObjectToGroup,
        getGroupKey,
        getGroups,
        getGroupOriginWorld:                      Overlay.getGroupOriginWorld,
        getGroupWorldMatrix,
        shouldUseGroupPivot,
        normalizePivotToVector3,

        getInstanceCount:                         Overlay.getInstanceCount,
        isInstanceValid:                          Overlay.isInstanceValid,
        getDisplayType:                           Overlay.getDisplayType,
        getInstanceLocalBoxMin:                   Overlay.getInstanceLocalBoxMin,
        getInstanceWorldMatrixForOrigin:          Overlay.getInstanceWorldMatrixForOrigin,
        isItemDisplayHatEnabled:                  Overlay.isItemDisplayHatEnabled,
        prepareMultiSelectionDrag:                Overlay.prepareMultiSelectionDrag,
    });

    const raycaster = new Raycaster();
    raycaster.layers.enable(2);
    const mouse = new Vector2();
    let mouseDownPos: { x: number; y: number } | null = null;
    const cameraMatrixOnPointerDown = new Matrix4();

    const dragControls: DragInterface = initDrag({
        renderer,
        getCamera: () => camera,
        getControls: () => controls,
        transformControls: transformControls!,
        loadedObjectGroup,
        getSelectionCallbacks: () => getSelectionCallbacks()
    });

    transformControls.addEventListener('mouseDown', () => {
        dragControls.abortMarquee();
    });

    transformControls.addEventListener('objectChange', () => {
        if (!(isFaceDrag ? _pendingHelperMatrix : selectionHelper!.matrixWorld).equals(dragInitialMatrix)) {
            mouseDownPos = null;
        }
    });

    renderer.domElement.addEventListener('pointermove', (event: PointerEvent) => {
        if (transformControls!.dragging || dragControls.isMarqueeActiveOrCandidate()) return;

        if (isVertexMode) {
            const rect = renderer.domElement.getBoundingClientRect();
            const m = new Vector2(
                ((event.clientX - rect.left) / rect.width) * 2 - 1,
                -((event.clientY - rect.top) / rect.height) * 2 + 1
            );

            const hovered = Overlay.getHoveredVertex(m, camera, renderer);
            Overlay.updateVertexHoverHighlight(hovered, selectedVertexKeys);

            if (hovered) {
                renderer.domElement.style.cursor = 'pointer';
            } else if (isVertexMode) {
                renderer.domElement.style.cursor = '';
            }
        }
    });

    loadedObjectGroup.userData.resetSelection = resetSelectionAndDeselect;
    loadedObjectGroup.userData.deleteSelected = deleteSelectedItems;
    loadedObjectGroup.userData.duplicateSelected = duplicateSelected;
    loadedObjectGroup.userData.groupSelected = () => { createGroup(); };
    loadedObjectGroup.userData.ungroupSelected = (groupId: string) => { ungroupGroup(groupId); };
    loadedObjectGroup.userData.getPivotMode = () => pivotMode;
    loadedObjectGroup.userData.replaceSelectionWithObjects = (objectUuids: Iterable<string>, options?: { anchorMode?: string }) => {
        _replaceSelectionWithObjects(objectUuids, options);
    };
    loadedObjectGroup.userData.replaceSelectionWithGroupsAndObjects = (
        groupIds: Iterable<string>,
        objectUuids: Iterable<string>,
        options?: {
            anchorMode?: string;
            preserveAnchors?: boolean;
            primaryIsRangeStart?: boolean;
            explicitPrimary?: Select.PrimarySelection | null;
        }
    ) => {
        _replaceSelectionWithGroupsAndObjects(groupIds, objectUuids, options);
    };
    loadedObjectGroup.userData.addOrToggleInSelection = (groupIds: Iterable<string> | null, objectUuids: Iterable<string> | null) => {
        _revertEphemeralPivotUndoIfAny();

        if (groupIds) {
            for (const gid of groupIds) {
                if (!gid) continue;
                if (currentSelection.groups.has(gid)) {
                    currentSelection.groups.delete(gid);
                    if (currentSelection.primary?.type === 'group' && currentSelection.primary.id === gid)
                        currentSelection.primary = null;
                } else {
                    currentSelection.groups.add(gid);
                    if (!currentSelection.primary) currentSelection.primary = { type: 'group', id: gid };
                }
            }
        }
        for (const uuid of objectUuids ?? []) {
            if (!uuid) continue;
            if (currentSelection.objects.delete(uuid)) {
                if (currentSelection.primary?.type === 'object' && currentSelection.primary.uuid === uuid)
                    currentSelection.primary = null;
            } else {
                currentSelection.objects.add(uuid);
                if (!currentSelection.primary) currentSelection.primary = { type: 'object', uuid };
            }
        }
        _commitSelectionChange();
    };

    renderer.domElement.addEventListener('pointerdown', (event: PointerEvent) => {
        if (isGizmoBusy) return;
        if (event.button !== 0) return;
        const headPainterTool = renderer.domElement.dataset.headPainterTool;
        if (headPainterTool && headPainterTool !== 'select') {
            mouseDownPos = null;
            return;
        }

        if (isVertexMode) {
            const rect = renderer.domElement.getBoundingClientRect();
            const m = new Vector2(
                ((event.clientX - rect.left) / rect.width) * 2 - 1,
                -((event.clientY - rect.top) / rect.height) * 2 + 1
            );

            const v = Overlay.getHoveredVertex(m, camera, renderer);
            if (v && v.userData && v.userData.key) {
                const key = v.userData.key as string;
                const firstVertexKey = selectedVertexKeys.values().next().value;
                const vertexHistoryBefore = !selectedVertexKeys.has(key) && selectedVertexKeys.size === 1
                    ? captureVertexHistoryState(
                        loadedObjectGroup,
                        currentSelection,
                        vertexQueue,
                        Overlay.findSpritesByKeys([firstVertexKey])[firstVertexKey]?.userData.source
                    )
                    : null;

                if (selectedVertexKeys.has(key)) {
                    selectedVertexKeys.delete(key);
                } else {
                    selectedVertexKeys.add(key);

                    if (selectedVertexKeys.size === 2) {
                        const getGizmoState = (): GizmoState => ({
                            pivotMode, isCustomPivot, pivotOffset,
                            _gizmoAnchorValid, _gizmoAnchorPosition,
                            _multiSelectionOriginAnchorValid, _multiSelectionOriginAnchorPosition,
                            _multiSelectionOriginAnchorInitialValid, _multiSelectionOriginAnchorInitialPosition,
                            selectionAnchorMode: _selectionAnchorMode,
                            _multiSelectionExplicitPivot
                        });
                        const setGizmoState = (updates: Partial<GizmoState>): void => {
                            if (updates.pivotMode !== undefined) pivotMode = updates.pivotMode;
                            if (updates.isCustomPivot !== undefined) isCustomPivot = updates.isCustomPivot;
                            if (updates.pivotOffset !== undefined) pivotOffset.copy(updates.pivotOffset);
                            if (updates._gizmoAnchorValid !== undefined) _gizmoAnchorValid = updates._gizmoAnchorValid;
                            if (updates._gizmoAnchorPosition !== undefined) _gizmoAnchorPosition.copy(updates._gizmoAnchorPosition);
                            if (updates._multiSelectionOriginAnchorValid !== undefined) _multiSelectionOriginAnchorValid = updates._multiSelectionOriginAnchorValid;
                            if (updates._multiSelectionOriginAnchorPosition !== undefined) _multiSelectionOriginAnchorPosition.copy(updates._multiSelectionOriginAnchorPosition);
                            if (updates._multiSelectionOriginAnchorInitialValid !== undefined) _multiSelectionOriginAnchorInitialValid = updates._multiSelectionOriginAnchorInitialValid;
                            if (updates._multiSelectionOriginAnchorInitialPosition !== undefined) _multiSelectionOriginAnchorInitialPosition.copy(updates._multiSelectionOriginAnchorInitialPosition);
                            if (updates.selectionAnchorMode !== undefined) _selectionAnchorMode = updates.selectionAnchorMode;
                            if (updates._multiSelectionExplicitPivot !== undefined) _multiSelectionExplicitPivot = updates._multiSelectionExplicitPivot;
                        };

                        let handled = processVertexSnap(selectedVertexKeys, {
                            isVertexMode,
                            gizmoMode: transformControls!.mode,
                            currentSelection, loadedObjectGroup, selectionHelper: selectionHelper!,
                            getGizmoState, setGizmoState, setMultiAnchorInitial: _setMultiAnchorInitial,
                            getGroups, getGroupWorldMatrixWithFallback: Overlay.getGroupWorldMatrixWithFallback, getGroupWorldMatrix,
                            updateHelperPosition, updateSelectionOverlay,
                            recomputePivotStateForSelection: _recomputePivotStateForSelection,
                            _isMultiSelection, _getSingleSelectedGroupId, SelectionCenter,
                            vertexQueue
                        });

                        if (!handled && transformControls!.mode === 'rotate') {
                            handled = processVertexRotate(selectedVertexKeys, {
                                isVertexMode,
                                gizmoMode: transformControls!.mode,
                                currentSelection, loadedObjectGroup, selectionHelper: selectionHelper!,
                                getGizmoState, setGizmoState, setMultiAnchorInitial: _setMultiAnchorInitial,
                                getGroups, getGroupWorldMatrixWithFallback: Overlay.getGroupWorldMatrixWithFallback,
                                updateHelperPosition, updateSelectionOverlay,
                                recomputePivotStateForSelection: _recomputePivotStateForSelection,
                                SelectionCenter,
                                vertexQueue
                            });
                        }

                        if (!handled && transformControls!.mode === 'scale') {
                            handled = processVertexScale(selectedVertexKeys, {
                                isVertexMode,
                                gizmoMode: transformControls!.mode,
                                isCtrlDown: event.ctrlKey || event.metaKey,
                                currentSelection, loadedObjectGroup, selectionHelper: selectionHelper!,
                                getGizmoState, setGizmoState, setMultiAnchorInitial: _setMultiAnchorInitial,
                                getGroups, getGroupWorldMatrixWithFallback: Overlay.getGroupWorldMatrixWithFallback,
                                updateHelperPosition, updateSelectionOverlay,
                                recomputePivotStateForSelection: _recomputePivotStateForSelection,
                                SelectionCenter,
                                vertexQueue,
                                getSelectedItems
                            });
                        }

                        if (handled && vertexHistoryBefore) recordTransformChange(loadedObjectGroup, vertexHistoryBefore);
                    }
                }

                Overlay.refreshSelectionPointColors(selectedVertexKeys);
                mouseDownPos = null;
                return;
            }
        }

        if (dragControls.onPointerDown(event)) {
            mouseDownPos = { x: event.clientX, y: event.clientY };
            cameraMatrixOnPointerDown.copy(camera.matrixWorld);
            return;
        }

        mouseDownPos = { x: event.clientX, y: event.clientY };
        cameraMatrixOnPointerDown.copy(camera.matrixWorld);
    }, true);

    renderer.domElement.addEventListener('pointermove', (event: PointerEvent) => {
        dragControls.onPointerMove(event);
    });

    renderer.domElement.addEventListener('pointerup', (event: PointerEvent) => {
        if (dragControls.onPointerUp(event)) {
            mouseDownPos = null;
            return;
        }

        const headPainterTool = renderer.domElement.dataset.headPainterTool;
        if (headPainterTool && headPainterTool !== 'select') {
            mouseDownPos = null;
            return;
        }

        // A press on a bone, or one that moved the bone gizmo (rig/rig-view.ts), is not a selection click.
        if (renderer.domElement.dataset.rigPointer) mouseDownPos = null;
        if (!mouseDownPos) return;

        if (!camera.matrixWorld.equals(cameraMatrixOnPointerDown)) {
            mouseDownPos = null;
            return;
        }

        const dist = Math.hypot(event.clientX - mouseDownPos.x, event.clientY - mouseDownPos.y);
        if (dist > 5) { mouseDownPos = null; return; }
        mouseDownPos = null;

        const rect = renderer.domElement.getBoundingClientRect();
        mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(mouse, camera);

        // In face mode a plain click picks a face of the selection, or selects an object and picks its face at once.
        const pickFace = (): boolean => {
            if (!isFaceMode || isVertexMode || event.shiftKey || event.ctrlKey || event.metaKey || !_hasAnySelection()) return false;
            const face = getFaceFrameBox(faceFrame, faceBox) ? pickBoxFace(raycaster.ray, faceBox, faceFrame) : null;
            if (!face) return false;
            selectedFace = face;
            selectedFaceKey = getFaceSelectionKey();
            updateHelperPosition();
            updateSelectionOverlay();
            return true;
        };
        if (pickFace()) return;

        Select.handleSelectionClick(raycaster, event, loadedObjectGroup, {
            onDeselect: resetSelectionAndDeselect,
            recomputePivotState: _recomputePivotStateForSelection,
            updateHelperPosition: updateHelperPosition,
            updateSelectionOverlay: updateSelectionOverlay,
            pushToVertexQueue: _pushToVertexQueue,
            hasVertexQueue: () => vertexQueue.length > 0,
            revertEphemeralPivotUndoIfAny: _revertEphemeralPivotUndoIfAny,
            detachTransformControls: () => { if (transformControls) transformControls.detach(); },
            clearGizmoAnchor: _clearGizmoAnchor,
            setSelectionAnchorMode: (mode: 'default' | 'center') => { _selectionAnchorMode = mode; },
            resetPivotState: () => {
                pivotOffset.set(0, 0, 0);
                isCustomPivot = false;
            },
            isVertexMode: isVertexMode
        });
        pickFace();
    });

    window.addEventListener('pde:scene-updated', _handleSceneUpdated);
    window.addEventListener('pde:multi-selection-pivot-change', event => {
        if (!_isMultiSelection() || !selectionHelper) return;
        const pivotWorld = (event as CustomEvent<Vector3>).detail;
        selectionHelper.position.copy(pivotWorld);
        selectionHelper.updateMatrixWorld();
        CustomPivot.commitPivotEditFromDragEnd({
            pivotWorldPos: pivotWorld,
            isMultiPivotEdit: true,
            singleGroupId: null,
            currentSelection,
            loadedObjectGroup
        });
        pivotMode = 'origin';
        isCustomPivot = true;
        _multiSelectionExplicitPivot = true;
        _multiSelectionOriginAnchorPosition.copy(pivotWorld);
        _multiSelectionOriginAnchorValid = true;
        _gizmoAnchorPosition.copy(pivotWorld);
        _gizmoAnchorValid = true;
        _setMultiAnchorInitial(pivotWorld);
        previousHelperMatrix.copy(selectionHelper.matrixWorld);
        updateSelectionOverlay();
    });
    window.addEventListener('pde:replace-object-selection', event => {
        // Each entry moves one object to another slot; the old mesh's last slot fills the hole (swap-remove).
        const replacements = (event as CustomEvent<Array<{
            oldMesh: ObjectBatch;
            oldInstanceId: number;
            oldLastInstanceId: number;
            mesh: ObjectBatch;
            instanceId: number;
        }> & { preview?: boolean }>).detail;
        if (replacements.preview) {
            // The drag mask is per slot, so it follows the moved rows.
            for (const { oldMesh, oldInstanceId, oldLastInstanceId, mesh, instanceId } of replacements) {
                const oldSelected = _dragSelectedIdsByMesh.get(oldMesh);
                const selected = oldSelected?.delete(oldInstanceId) ?? false;
                const movedSelected = oldInstanceId < oldLastInstanceId && (oldSelected?.delete(oldLastInstanceId) ?? false);
                if (movedSelected) oldSelected!.add(oldInstanceId);
                if (!oldSelected?.size) _dragSelectedIdsByMesh.delete(oldMesh);
                setInstanceValue(oldMesh, oldInstanceId, dragSelectedAttributeName, movedSelected ? 1 : 0);
                if (oldInstanceId < oldLastInstanceId) setInstanceValue(oldMesh, oldLastInstanceId, dragSelectedAttributeName, 0);
                if (selected) {
                    const ids = _dragSelectedIdsByMesh.get(mesh) ?? new Set<number>();
                    ids.add(instanceId); _dragSelectedIdsByMesh.set(mesh, ids);
                    setInstanceValue(mesh, instanceId, dragSelectedAttributeName, 1);
                }
            }
        }
        invalidateSelectionCaches();
        // Slot moves leave a uuid selection unchanged; only the overlay and anchors read slots.
        const changed = replacements.some(({ oldMesh, oldInstanceId, oldLastInstanceId, mesh, instanceId }) =>
            Select.isSlotSelected(mesh, instanceId)
            || (oldInstanceId < oldLastInstanceId && Select.isSlotSelected(oldMesh, oldInstanceId)));
        if (!changed) return;
        const preservedAnchor = _isMultiSelection() && _multiSelectionOriginAnchorValid
            ? _multiSelectionOriginAnchorPosition.clone()
            : null;
        if (preservedAnchor) _multiSelectionOriginAnchorInitialLocalValid = false;
        if (replacements.preview) return;
        const preservedPivotState = preservedAnchor ? {
            isCustomPivot,
            pivotOffset: pivotOffset.clone(),
            explicitPivot: _multiSelectionExplicitPivot,
            anchorMode: _selectionAnchorMode
        } : null;
        _replaceSelectionWithGroupsAndObjects(new Set(currentSelection.groups), [...currentSelection.objects], {
            preserveAnchors: true,
            explicitPrimary: currentSelection.primary
        });
        if (preservedAnchor && preservedPivotState) {
            isCustomPivot = preservedPivotState.isCustomPivot;
            pivotOffset.copy(preservedPivotState.pivotOffset);
            _multiSelectionExplicitPivot = preservedPivotState.explicitPivot;
            _selectionAnchorMode = preservedPivotState.anchorMode;
            _multiSelectionOriginAnchorPosition.copy(preservedAnchor);
            _multiSelectionOriginAnchorValid = true;
            const lockPreservedAnchor = pivotMode === 'origin'
                && (_selectionAnchorMode !== 'center' || _multiSelectionExplicitPivot || isCustomPivot);
            if (lockPreservedAnchor) _setMultiAnchorInitial(preservedAnchor);
            updateHelperPosition();
            if (!lockPreservedAnchor) _setMultiAnchorInitial(_multiSelectionOriginAnchorPosition);
            updateSelectionOverlay();
            if (import.meta.env.DEV) {
                const resolvedAnchor = _resolveMultiAnchorInitialWorld(new Vector3());
                console.assert(
                    !!resolvedAnchor && resolvedAnchor.distanceTo(_multiSelectionOriginAnchorPosition) < 1e-6,
                    'Display replacement changed the multi-selection anchor.'
                );
            }
        }
    });

    return {
        setCamera: (nextCamera: Camera) => {
            camera = nextCamera;
            transformControls!.camera = nextCamera;
        },
        getTransformControls: () => transformControls!,
        ...transformToolbarControls,
        updateGizmo: () => {
            flushSelectionTransform();

            if (_hasAnySelection() && transformControls!.object &&
                (transformControls!.mode === 'translate' || transformControls!.mode === 'scale')) {

                const gizmoPos = transformControls!.object.position;
                const camPos = camera.position;
                const direction = camPos.clone().sub(gizmoPos).normalize();
                if (currentSpace === 'local') direction.applyQuaternion(transformControls!.object.quaternion.clone().invert());

                for (const axis of ['X', 'Y', 'Z'] as const) {
                    const isPositive = direction[axis.toLowerCase() as 'x' | 'y' | 'z'] > 0;
                    const currentDirection = isPositive ? 'positive' : 'negative';
                    if (currentDirection !== lastDirections[axis]) {
                        lastDirections[axis] = currentDirection;
                        if (isPositive) {
                            setGizmoMaterialOpacity(gizmoLines[axis].original, 1);
                            setGizmoMaterialOpacity(gizmoLines[axis].negative, 0.001);
                        } else {
                            setGizmoMaterialOpacity(gizmoLines[axis].negative, 1);
                            setGizmoMaterialOpacity(gizmoLines[axis].original, 0.001);
                        }
                    }
                }

                (['XY', 'YZ', 'XZ'] as const).forEach(planeName => {
                    const visibleDirection = getPlaneDirection(planeName, direction);
                    if (visibleDirection === lastDirections[planeName]) return;

                    lastDirections[planeName] = visibleDirection;
                    Object.entries(gizmoPlanes[planeName].variants).forEach(([variantDirection, meshes]) => {
                        const opacity = variantDirection === visibleDirection
                            ? ((meshes[0]?.material as GizmoMaterial | undefined)?._pdeVisibleOpacity ?? 1)
                            : 0.001;
                        setGizmoMaterialOpacity(meshes, opacity);
                    });
                });
            }
        },
        resetSelection: resetSelectionAndDeselect,
        getSelectedObject: () => Select.getPrimaryObjectRef()?.mesh ?? null,
        createGroup: createGroup,
        getGroups: getGroups,
        hasSelection: _hasAnySelection,
        flipSelected,
        setMirrorModeling
    };
}
