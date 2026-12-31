/** Sorts the rows by area or by name, and unfolds the area that a link or the address names. */
export function initPackageList(list: HTMLElement, sort: HTMLSelectElement): void {
  const byName = list.querySelector<HTMLElement>('.by-name');
  const rows = [...list.querySelectorAll<HTMLElement>('[data-filter]')].map((element) => ({ element, home: element.parentElement, name: nameOf(element) }));
  const sorted = rows.toSorted((a, b) => a.name.localeCompare(b.name)).map(({ element }) => element);

  const arrange = (): void => {
    if (sort.value === 'name') byName?.append(...sorted);
    else for (const { element, home } of rows) home?.append(element);
  };
  const showArea = (hash: string): void => {
    const area = document.getElementById(hash.slice(1));
    if (area === null || !list.contains(area)) return;
    sort.value = 'area';
    arrange();
    if (area instanceof HTMLDetailsElement) area.open = true;
  };

  sort.addEventListener('change', arrange);
  showArea(location.hash);
  window.addEventListener('hashchange', () => {
    showArea(location.hash);
  });
  // Before the browser follows the link, and also when the address has this area already.
  document.addEventListener('click', ({ target }) => {
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
    if (link !== null) showArea(link.hash);
  });
}

function nameOf(row: HTMLElement): string {
  return (row.querySelector('a')?.textContent ?? '').replace(/^@[^/]*\//, '');
}
