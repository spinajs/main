/** The boxes of a checklist. The browser keeps the ticks of each page by title, so an item that moves keeps its tick. */
export function initChecklist(root: ParentNode): void {
  const panel = root.querySelector<HTMLElement>('.dp-checklist-progress');
  const status = panel?.querySelector('[role="status"]');
  const reset = panel?.querySelector('button');
  if (!panel || !status || !reset) return;
  const key = `checklist:${location.pathname}`;
  const checks = [...root.querySelectorAll<HTMLInputElement>('.dp-checklist input')].map((box) => ({ box, title: box.labels?.[0]?.textContent.trim() ?? '' }));

  const show = (): void => {
    const done = checks.filter(({ box }) => box.checked).length;
    status.textContent = `${done} of ${checks.length} checked`;
    panel.style.setProperty('--dp-done', String(done / checks.length));
    reset.hidden = done === 0;
  };

  const stored = (localStorage.getItem(key) ?? '').split('\n');
  for (const { box, title } of checks) {
    box.checked = stored.includes(title);
    box.disabled = false;
    box.addEventListener('change', () => {
      localStorage.setItem(key, checks.filter((check) => check.box.checked).map((check) => check.title).join('\n'));
      show();
    });
  }
  reset.addEventListener('click', () => {
    localStorage.removeItem(key);
    for (const { box } of checks) box.checked = false;
    show();
    // The button that had the focus is hidden now.
    checks[0]?.box.focus();
  });
  show();
}
