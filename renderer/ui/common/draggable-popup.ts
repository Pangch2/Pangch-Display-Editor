// Lets a <details> popup be dragged by its handle and reopen where it was left (viewport position in localStorage).
export function initDraggablePopup(details: HTMLDetailsElement, popup: HTMLElement, handle: HTMLElement, storageKey: string): void {
    const moveTo = (x: number, y: number): void => {
        const rect = popup.getBoundingClientRect(), style = getComputedStyle(popup);
        const minTop = document.getElementById('menu-bar')?.getBoundingClientRect().bottom ?? 0;
        x = Math.min(Math.max(0, x), Math.max(0, innerWidth - rect.width));
        y = Math.min(Math.max(minTop, y), Math.max(minTop, innerHeight - rect.height));
        // Offset from the current box: a container-query panel, not the viewport, can be the fixed popup's containing block.
        popup.style.left = `${parseFloat(style.left) + x - rect.left}px`;
        popup.style.top = `${parseFloat(style.top) + y - rect.top}px`;
        popup.style.right = popup.style.bottom = 'auto';
    };
    // A mutation callback runs before the next paint, so the popup never flashes at its default spot.
    new MutationObserver(() => {
        if (!details.open) return;
        try {
            const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
            if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) moveTo(saved.x, saved.y);
        } catch { localStorage.removeItem(storageKey); }
    }).observe(details, { attributeFilter: ['open'] });
    handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        const rect = popup.getBoundingClientRect(), offsetX = event.clientX - rect.left, offsetY = event.clientY - rect.top;
        handle.setPointerCapture(event.pointerId);
        const move = (moveEvent: PointerEvent) => moveTo(moveEvent.clientX - offsetX, moveEvent.clientY - offsetY);
        const end = () => {
            handle.removeEventListener('pointermove', move);
            handle.removeEventListener('lostpointercapture', end);
            const { left, top } = popup.getBoundingClientRect();
            localStorage.setItem(storageKey, JSON.stringify({ x: left, y: top }));
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('lostpointercapture', end);
    });
}
