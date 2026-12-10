/**
 * Drag and drop of the recipe workshop, on Pointer Events: one code path for mouse, touch and pen,
 * in every browser. The HTML5 drag API it replaces cannot start a drag from a <button> in Firefox,
 * does nothing on most touch screens, and a draggable card stops the mouse from selecting text in
 * its own inputs.
 *
 * A drag starts from a handle after the pointer has moved a few pixels (so a click stays a click),
 * shows a label under the pointer and an insertion line in the recipe, scrolls the recipe when the
 * pointer nears its edge, and ends on release (drop), Escape or pointercancel (abandon).
 */
import { h } from './dom';

export type DragSource = { kind: 'op'; id: string } | { kind: 'step'; index: number };

export interface RecipeDnd {
  /** Call from a pointerdown on a drag handle. */
  begin(ev: PointerEvent, source: DragSource, label: string): void;
  /** A click that ends a drag must not also act as a click (adding the op again). */
  swallowClick(): boolean;
  dispose(): void;
}

/** Pixels the pointer must travel before a press becomes a drag. */
const THRESHOLD = 5;
/** Distance from the recipe's top or bottom edge that scrolls it. */
const EDGE = 40;

export function createRecipeDnd(opts: {
  /** The list of step cards (children are the cards, in order). */
  list: HTMLElement;
  /** Where a drop is accepted (the recipe column); it is also what scrolls. */
  zone: HTMLElement;
  onDrop: (source: DragSource, index: number) => void;
}): RecipeDnd {
  const { list, zone, onDrop } = opts;
  let swallow = false;
  let stop: (() => void) | null = null;

  const marker = h('li', { class: 'rw-drop-line', 'aria-hidden': 'true' });

  /** Insertion index for a pointer at y: before the first card whose middle is below it. */
  function indexAt(y: number, skip: Element | null): number {
    const cards = [...list.children].filter((c) => c !== marker);
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i]!;
      if (card === skip) continue;
      const r = card.getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return cards.length;
  }

  const inside = (x: number, y: number): boolean => {
    const r = zone.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };

  function begin(ev: PointerEvent, source: DragSource, label: string): void {
    if (ev.button !== 0 || stop) return;
    const handle = ev.currentTarget as HTMLElement;
    const x0 = ev.clientX;
    const y0 = ev.clientY;
    const id = ev.pointerId;
    let active = false;
    let index = -1;
    let ghost: HTMLElement | null = null;
    let scroll = 0;
    let lastY = y0;
    const card = source.kind === 'step' ? (list.children[source.index] ?? null) : null;

    const place = (x: number, y: number) => {
      lastY = y;
      if (ghost) ghost.style.transform = `translate(${x + 12}px, ${y + 8}px)`;
      if (!inside(x, y)) {
        index = -1;
        marker.remove();
        return;
      }
      index = indexAt(y, null);
      const cards = [...list.children].filter((c) => c !== marker);
      const before = cards[index] ?? null;
      if (marker.nextSibling !== before || marker.parentNode !== list)
        list.insertBefore(marker, before);
    };

    const autoScroll = () => {
      const r = zone.getBoundingClientRect();
      const dy = lastY < r.top + EDGE ? -12 : lastY > r.bottom - EDGE ? 12 : 0;
      if (dy && index >= 0) zone.scrollBy(0, dy);
      scroll = requestAnimationFrame(autoScroll);
    };

    const start = () => {
      active = true;
      swallow = true;
      try {
        handle.setPointerCapture(id);
      } catch {
        // The pointer is already gone: the next move or up ends the drag.
      }
      ghost = h('div', { class: 'rw-drag-ghost', 'aria-hidden': 'true' }, label);
      document.body.append(ghost);
      document.documentElement.classList.add('rw-dragging');
      card?.classList.add('is-dragging');
      scroll = requestAnimationFrame(autoScroll);
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      if (!active) {
        if (Math.hypot(e.clientX - x0, e.clientY - y0) < THRESHOLD) return;
        start();
      }
      e.preventDefault();
      place(e.clientX, e.clientY);
    };
    const finish = (drop: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      cancelAnimationFrame(scroll);
      ghost?.remove();
      marker.remove();
      card?.classList.remove('is-dragging');
      document.documentElement.classList.remove('rw-dragging');
      stop = null;
      if (drop && active && index >= 0) onDrop(source, index);
      // The click that follows this pointerup (same task) is swallowed; later clicks are not.
      setTimeout(() => (swallow = false), 0);
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId === id) finish(true);
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerId === id) finish(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !active) return;
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
    stop = () => finish(false);
  }

  return {
    begin,
    swallowClick: () => swallow,
    dispose: () => stop?.(),
  };
}
