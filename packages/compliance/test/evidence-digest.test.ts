import 'mocha';
import { expect } from 'chai';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { writeEvidence } from '../src/index.js';
import type { EvidenceBundle } from '../src/index.js';

const bundle: EvidenceBundle = {
  window: { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') },
  generatedAt: '2027-01-02T08:00:00.000Z',
  manifestHash: 'a'.repeat(64),
  sections: [
    { id: 'deletions', title: 'What was deleted when', data: { deletes: [{ subjectType: 'users', count: 2 }] }, sources: ['audit-log'] },
    { id: 'unicode', title: 'Zażółć gęślą jaźń \u{1F600}', data: [], sources: ['manifest'] },
  ],
  notes: [],
};

// Digests computed with `createHash('sha256').update(text).digest('hex')` over the exact file text.
const DIGESTS: Record<string, string> = {
  'deletions.json': '6a52d770f908be8e5a30c316368ee9861c44cd16336284968644e496c1be04da',
  'unicode.json': '4612760473cf348322fdc54a33b47f9ab7d8f27cd80c3bdde05e60517e931387',
};

describe('evidence index digests', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'compliance-digest-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('lists the fixed sha256 of the section files, ASCII and non-ASCII', async () => {
    await writeEvidence(bundle, dir);
    const index = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')) as { files: Array<{ file: string; sha256: string }> };
    for (const [file, sha256] of Object.entries(DIGESTS)) expect(index.files.find((f) => f.file === file)?.sha256, file).to.equal(sha256);
  });
});
