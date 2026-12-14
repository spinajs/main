export interface TabGroup {
  tabs: readonly { setAttribute(name: string, value: string): void }[];
  panels: readonly { hidden: HTMLElement['hidden'] }[];
}

export function selectTab(group: TabGroup, index: number): void {
  group.tabs.forEach((tab, at) => {
    tab.setAttribute('aria-selected', String(at === index));
    tab.setAttribute('tabindex', at === index ? '0' : '-1');
  });
  group.panels.forEach((panel, at) => {
    panel.hidden = at !== index;
  });
}

const KEY_STEPS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1 };

/** The server markup shows every panel; tabs exist only once this runs. */
export function initCodeTabs(root: ParentNode): void {
  for (const set of root.querySelectorAll<HTMLElement>('.dp-code-tabs')) {
    const tabs = [...set.querySelectorAll<HTMLElement>(':scope > [role="tablist"] > [role="tab"]')];
    const panels = [...set.querySelectorAll<HTMLElement>(':scope > [role="tabpanel"]')];
    const group: TabGroup = { tabs, panels };
    selectTab(group, 0);
    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => {
        selectTab(group, index);
      });
      tab.addEventListener('keydown', (event) => {
        const step = KEY_STEPS[event.key];
        if (step === undefined) return;
        event.preventDefault();
        const next = (index + step + tabs.length) % tabs.length;
        selectTab(group, next);
        tabs[next]?.focus();
      });
    });
  }
}
