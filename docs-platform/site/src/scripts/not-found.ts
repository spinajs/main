import { OPTIONS } from './search.ts';

const PAGEFIND = '/pagefind/pagefind.js';
const MATCHES = 3;

interface Hit {
  readonly url: string;
  readonly excerpt: string;
  readonly meta: Readonly<Record<string, string>>;
}

interface Pagefind {
  options(options: typeof OPTIONS): Promise<void>;
  search(query: string, options?: { filters: { package: string } }): Promise<{ readonly results: readonly { readonly matchedMetaFields?: readonly string[]; data(): Promise<Hit> }[] }>;
}

function decode(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The words of an address. The first part can be a package; Pagefind knows `orm-postgres` as one word, so it keeps its hyphens. */
export function pathQuery(path: string): string {
  const [first = '', ...rest] = decode(path)
    .replace(/(?:\/README)?\.md$/i, '')
    .replace(/^\/(?:docs|packages)(?=\/.)/, '')
    .split('/')
    .filter((part) => part !== '');
  return [first, ...rest.map((part) => part.replace(/^\d+-/, '').replaceAll('-', ' '))].join(' ');
}

/** First in the package that the address names, then everywhere, then only the package. */
async function findMatches(pagefind: Pagefind, query: string): Promise<Hit[]> {
  await pagefind.options(OPTIONS);
  const [name = '', ...words] = query.split(' ');
  for (const search of [() => pagefind.search(words.join(' '), { filters: { package: name } }), () => pagefind.search(query), () => pagefind.search(name)]) {
    const { results } = await search();
    // Pagefind shortens a word until some text has it, so a hit in the text alone can have nothing to do with the address.
    const named = results.filter(({ matchedMetaFields }) => matchedMetaFields?.some((field) => field === 'title' || field === 'package')).slice(0, MATCHES);
    if (named.length > 0) return Promise.all(named.map((result) => result.data()));
  }
  return [];
}

function cardOf(template: HTMLTemplateElement, { url, excerpt, meta }: Hit, isFirst: boolean): DocumentFragment {
  const card = document.importNode(template.content, true);
  const texts = {
    '.dp-chip': meta.place,
    '.dp-card__title a': meta.title,
    // Pagefind escapes the text of the page and adds <mark>.
    '.dp-card__text': new DOMParser().parseFromString(excerpt, 'text/html').body.textContent,
    '.dp-card__note': url,
  };
  for (const [selector, text = ''] of Object.entries(texts)) card.querySelector(selector)?.replaceChildren(text);
  card.querySelector('a')?.setAttribute('href', url);
  if (!isFirst) card.querySelector('.dp-card__label')?.remove();
  return card;
}

/** Without JavaScript the page keeps its text, its links and nothing about the address. */
export async function initNotFound(): Promise<void> {
  const address = document.querySelector<HTMLElement>('[data-address]');
  address?.querySelector('.dp-chip')?.replaceChildren(location.pathname);
  address?.removeAttribute('hidden');

  const query = pathQuery(location.pathname);
  if (query === '') return;
  const button = document.querySelector<HTMLButtonElement>('main button[data-opens-search]');
  if (button !== null) {
    button.value = query;
    button.querySelector('.text')?.replaceChildren(`Search the docs for “${query}”`);
  }

  const matches = document.querySelector<HTMLElement>('[data-matches]');
  const template = matches?.querySelector('template');
  if (!matches || !template) return;
  const hits = await import(/* @vite-ignore */ PAGEFIND).then((pagefind: Pagefind) => findMatches(pagefind, query));
  template.replaceWith(...hits.map((hit, index) => cardOf(template, hit, index === 0)));
  matches.hidden = hits.length === 0;
}
