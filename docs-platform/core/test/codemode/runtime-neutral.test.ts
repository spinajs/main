import { readdir, readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const SOURCE_DIR = new URL('../../src/codemode/', import.meta.url);
const FORBIDDEN: readonly RegExp[] = [
  /from\s+['"]node:/,
  /from\s+['"]cloudflare:/,
  /from\s+['"](fs|path|os|worker_threads|child_process|crypto)['"]/,
  /\bprocess\./,
  /\brequire\(/,
];

describe('core/src/codemode', () => {
  it('imports no Node or Workers API, so the Worker host can reuse it', async () => {
    const files = (await readdir(SOURCE_DIR, { recursive: true })).filter((file) => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(5);
    const violations: string[] = [];
    for (const file of files) {
      const text = await readFile(new URL(file.replaceAll('\\', '/'), SOURCE_DIR), 'utf8');
      for (const pattern of FORBIDDEN) if (pattern.test(text)) violations.push(`${file}: ${pattern.source}`);
    }
    expect(violations).toEqual([]);
  });
});
