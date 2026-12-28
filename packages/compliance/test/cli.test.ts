import 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import '@spinajs/log';
import { MemoryAuditStore } from '@spinajs/audit/testing';
import { Cli, CliCommandHook, CommanderCommand } from '@spinajs/cli';
import type { CliHookCommand, IOption } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

import { ComplianceEvidenceCommand } from '../src/cli/commands/compliance-evidence.js';
import type { ComplianceEvidenceOptions } from '../src/cli/commands/compliance-evidence.js';
import complianceCli from '../src/config/compliance-cli.js';
import { event, inTenant, seed } from './fixtures/logs.js';
import { manifestWith } from './fixtures/manifest.js';

class Captured extends ComplianceEvidenceCommand {
  static readonly errors: string[] = [];
  readonly lines: string[] = [];
  readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
    Captured.errors.push(line);
  }
}

/** `TenantCliHook` of `@spinajs/tenancy` without its tenant registry: the same program options and scope. */
class TenantFlags extends CliCommandHook {
  public override options(): readonly IOption[] {
    return [
      { flags: '--tenant <id>', description: 'tenant' },
      { flags: '--all-tenants <reason>', description: 'every tenant' },
    ];
  }

  public aroundExecute<T>(command: CliHookCommand, next: () => Promise<T>): Promise<T> {
    const { tenant } = command.options;
    return typeof tenant === 'string' ? inTenant(tenant, next) : next();
  }
}

describe('compliance:evidence', function () {
  this.timeout(20000);
  let app: TestApp | undefined;
  let dir: string;
  let exitCode: typeof process.exitCode;

  const run = async (over: Partial<ComplianceEvidenceOptions> = {}): Promise<Captured> => {
    const command = new Captured();
    await command.execute({ from: '2026-10-01', to: '2026-12-31T23:59:59Z', out: join(dir, 'evidence'), manifest: join(dir, 'app.manifest.json'), ...over }, new CommanderCommand('compliance:evidence'));
    return command;
  };

  /** One `spinajs` run through the real program, with --tenant and --all-tenants added by a hook. */
  const spinajs = async (...argv: string[]): Promise<void> => {
    app!.container.register(() => ['node', 'spinajs', 'compliance:evidence', '--from', '2026-10-01', '--to', '2026-12-31', '-o', join(dir, 'evidence'), '-m', join(dir, 'app.manifest.json'), ...argv]).as('__cli_argv_provider__', { replace: true });
    app!.container.uncache(Cli);
    await app!.resolve(Cli);
  };

  const boot = async (trails: Record<string, { readonly store: string }> = {}): Promise<void> => {
    app = await createTestApp({
      bootstrap: false,
      config: {
        audit: { trails: { default: { store: 'ScopedAuditStore' }, history: { store: 'ScopedAuditStore' }, security: { store: 'ScopedAuditStore' }, ...trails } },
        system: { dirs: { cli: [join(process.cwd(), 'src', 'cli', 'commands')] } },
      },
    });
    DI.register(TenantFlags).as(CliCommandHook);
    DI.register(Captured).as(ComplianceEvidenceCommand);
  };

  beforeEach(async () => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
    MemoryAuditStore.clear();
    dir = await mkdtemp(join(tmpdir(), 'compliance-cli-'));
    await writeFile(join(dir, 'app.manifest.json'), JSON.stringify(manifestWith()), 'utf8');
    Captured.errors.length = 0;
    await boot();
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
    expect((await run({ to: 'yesterday' })).errors).to.deep.equal(['compliance: --to yesterday is not an ISO 8601 date or time']);
    expect(process.exitCode).to.equal(1);

    process.exitCode = undefined;
    expect((await run({ from: 'Oct 1' })).errors).to.deep.equal(['compliance: --from Oct 1 is not an ISO 8601 date or time']);
    expect((await run({ from: '2026-10-01 10:00' })).errors).to.deep.equal(['compliance: --from 2026-10-01 10:00 is not an ISO 8601 date or time']);
    expect((await run({ from: '2026-02-31' })).errors).to.deep.equal(['compliance: --from 2026-02-31 is not an ISO 8601 date or time']);
    expect((await run({ to: '2026-02-30T10:00:00Z' })).errors).to.deep.equal(['compliance: --to 2026-02-30T10:00:00Z is not an ISO 8601 date or time']);
  });

  it('a date alone in --to includes that whole day', async () => {
    await seed('default', [event({ kind: 'read', action: 'patient.read', at: new Date('2026-12-31T12:00:00Z') })]);

    await run({ to: '2026-12-31' });

    expect(process.exitCode).to.equal(undefined);
    expect(JSON.parse(await readFile(join(dir, 'evidence', 'personal-reads.json'), 'utf8'))).to.have.nested.property('data.total', 1);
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

  it('names the trails that no section could read, and still exits with 0', async () => {
    await app?.dispose();
    await boot({ history: { store: 'LogAuditStore' } });

    const command = await run();

    expect(command.lines.filter((l) => l.startsWith('gaps in '))).to.deep.equal([
      'gaps in deletions: history unreadable',
      'gaps in integrity: default not sealed, history not sealed, security not sealed',
      'gaps in personal-reads: history unreadable',
      'gaps in security: history unreadable',
    ]);
    expect(process.exitCode).to.equal(undefined);
  });

  it("--tenant on the command line collects that tenant's evidence only", async () => {
    await seed('default', [event({ kind: 'read', action: 'patient.read', tenant: 'acme' }), event({ kind: 'read', action: 'patient.read', tenant: 'globex' })]);

    await spinajs('--tenant', 'acme');

    expect(Captured.errors).to.deep.equal([]);
    expect(process.exitCode).to.equal(undefined);
    expect(JSON.parse(await readFile(join(dir, 'evidence', 'personal-reads.json'), 'utf8'))).to.have.nested.property('data.total', 1);
  });

  it('where the program offers --all-tenants, a run names one tenant or gives the reason to read every tenant', async () => {
    await seed('default', [event({ kind: 'read', action: 'patient.read', tenant: 'acme' }), event({ kind: 'read', action: 'patient.read', tenant: 'globex' })]);

    await spinajs();
    expect(process.exitCode).to.equal(1);
    expect(Captured.errors[0]).to.contain('--tenant <id>').and.contain('--all-tenants <reason>');
    expect(await readdir(dir)).to.deep.equal(['app.manifest.json']);

    process.exitCode = undefined;
    await spinajs('--all-tenants', 'Q4 audit');
    expect(process.exitCode).to.equal(undefined);
    expect(JSON.parse(await readFile(join(dir, 'evidence', 'personal-reads.json'), 'utf8'))).to.have.nested.property('data.total', 2);
  });
});

describe('compliance cli manifest', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');

  // Under a manifest the Cli lists only the commands of the fragments `spinajs build` took, and it takes none without the field.
  it('declares its manifest fragment, which lists compliance:evidence', () => {
    const pkg: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(pkg).to.have.nested.property('spinajs.manifest', 'lib/manifest.fragment.json');
    const fragment: unknown = JSON.parse(readFileSync(join(root, 'lib', 'manifest.fragment.json'), 'utf8'));
    expect(fragment).to.have.nested.property('commands[0].name', 'compliance:evidence');
  });
});
