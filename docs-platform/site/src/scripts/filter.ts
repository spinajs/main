export interface Filter {
  /** Empty for "All". */
  value: string;
  text: string;
}

const TEXT_PARAM = 'q';

export function readFilter(query: string, param: string, values: readonly string[]): Filter {
  const params = new URLSearchParams(query);
  const value = params.get(param) ?? '';
  return { value: values.includes(value) ? value : '', text: params.get(TEXT_PARAM) ?? '' };
}

/** Keeps the other parameters of the address. */
export function writeFilter(query: string, param: string, filter: Filter): string {
  const params = new URLSearchParams(query);
  for (const [name, value] of [[param, filter.value], [TEXT_PARAM, filter.text]] as const) {
    if (value === '') params.delete(name);
    else params.set(name, value);
  }
  return params.size === 0 ? '' : `?${params.toString()}`;
}

/** An item can have several values, with commas between them. Every word of the filter has to be in the text, in any order. */
export function matchesFilter(filter: Filter, item: Filter): boolean {
  if (filter.value !== '' && !item.value.split(',').includes(filter.value)) return false;
  const text = item.text.toLowerCase();
  return filter.text.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export function resultText(shown: number, total: number, unit: string, filter: Filter): string {
  if (shown > 0) return shown === total ? `${total} ${unit}` : `${shown} of ${total} ${unit}`;
  const text = filter.text.trim();
  return `No ${unit}${filter.value === '' ? '' : ` in ${filter.value}`}${text === '' ? '' : ` match “${text}”`}.`;
}

/** Without words that only decorate, such as "Open example" on every card. */
function searchText(element: HTMLElement): string {
  const content = new Range();
  content.selectNodeContents(element);
  const copy = content.cloneContents();
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
  return copy.textContent;
}

export function initFilter(row: HTMLElement): void {
  const { param = '', unit = '' } = row.dataset;
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('button[data-value]')];
  const input = row.querySelector('input');
  const status = row.querySelector('[role="status"]');
  const clear = row.querySelector<HTMLElement>('.clear');
  const result = row.querySelector('.result');
  const items = [...document.querySelectorAll<HTMLElement>('[data-filter]')].map((element) => ({
    element,
    value: element.dataset.filter ?? '',
    text: searchText(element),
  }));

  const counts = [...document.querySelectorAll<HTMLElement>('[data-filter-count]')].map((element) => ({
    element,
    link: element.closest('li'),
    members: items.filter((item) => item.element.closest('[data-filter-group]')?.id === element.dataset.filterCount),
  }));

  const folds = new Set(items.flatMap(({ element }) => element.closest('details') ?? []));
  const show = (filter: Filter): void => {
    const active = filter.value !== '' || filter.text.trim() !== '';
    if (active !== row.hasAttribute('data-active')) {
      row.toggleAttribute('data-active', active);
      for (const fold of folds) fold.open = active;
    }
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.value === filter.value));
    let shown = 0;
    for (const item of items) {
      item.element.hidden = !matchesFilter(filter, item);
      if (!item.element.hidden) shown += 1;
    }
    for (const { element, link, members } of counts) {
      const left = members.filter((item) => !item.element.hidden).length;
      element.textContent = String(left);
      // A link to a hidden group goes nowhere.
      if (link !== null) link.hidden = left === 0;
    }
    if (status !== null) status.textContent = resultText(shown, items.length, unit, filter);
    if (clear !== null) clear.hidden = shown > 0;
    result?.classList.toggle('sr-only', shown > 0);
  };
  let current: Filter = { value: '', text: '' };
  const change = (part: Partial<Filter>): void => {
    current = { ...current, ...part };
    show(current);
    history.replaceState(history.state, '', `${location.pathname}${writeFilter(location.search, param, current)}${location.hash}`);
  };

  const showAddress = (): void => {
    const fromAddress = readFilter(location.search, param, buttons.map((button) => button.dataset.value ?? ''));
    current = input === null ? { ...fromAddress, text: '' } : fromAddress;
    if (input !== null) input.value = current.text;
    show(current);
  };
  showAddress();
  // Links to a heading of the page add history entries, each with the filter of its time.
  window.addEventListener('popstate', showAddress);

  for (const button of buttons) {
    button.addEventListener('click', () => {
      change({ value: button.dataset.value ?? '' });
    });
  }
  input?.addEventListener('input', () => {
    change({ text: input.value });
  });
  const reset = (): void => {
    if (input !== null) input.value = '';
    change({ value: '', text: '' });
  };
  clear?.addEventListener('click', () => {
    reset();
    // The button that had the focus is hidden now.
    (input ?? buttons[0])?.focus();
  });
  // A link to a heading that the filter hides would go nowhere.
  document.addEventListener('click', ({ target }) => {
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
    const group = link && document.getElementById(link.hash.slice(1))?.closest('[data-filter-group]');
    if (group?.querySelector('[data-filter]:not([hidden])') === null) reset();
  });
}
