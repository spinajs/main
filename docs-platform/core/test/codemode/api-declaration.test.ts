import { describe, expect, it } from 'vitest';

import { DOCS_API_DECLARATION, DOCS_API_METHODS, executeDescription } from '../../src/codemode/api-declaration.ts';
import { DocsFacade } from '../../src/codemode/docs-facade.ts';
import { EXECUTE_LIMITS } from '../../src/codemode/limits.ts';

describe('docs API declaration', () => {
  it('declares every facade method and nothing else', () => {
    const facadeMethods = Object.getOwnPropertyNames(DocsFacade.prototype).filter((name) => !['constructor', 'call'].includes(name));
    expect([...DOCS_API_METHODS].sort()).toEqual(facadeMethods.sort());
    for (const method of DOCS_API_METHODS) expect(DOCS_API_DECLARATION).toContain(`  ${method}(`);
  });

  it('declares the page helpers the harness implements', () => {
    for (const helper of ['sections()', 'section(slug: string)', 'codeBlocks(lang?: string)', 'links()']) {
      expect(DOCS_API_DECLARATION).toContain(helper);
    }
  });

  it('keeps the tool description under 4000 characters and states the limits', () => {
    const description = executeDescription(EXECUTE_LIMITS);
    expect(description.length).toBeLessThanOrEqual(4000);
    expect(description).toContain('24000 characters');
    expect(description).toContain('50 docs calls');
    expect(description).toContain(DOCS_API_DECLARATION);
  });
});
