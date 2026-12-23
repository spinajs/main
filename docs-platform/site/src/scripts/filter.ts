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

/** Every word of the filter has to be in the text, in any order. */
export function matchesFilter(filter: Filter, item: Filter): boolean {
  if (filter.value !== '' && filter.value !== item.value) return false;
  const text = item.text.toLowerCase();
  return filter.text.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export function resultText(shown: number, total: number, unit: string, text: string): string {
  if (shown === 0) return text.trim() === '' ? `No ${unit} match.` : `No ${unit} match “${text.trim()}”.`;
  return shown === total ? `${total} ${unit}` : `${shown} of ${total} ${unit}`;
}

export function initFilter(row: HTMLElement): void {
  const { param = '', unit = '' } = row.dataset;
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('button[data-value]')];
  const input = row.querySelector('input');
  const status = row.querySelector('[role="status"]');
  const clear = row.querySelector<HTMLElement>('.clear');
  const items = [...document.querySelectorAll<HTMLElement>('[data-filter]')].map((element) => ({
    element,
    value: element.dataset.filter ?? '',
    text: element.textContent,
  }));

  const show = (filter: Filter): void => {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.value === filter.value));
    let shown = 0;
    for (const item of items) {
      item.element.hidden = !matchesFilter(filter, item);
      if (!item.element.hidden) shown += 1;
    }
    if (status !== null) status.textContent = resultText(shown, items.length, unit, filter.text);
    if (clear !== null) clear.hidden = shown > 0;
  };
  let current: Filter = { value: '', text: '' };
  const change = (part: Partial<Filter>): void => {
    current = { ...current, ...part };
    show(current);
    history.replaceState(history.state, '', `${location.pathname}${writeFilter(location.search, param, current)}${location.hash}`);
  };

  const fromAddress = readFilter(location.search, param, buttons.map((button) => button.dataset.value ?? ''));
  current = input === null ? { ...fromAddress, text: '' } : fromAddress;
  if (input !== null) input.value = current.text;
  show(current);

  for (const button of buttons) {
    button.addEventListener('click', () => {
      change({ value: button.dataset.value ?? '' });
    });
  }
  input?.addEventListener('input', () => {
    change({ text: input.value });
  });
  clear?.addEventListener('click', () => {
    if (input !== null) input.value = '';
    change({ value: '', text: '' });
    // The button that had the focus is hidden now.
    (input ?? buttons[0])?.focus();
  });
}
