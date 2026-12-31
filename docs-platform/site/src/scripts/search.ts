/** Pagefind writes both into each build. `astro dev` has no such files. */
const COMPONENT_UI = '/pagefind/pagefind-component-ui.js';
const PAGEFIND = '/pagefind/pagefind.js';

/**
 * An excerpt fits in one line of the window. The first four weights are what Starlight sets for its own search window. A package name
 * puts the page of that package first. Pagefind also searches the label and the place of a page; a page found only there comes last.
 */
export const OPTIONS = {
  excerptLength: 16,
  ranking: { pageLength: 0.1, termFrequency: 0.1, termSaturation: 2, termSimilarity: 9, metaWeights: { package: 10, type: 0, place: 0 } },
};

const HITS_PER_GROUP = 4;
const RECENT_KEY = 'search:recent';
const MAX_RECENT = 3;

interface Result {
  readonly id: string;
}

interface Hit {
  readonly type: string;
  readonly title: string;
  readonly place: string;
  readonly url: string;
  /** HTML in which Pagefind has escaped the text of the page and added only <mark>. */
  readonly excerpt?: string;
}

interface Group {
  readonly scope: string;
  readonly total: number;
  readonly results: readonly Result[];
}

/** What the elements of the component UI share; only the members that are used here. */
interface PagefindInstance {
  readonly searchTerm: string;
  applyOptions(options: Readonly<Record<string, unknown>>): void;
  triggerSearch(term: string): void;
  triggerFilters(filters: Readonly<Record<string, readonly string[]>>): void;
  on(event: 'results', callback: (found: { results: readonly Result[] }) => void): void;
  on(event: 'error', callback: () => void): void;
}

interface Pagefind {
  readonly search: (query: null, options: { filters: { scope: string } }) => Promise<{ readonly results: readonly Result[] }>;
}

type ResultsElement = HTMLElement & { resultTemplate: (result: { url: string; excerpt: string; meta: Readonly<Record<string, string>> }) => Element };

type State = 'empty' | 'found' | 'none' | 'failed';

function stateOf(term: string, hits: number): State {
  if (term === '') return 'empty';
  return hits === 0 ? 'none' : 'found';
}

/** The group with the best hit comes first. */
export function groupResults(results: readonly Result[], scopes: ReadonlyMap<string, string>, limit: number): Group[] {
  const groups = new Map<string, Result[]>();
  for (const result of results) {
    const scope = scopes.get(result.id) ?? '';
    groups.set(scope, [...(groups.get(scope) ?? []), result]);
  }
  return [...groups].map(([scope, all]) => ({ scope, total: all.length, results: all.slice(0, limit) }));
}

/** One line per page, the last one first. */
export function addRecent(stored: string, { type, title, place, url }: Hit): string {
  const line = [type, title, place, url].join('\t');
  return [line, ...stored.split('\n').filter((other) => other !== '' && !other.endsWith(`\t${url}`))].slice(0, MAX_RECENT).join('\n');
}

export function readRecent(stored: string): Hit[] {
  return stored.split('\n').flatMap((line) => {
    const [type = '', title = '', place = '', url = ''] = line.split('\t');
    return /^\/(?!\/)/.test(url) ? [{ type, title, place, url }] : [];
  });
}

/** A result has no scope before its page is loaded, so this asks for all pages of each scope. */
async function loadScopes(names: readonly string[]): Promise<Map<string, string>> {
  const { search } = await import(/* @vite-ignore */ PAGEFIND).then((pagefind: Pagefind) => pagefind);
  const scopes = await Promise.all(names.map(async (scope) => (await search(null, { filters: { scope } })).results.map(({ id }) => [id, scope] as const)));
  return new Map(scopes.flat());
}

function headingOf(text: string): HTMLLIElement {
  const heading = document.createElement('li');
  heading.className = 'group';
  heading.textContent = text;
  return heading;
}

/** `value` of the header button is the query to open with; `SearchButton.astro` sets it. */
export function initSearch(): void {
  const opener = document.querySelector<HTMLButtonElement>('site-search button[data-open-modal]');
  const dialog = document.querySelector<HTMLDialogElement>('site-search dialog');
  const row = dialog?.querySelector<HTMLTemplateElement>('template[data-hit]')?.content.firstElementChild;
  const lists = dialog?.querySelector<HTMLTemplateElement>('template[data-results]');
  if (!opener || !dialog || !row || !lists) return;
  const scopeButtons = [...dialog.querySelectorAll<HTMLButtonElement>('button[data-value]')];

  const show = (state: State): void => {
    dialog.dataset.state = state;
  };

  const rowOf = ({ type, title, place, url, excerpt = '' }: Hit): Element => {
    const copy = document.importNode(row, true);
    for (const [selector, text] of Object.entries({ '.type': type, '.title': title, '.place': place })) copy.querySelector(selector)?.replaceChildren(text);
    copy.querySelector('a')?.setAttribute('href', url);
    const text = copy.querySelector('p');
    if (text !== null) text.innerHTML = excerpt;
    text?.toggleAttribute('hidden', excerpt === '');
    return copy;
  };

  const showRecent = (): void => {
    const list = dialog.querySelector('ul[data-for="empty"]');
    for (const old of list?.querySelectorAll('[data-recent]') ?? []) old.remove();
    const hits = readRecent(localStorage.getItem(RECENT_KEY) ?? '').map(rowOf);
    const rows = hits.length === 0 ? [] : [headingOf('Recent'), ...hits];
    for (const element of rows) element.toggleAttribute('data-recent', true);
    list?.prepend(...rows);
  };

  const connect = async (): Promise<PagefindInstance | undefined> => {
    await import(/* @vite-ignore */ COMPONENT_UI);
    const instance = dialog.querySelector<HTMLElement & { instance: PagefindInstance }>('pagefind-input')?.instance;
    instance?.applyOptions(OPTIONS);
    instance?.on('error', () => {
      show('failed');
    });
    dialog.addEventListener('keydown', (event) => {
      const { key, isComposing, target } = event;
      const shown = `[data-for="${dialog.dataset.state ?? ''}"]`;
      if (key === 'Enter' && !isComposing && target instanceof HTMLInputElement) {
        // A search starts a moment after the last letter. Until then the list has the hits of the old text.
        if (instance?.searchTerm === target.value) dialog.querySelector<HTMLAnchorElement>(`${shown} .group:first-child + li > a`)?.click();
      } else if ((key === 'ArrowDown' || key === 'ArrowUp') && dialog.dataset.state !== 'found') {
        // Pagefind moves through the results only.
        const stops = [dialog.querySelector('input'), ...dialog.querySelectorAll<HTMLAnchorElement>(`${shown} li > a`)];
        const from = stops.findIndex((stop) => stop === target);
        if (from !== -1) stops[from + (key === 'ArrowDown' ? 1 : -1)]?.focus();
        event.preventDefault();
      }
    });
    for (const button of scopeButtons) {
      button.addEventListener('click', () => {
        for (const scope of scopeButtons) scope.setAttribute('aria-pressed', String(scope === button));
        instance?.triggerFilters(button.dataset.value ? { scope: [button.dataset.value] } : {});
      });
    }
    return instance;
  };

  const connectResults = async (instance: PagefindInstance): Promise<void> => {
    const scopes = await loadScopes(scopeButtons.flatMap(({ dataset }) => dataset.value || []));
    let groups: Group[] = [];
    // The list takes the results from the same object right after this, because it comes into the page later.
    instance.on('results', (found) => {
      const isAll = scopeButtons[0]?.getAttribute('aria-pressed') === 'true';
      const total = found.results.length;
      const term = instance.searchTerm.trim();
      groups = groupResults(found.results, scopes, isAll ? HITS_PER_GROUP : total);
      found.results = groups.flatMap(({ results }) => results);
      show(stateOf(term, total));
      dialog.querySelector('[data-query]')?.replaceChildren(term);
      const words = document.createElement('span');
      words.className = 'sr-only';
      words.textContent = ` for ${term}`;
      dialog.querySelector('[role="status"]')?.replaceChildren(...(term === '' ? [] : [`${total} ${total === 1 ? 'result' : 'results'}`, words]));
    });
    lists.replaceWith(document.importNode(lists.content, true));
    const list = dialog.querySelector<ResultsElement>('pagefind-results');
    if (list === null) return;
    list.resultTemplate = ({ url, excerpt, meta: { type = '', title = '', place = '' } }) => rowOf({ type, title, place, url, excerpt });
    instance.on('results', () => {
      const rows = [...(list.querySelector('ul')?.children ?? [])];
      let first = 0;
      for (const { scope, total, results } of groups) {
        const button = scopeButtons.find(({ dataset }) => dataset.value === scope);
        const heading = headingOf(button?.textContent.trim() ?? '');
        if (results.length < total) {
          const more = document.createElement('button');
          more.type = 'button';
          more.textContent = `Show all ${total}`;
          more.addEventListener('click', () => {
            button?.click();
            // It goes away with the list.
            button?.focus();
          });
          heading.append(more);
        }
        rows[first]?.before(heading);
        first += results.length;
      }
    });
    if (instance.searchTerm !== '') instance.triggerSearch(instance.searchTerm);
  };

  const failed = (): undefined => {
    show('failed');
  };
  const ready = connect().catch(failed);
  let results: Promise<void> | undefined;

  const open = async (): Promise<void> => {
    const query = opener.value;
    showRecent();
    dialog.showModal();
    const instance = await ready;
    if (instance === undefined) return;
    // Not before: a reader who does not search does not load the index.
    results ??= connectResults(instance).catch(failed);
    const input = dialog.querySelector('input');
    if (input === null) return;
    input.focus();
    input.select();
    if (query === '') return;
    input.value = query;
    input.dispatchEvent(new Event('input'));
  };

  opener.disabled = false;
  opener.addEventListener('click', () => void open());
  dialog.querySelector('button[data-close-modal]')?.addEventListener('click', () => {
    dialog.close();
  });
  dialog.addEventListener('click', (event) => {
    // The dialog has no padding, so only a click on the backdrop has it as the target.
    if (event.target === dialog) dialog.close();
    const link = event.target instanceof Element ? event.target.closest('li > a') : null;
    const url = link?.getAttribute('href') ?? '';
    if (link === null || !url.startsWith('/')) return;
    const [type = '', title = '', place = ''] = ['.type', '.title', '.place'].map((part) => link.querySelector(part)?.textContent ?? '');
    localStorage.setItem(RECENT_KEY, addRecent(localStorage.getItem(RECENT_KEY) ?? '', { type, title, place, url }));
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'k' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (dialog.open) dialog.close();
    else void open();
  });
}
