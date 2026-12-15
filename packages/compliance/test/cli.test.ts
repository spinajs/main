import 'mocha';
import { expect } from 'chai';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import '@spinajs/log';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { ComplianceEvidenceCommand } from '../src/cli/commands/compliance-evidence.js';
import type { ComplianceEvidenceOptions } from '../src/cli/commands/compliance-evidence.js';
import complianceCli from '../src/config/compliance-cli.js';
import { event, inTenant, seed } from './fixtures/logs.js';
import { manifestWith } from './fixtures/manifest.js';

class Captured extends ComplianceEvidenceCommand {
  readonly lines: string[] = [];
  readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
  }
}

describe('compliance:evidence', function () {
  this.timeout(20000);
  let app: TestApp | undefined;
  let dir: string;
  let exitCode: typeof process.exitCode;

  const run = async (over: Partial<ComplianceEvidenceOptions> = {}): Promise<Captured> => {
    const command = new Captured();
    await command.execute({ from: '2026-10-01', to: '2026-12-31T23:59:59Z', out: join(dir, 'evidence'), manifest: join(dir, 'app.manifest.json'), ...over });
    return command;
  };

  beforeEach(async () => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    MemoryAuditStore.clear();
    dir = await mkdtemp(join(tmpdir(), 'compliance-cli-'));
    await writeFile(join(dir, 'app.manifest.json'), JSON.stringify(manifestWith()), 'utf8');
    app = await createTestApp({ bootstrap: false, config: { audit: { trails: { default: { store: 'ScopedAuditStore' }, history: { store: 'ScopedAuditStore' }, security: { store: 'ScopedAuditStore' } } } } });
  });

  afterEach(async () => {
    process.exitCode = exitCode;
    await app?.dispose();
    app = undefined;
    await rm(dir, { recursive: true, force: true });
  });

  it('adds lib/cli/commands of @spinajs/compliance to system.dirs.cli', () => {
    for (const d of complianceCli.system.dirs.cli) expect(d.split(/[\\/]/).slice(-5)).to.deep.equal(['@spinajs', 'compliance', 'lib', 'cli', 'commands']);
  });

  it('exits 1 with a message when --from is after --to, or is not a date', async () => {
    const reversed = await run({ from: '2027-01-01' });
    expect(process.exitCode).to.equal(1);
    expect(reversed.errors).to.deep.equal(['compliance: --from 2027-01-01 is after --to 2026-12-31T23:59:59Z']);

    process.exitCode = undefined;
    expect((await run({ to: 'yesterday' })).errors).to.deep.equal(['compliance: --to yesterday is not a date']);
    expect(process.exitCode).to.equal(1);
  });

  it('writes the evidence, whose README lists GDPR Art. 17 for deletions', async () => {
    await seed('history', [event({ kind: 'data', action: 'delete', subject: { type: 'users', id: '9' } })]);

    const command = await run();

    expect(process.exitCode).to.equal(undefined);
    expect(command.errors).to.deep.equal([]);
    expect(command.lines[0]).to.match(/^evidence written to .*evidence: \d+ files, \d+ sections$/);
    const readme = await readFile(join(dir, 'evidence', 'README.md'), 'utf8');
    expect(readme).to.match(/\| \[What was deleted when\]\(deletions\.json\) \| audit-log \| GDPR Art\. 17, /);
    expect(JSON.parse(await readFile(join(dir, 'evidence', 'deletions.json'), 'utf8'))).to.deep.include({ id: 'deletions' });
  });

  it("--tenant collects one tenant's evidence; without it, inside a tenant the read of every tenant is refused", async () => {
    await seed('default', [event({ kind: 'read', action: 'patient.read', tenant: 'acme' }), event({ kind: 'read', action: 'patient.read', tenant: 'globex' })]);

    const acme = await inTenant('acme', () => run({ tenant: 'acme' }));
    expect(acme.errors).to.deep.equal([]);
    expect(JSON.parse(await readFile(join(dir, 'evidence', 'personal-reads.json'), 'utf8'))).to.have.nested.property('data.total', 1);

    const across = await inTenant('acme', () => run());
    expect(process.exitCode).to.equal(1);
    expect(across.errors[0]).to.contain('--all-tenants <reason>');
  });
});
