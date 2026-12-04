import { describe, expect, it } from 'vitest';
import { playwrightRenderBatch } from '../src/markdown/mermaid-render.ts';

// Needs `npx playwright install chromium`; CI and local runs opt in with DOCS_TEST_PLAYWRIGHT=1.
describe.runIf(process.env.DOCS_TEST_PLAYWRIGHT === '1')('playwrightRenderBatch', () => {
  it('renders a sequence diagram in both themes', async () => {
    const render = playwrightRenderBatch();
    const [light] = await render(['sequenceDiagram\n  Alice->>Bob: hello'], 'light');
    const [broken] = await render(['sequenceDiagram\n  Alice->>'], 'dark');
    if (light === undefined || light instanceof Error) throw new Error(`light diagram did not render: ${String(light)}`);
    expect(light.id).toBe('mermaid-light-0');
    expect(light.svg).toContain('<svg');
    expect(broken).toBeInstanceOf(Error);
  }, 60_000);
});
