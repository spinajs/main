const BOXES = '.dp-table-scroll, .dp-file-tree, .mermaid-diagram > div, .expressive-code pre, .dp-sample';

export interface ScrollBox {
  readonly scrollLeft: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
  toggleAttribute(name: string, force: boolean): unknown;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Only a box that really scrolls is a tab stop. `data-more` is on while content is hidden at the end. */
export function markScrollBox(box: ScrollBox): void {
  // A zoomed page gives fractions, so one pixel does not count.
  const hidden = box.scrollWidth - box.clientWidth;
  const scrolls = hidden > 1;
  box.toggleAttribute('data-scrolls', scrolls);
  box.toggleAttribute('data-more', scrolls && box.scrollLeft < hidden - 1);
  if (scrolls) {
    box.setAttribute('tabindex', '0');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Scrolls sideways');
  } else {
    for (const name of ['tabindex', 'role', 'aria-label']) box.removeAttribute(name);
  }
}

/**
 * A clearly too wide table gets readable columns. One that nearly fits would only grow to twice its width.
 * The narrow width decides, else a wide table would stay wide in a window that has room for it.
 */
export function widenScrollBox(box: ScrollBox): void {
  box.removeAttribute('data-wide');
  box.toggleAttribute('data-wide', box.scrollWidth > box.clientWidth * 1.1);
}

export function initScrollBoxes(root: ParentNode): void {
  for (const box of root.querySelectorAll<HTMLElement>(BOXES)) {
    const mark = (): void => {
      markScrollBox(box);
    };
    box.addEventListener('scroll', mark, { passive: true });
    // The content changes its width without the box when the web font arrives.
    const measure = (): void => {
      widenScrollBox(box);
      mark();
    };
    // In the next frame: a new size set inside the observer is reported as a loop.
    const observer = new ResizeObserver(() => requestAnimationFrame(measure));
    for (const element of [box, ...box.children]) observer.observe(element);
  }
}
