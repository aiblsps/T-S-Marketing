const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [contenteditable="true"]';

/**
 * Enables click-and-drag horizontal scrolling from anywhere inside any
 * `.overflow-x-auto` container that wraps a `<table>` across the entire app.
 * Leaves normal clicks, sorting links, inputs, and mobile touch gestures untouched.
 */
export function enableTableDragScroll(): () => void {
  let activeContainer: HTMLElement | null = null;
  let startX = 0;
  let startScrollLeft = 0;
  let didDrag = false;
  let suppressNextClick = false;

  const findScrollableTableContainer = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    if (target.closest(INTERACTIVE_SELECTOR)) return null;

    const container = target.closest('.overflow-x-auto') as HTMLElement | null;
    if (!container) return null;
    if (!container.querySelector('table')) return null;
    if (container.scrollWidth <= container.clientWidth + 1) return null;
    return container;
  };

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    const container = findScrollableTableContainer(e.target);
    if (!container) return;

    activeContainer = container;
    startX = e.clientX;
    startScrollLeft = container.scrollLeft;
    didDrag = false;
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!activeContainer) return;
    const dx = e.clientX - startX;
    if (!didDrag && Math.abs(dx) < 6) return;

    if (!didDrag) {
      didDrag = true;
      activeContainer.classList.add('table-dragging');
      document.body.style.userSelect = 'none';
    }
    e.preventDefault();
    activeContainer.scrollLeft = startScrollLeft - dx;
  };

  const finishDrag = () => {
    if (!activeContainer) return;
    if (didDrag) {
      suppressNextClick = true;
      window.setTimeout(() => {
        suppressNextClick = false;
      }, 0);
    }
    activeContainer.classList.remove('table-dragging');
    document.body.style.userSelect = '';
    activeContainer = null;
    didDrag = false;
  };

  const onClickCapture = (e: MouseEvent) => {
    if (!suppressNextClick) return;
    e.preventDefault();
    e.stopPropagation();
    suppressNextClick = false;
  };

  document.addEventListener('mousedown', onMouseDown);
  document.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseup', finishDrag);
  window.addEventListener('blur', finishDrag);
  document.addEventListener('click', onClickCapture, true);

  return () => {
    finishDrag();
    document.removeEventListener('mousedown', onMouseDown);
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('mouseup', finishDrag);
    window.removeEventListener('blur', finishDrag);
    document.removeEventListener('click', onClickCapture, true);
  };
}
