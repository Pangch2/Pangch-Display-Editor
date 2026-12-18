// Chromium on Windows delivers no wheel events during a native drag (OLE drag loop), so no panel could scroll mid-drag.
// Native drags of draggable="true" elements are replayed from pointer events as synthetic DragEvents; the drag handlers stay as written.
window.addEventListener('dragstart', event => {
    const source = event.target;
    if (!event.isTrusted || !(source instanceof HTMLElement) || source.getAttribute('draggable') !== 'true') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const dataTransfer = new DataTransfer();
    let x = event.clientX, y = event.clientY, over: Element | null = null, accepted = false;
    const fire = (type: string, target: Element, relatedTarget: Element | null = null) => !target.dispatchEvent(new DragEvent(type, {
        bubbles: true, cancelable: type !== 'dragleave' && type !== 'dragend', composed: true, clientX: x, clientY: y, relatedTarget, dataTransfer
    }));
    if (fire('dragstart', source)) return;
    const rect = source.getBoundingClientRect(), offsetX = x - rect.left, offsetY = y - rect.top;
    const ghost = source.cloneNode(true) as HTMLElement;
    for (const element of [ghost, ...ghost.querySelectorAll('[id]')]) element.removeAttribute('id');
    Object.assign(ghost.style, { position: 'fixed', margin: '0', width: `${rect.width}px`, height: `${rect.height}px`, opacity: '0.6', pointerEvents: 'none', zIndex: '2147483647' });
    document.body.append(ghost);
    const update = () => {
        ghost.style.left = `${x - offsetX}px`;
        ghost.style.top = `${y - offsetY}px`;
        const target = document.elementFromPoint(x, y);
        if (target !== over) {
            if (target) fire('dragenter', target, over);
            if (over) fire('dragleave', over, target);
            over = target;
        }
        accepted = !!over && fire('dragover', over);
    };
    const finish = (drop: boolean) => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', cancel, true);
        window.removeEventListener('keydown', escape, true);
        window.removeEventListener('scroll', update, true);
        ghost.remove();
        if (over) fire(drop && accepted ? 'drop' : 'dragleave', over);
        fire('dragend', source);
    };
    const up = (next: PointerEvent) => {
        if (!next.isPrimary) return;
        x = next.clientX; y = next.clientY;
        update();
        finish(true);
    };
    // A release outside the window can go unseen; the next move without buttons ends the drag there.
    const move = (next: PointerEvent) => {
        if (!next.isPrimary) return;
        if (!next.buttons) return up(next);
        x = next.clientX; y = next.clientY;
        update();
    };
    const cancel = (next: PointerEvent) => { if (next.isPrimary) finish(false); };
    const escape = (next: KeyboardEvent) => {
        if (next.key !== 'Escape') return;
        next.preventDefault();
        next.stopImmediatePropagation();
        finish(false);
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', escape, true);
    // Wheel scrolling moves rows under a still pointer, so the drop target is read again on every scroll.
    window.addEventListener('scroll', update, true);
    update();
}, true);
