import 'mocha';
import { expect } from 'chai';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import { CONTROL_MAP, EvidenceSource, controlsOf, writeEvidence } from '../src/index.js';
import type { EvidenceBundle } from '../src/index.js';

const refused = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => expect.fail('resolved'),
    (e: unknown) => e,
  );

const isListing = (v: unknown): v is { files: Array<{ file: string; sha256: string }> } => typeof v === 'object' && v !== null && 'files' in v && Array.isArray(v.files);

const bundle: EvidenceBundle = {
  window: { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-12-31T23:59:59Z') },
  generatedAt: '2027-01-02T08:00:00.000Z',
  manifestHash: 'a'.repeat(64),
  policyHash: 'b'.repeat(64),
  sections: [
    { id: 'deletions', title: 'What was deleted when', data: { deletes: [{ subjectType: 'users', count: 2 }] }, sources: ['audit-log'] },
    { id: 'entry-points', title: 'Entry points | [access]', data: [], sources: ['manifest'] },
  ],
  notes: ['denials: no DecisionLogReader is registered'],
};

describe('control map and evidence writer', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'compliance-evidence-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('every section id collectEvidence can produce has an entry in CONTROL_MAP', () => {
    const ids = DI.resolve(Array.ofType(EvidenceSource)).map((s) => s.id);
    expect(ids).to.have.length(8);
    for (const id of ids) expect(CONTROL_MAP[id], id).to.be.an('array').that.is.not.empty;
    expect(controlsOf('deletions').map((c) => `${c.framework} ${c.id}`)).to.deep.equal(['GDPR Art. 17', 'ISO 27001 A.8.10', 'SOC 2 CC6.5']);
    expect(controlsOf('personal-reads').map((c) => `${c.framework} ${c.id}`)).to.deep.equal(['GDPR Art. 5(2)', 'GDPR Art. 32', 'SOC 2 CC7.2', 'ISO 27001 A.8.15']);
    expect(controlsOf('data-map').map((c) => `${c.framework} ${c.id}`)).to.include('GDPR Art. 30');
    expect(controlsOf('unknown')).to.deep.equal([]);
    expect(controlsOf('constructor')).to.deep.equal([]);
  });

  it('writes one file per section, README.md, and index.json whose sha256 values match the files', async () => {
    const { files } = await writeEvidence(bundle, dir);

    expect(files).to.deep.equal(['deletions.json', 'entry-points.json', 'README.md', 'index.json']);
    expect((await readdir(dir)).sort()).to.deep.equal(['README.md', 'deletions.json', 'entry-points.json', 'index.json']);
    expect(JSON.parse(await readFile(join(dir, 'deletions.json'), 'utf8'))).to.deep.equal(bundle.sections[0]);
    const index: unknown = JSON.parse(await readFile(join(dir, 'index.json'), 'utf8'));
    expect(index).to.deep.include({ window: { from: '2026-10-01T00:00:00.000Z', to: '2026-12-31T23:59:59.000Z' }, generatedAt: bundle.generatedAt, manifestHash: bundle.manifestHash, policyHash: bundle.policyHash, notes: bundle.notes });
    if (!isListing(index)) throw new Error('index.json has no files');
    const listed = index.files;
    expect(listed.map((f) => f.file)).to.deep.equal(['deletions.json', 'entry-points.json', 'README.md']);
    for (const { file, sha256 } of listed) expect(sha256, file).to.equal(createHash('sha256').update(await readFile(join(dir, file))).digest('hex'));
  });

  it('refuses a section id that cannot name a file inside the directory', async () => {
    const escaping = { ...bundle, sections: [{ id: '../outside', title: 'x', data: {}, sources: [] }] };
    await writeEvidence(escaping, join(dir, 'evidence')).then(
      () => expect.fail('resolved'),
      (e: unknown) => expect(e).to.be.instanceOf(InvalidArgument),
    );
    expect(await readdir(dir)).to.deep.equal([]);
  });

  it('README.md lists the controls per section, the notes, and says it is not a certification', async () => {
    await writeEvidence(bundle, dir);
    const readme = await readFile(join(dir, 'README.md'), 'utf8');

    expect(readme).to.contain('| [What was deleted when](deletions.json) | audit-log | GDPR Art. 17, ISO 27001 A.8.10, SOC 2 CC6.5 | - |');
    expect(readme).to.contain('| [Entry points \\| \\[access\\]](entry-points.json) | manifest | SOC 2 CC6.1, ISO 27001 A.8.3 | - |');
    expect(readme).to.contain('- denials: no DecisionLogReader is registered');
    expect(readme).to.contain('not a certification');
  });

  it('writes only into a missing or empty directory, so no file of an earlier bundle stays beside this one', async () => {
    await writeEvidence(bundle, dir);
    expect(await refused(writeEvidence({ ...bundle, sections: [bundle.sections[1]] }, dir))).to.be.instanceOf(InvalidArgument);
    expect((await readdir(dir)).sort()).to.deep.equal(['README.md', 'deletions.json', 'entry-points.json', 'index.json']);
  });

  it('refuses a section id index, a device name, or two sections of one id, before writing anything', async () => {
    const out = join(dir, 'evidence');
    for (const sections of [[{ id: 'index', title: 'x', data: {}, sources: [] }], [{ id: 'nul', title: 'x', data: {}, sources: [] }], [bundle.sections[0], bundle.sections[0]]]) {
      expect(await refused(writeEvidence({ ...bundle, sections }, out)), sections[0].id).to.be.instanceOf(InvalidArgument);
    }
    expect(await readdir(dir)).to.deep.equal([]);
  });

  it('README.md lists the gaps of a section, and claims no control for a section that read nothing', async () => {
    const sections = [
      { id: 'security', title: 'Security events', data: { total: 0, counts: [], unreadable: [{ trail: 'security', reason: 'no reader' }] }, sources: ['audit-log' as const] },
      { id: 'personal-reads', title: 'What was accessed', data: { total: 2, counts: [], first: [], unreadable: [{ trail: 'logged', reason: 'no reader' }] }, sources: ['audit-log' as const] },
      { id: 'integrity', title: 'Audit log integrity', data: [{ trail: 'default', sealed: false }], sources: ['audit-log' as const] },
    ];
    const integrity = [
      { trail: 'history', sealed: true, verified: true, tampered: true, complete: false },
      { trail: 'sealed', sealed: true, verified: true, tampered: false, complete: false },
      { trail: 'security', sealed: true, verified: true, tampered: false, complete: true },
      { trail: 'security', connection: 'orders', sealed: true, verified: true, tampered: true, complete: false },
    ];
    await writeEvidence({ ...bundle, sections }, dir);
    const readme = await readFile(join(dir, 'README.md'), 'utf8');

    expect(readme).to.contain('| [Security events](security.json) | audit-log | no evidence | security unreadable |');
    expect(readme).to.contain('| [What was accessed](personal-reads.json) | audit-log | GDPR Art. 5(2), GDPR Art. 32, SOC 2 CC7.2, ISO 27001 A.8.15 | logged unreadable |');
    expect(readme).to.contain('| [Audit log integrity](integrity.json) | audit-log | no evidence | default not sealed |');

    const out = join(dir, 'verified');
    await writeEvidence({ ...bundle, sections: [{ id: 'integrity', title: 'Audit log integrity', data: integrity, sources: ['audit-log'] }] }, out);
    expect(await readFile(join(out, 'README.md'), 'utf8')).to.contain('| [Audit log integrity](integrity.json) | audit-log | SOC 2 CC7.2, ISO 27001 A.8.15 | history tampered, sealed incomplete, security on orders tampered |');
  });
});
