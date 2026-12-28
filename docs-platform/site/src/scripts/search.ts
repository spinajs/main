/** Pagefind writes it into each build. `astro dev` has no such file. */
const COMPONENT_UI = '/pagefind/pagefind-component-ui.js';

/**
 * An excerpt fits in one line of the window. The first four weights are what Starlight sets for its own search window. A package name
 * puts the page of that package first. Pagefind also searches the label and the place of a page; a page found only there comes last.
 */
export const OPTIONS = {
  excerptLength: 16,
  ranking: { pageLength: 0.1, termFrequency: 0.1, termSaturation: 2, termSimilarity: 9, metaWeights: { package: 10, type: 0, place: 0 } },
};

/** What the elements of the component UI share; only the members that are used here. */
interface PagefindInstance {
  readonly searchTerm: string;
  applyOptions(options: Readonly<Record<string, unknown>>): void;
  triggerFilters(filters: Readonly<Record<string, readonly string[]>>): void;
  on(event: 'results', callback: (found: { readonly results: readonly unknown[] }) => void): void;
  on(event: 'error', callback: () => void): void;
}

type State = 'empty' | 'found' | 'none' | 'failed';

function stateOf(term: string, hits: number): State {
  if (term === '') return 'empty';
  return hits === 0 ? 'none' : 'found';
}

/** `value` of the header button is the query to open with; `SearchButton.astro` sets it. */
export function initSearch(): void {
  const opener = document.querySelector<HTMLButtonElement>('site-search button[data-open-modal]');
  const dialog = document.querySelector<HTMLDialogElement>('site-search dialog');
  if (opener === null || dialog === null) return;

  const show = (state: State): void => {
    dialog.dataset.state = state;
  };

  const connect = async (): Promise<void> => {
    await import(/* @vite-ignore */ COMPONENT_UI);
    const instance = dialog.querySelector<HTMLElement & { instance: PagefindInstance }>('pagefind-results')?.instance;
    instance?.applyOptions(OPTIONS);
    instance?.on('results', ({ results }) => {
      show(stateOf(instance.searchTerm.trim(), results.length));
    });
    instance?.on('error', () => {
      show('failed');
    });
    dialog.addEventListener('keydown', ({ key, isComposing, target }) => {
      if (key !== 'Enter' || isComposing || !(target instanceof HTMLInputElement)) return;
      // A search starts a moment after the last letter. Until then the list has the hits of the old text.
      if (instance?.searchTerm === target.value) dialog.querySelector<HTMLAnchorElement>('pagefind-results li:first-child a')?.click();
    });
    const scopes = [...dialog.querySelectorAll<HTMLButtonElement>('button[data-value]')];
    for (const button of scopes) {
      button.addEventListener('click', () => {
        for (const scope of scopes) scope.setAttribute('aria-pressed', String(scope === button));
        instance?.triggerFilters(button.dataset.value ? { scope: [button.dataset.value] } : {});
      });
    }
  };
  const ready = connect().catch(() => {
    show('failed');
  });

  const open = async (): Promise<void> => {
    const query = opener.value;
    dialog.showModal();
    await ready;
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
  // The dialog has no padding, so only a click on the backdrop has it as the target.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'k' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (dialog.open) dialog.close();
    else void open();
  });
}
