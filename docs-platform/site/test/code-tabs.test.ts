import { describe, expect, it } from 'vitest';
import { selectTab } from '../src/scripts/code-tabs.ts';

function fakeGroup(count: number) {
  const tabs = Array.from({ length: count }, () => {
    const attrs = new Map<string, string>();
    return { attrs, setAttribute: (name: string, value: string) => { attrs.set(name, value); } };
  });
  const panels = Array.from({ length: count }, () => ({ hidden: false }));
  return { tabs, panels };
}

describe('selectTab', () => {
  it('shows the chosen panel and marks its tab selected and focusable', () => {
    const group = fakeGroup(3);
    selectTab(group, 1);
    expect(group.panels.map((panel) => panel.hidden)).toEqual([true, false, true]);
    expect(group.tabs.map((tab) => tab.attrs.get('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(group.tabs.map((tab) => tab.attrs.get('tabindex'))).toEqual(['-1', '0', '-1']);
  });
});
