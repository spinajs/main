import * as chai from 'chai';
import 'mocha';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cli, META_COMMAND } from '@spinajs/cli';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { dataMap, dataMapMarkdown, readManifest } from '@spinajs/manifest';
import { Orm, QueryMiddleware, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import '@spinajs/tenancy/cli';

import { PrivacyEraseCommand } from '../src/cli/commands/privacy-erase.js';
import { PrivacyExportCommand } from '../src/cli/commands/privacy-export.js';
import { PrivacyForgetAuditCommand } from '../src/cli/commands/privacy-forget-audit.js';
import { PrivacyMapCommand } from '../src/cli/commands/privacy-map.js';
import { PrivacyPlanCommand } from '../src/cli/commands/privacy-plan.js';
import { PrivacyRetentionCommand } from '../src/cli/commands/privacy-retention.js';
import { coverageLines } from '../src/cli/output.js';
import privacyCli from '../src/config/privacy-cli.js';
import { PersonalDataRegistry, PersonalDataScope, PrivacyListener } from '../src/index.js';
import type { PersonalModelSpec, PrivacyEvent } from '../src/index.js';
import { Customer, GRAPH_MODELS } from './models/graph.js';
import { Contact } from './models/retention.js';
import { boot, shutdown } from './support/db.js';
import { FIXTURE_MANIFEST } from './support/manifest.js';
import { bootTenants } from './support/tenants.js';

const expect = chai.expect;

type Row = Record<string, unknown>;

// The commands write to the process; these keep what they write.
class PlanCommand extends PrivacyPlanCommand {
  public readonly lines: string[] = [];
  public readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
  }
}
class MapCommand extends PrivacyMapCommand {
  public readonly lines: string[] = [];
  public readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
  }
}
class EraseCommand extends PrivacyEraseCommand {
  public readonly lines: string[] = [];
  public readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
  }
}
class ForgetAuditCommand extends PrivacyForgetAuditCommand {
  public readonly lines: string[] = [];
  public readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
  }
}
class RetentionCommand extends PrivacyRetentionCommand {
  public readonly lines: string[] = [];
  public readonly errors: string[] = [];
  protected override out(line: string): void {
    this.lines.push(line);
  }
  protected override err(line: string): void {
    this.errors.push(line);
  }
}

async function sqlite(): Promise<{ insert(table: string, rows: Row[]): Promise<void>; row(table: string, id: number): Promise<Row | undefined> }> {
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return {
    insert: async (table, rows) => void (await driver.insert().into(table).values(rows)),
    row: async (table, id) => (await driver.select<Row[]>().from(table).where('Id', id))[0],
  };
}

let exitCode: typeof process.exitCode;
function keepExitCode(): void {
  beforeEach(() => {
    exitCode = process.exitCode;
    process.exitCode = undefined;
  });
  afterEach(() => {
    process.exitCode = exitCode;
  });
}

describe('privacy cli', function () {
  this.timeout(30000);
  keepExitCode();

  describe('from the manifest', () => {
    it('privacy:plan users prints the plan of the fixture manifest, with the key an owned model is entered through', async () => {
      const command = new PlanCommand();
      await command.execute('users', { manifest: FIXTURE_MANIFEST });
      expect(command.lines[0]).to.eq('erasure plan of User (users), referencing tables first:');
      expect(command.lines).to.include('  OrderItem (order_items): blank Comment; entered only through ReviewerId');
      expect(command.lines).to.include('  Newsletter (newsletters): delete the rows');
      expect(command.lines).to.include('personal models of other data subjects, not erased with this one: CustomerNote');
      expect([command.errors, process.exitCode]).to.deep.eq([[], undefined]);
    });

    it('privacy:plan names an unknown subject type and exits with code 1', async () => {
      const command = new PlanCommand();
      await command.execute('robots', { manifest: FIXTURE_MANIFEST });
      expect(command.errors).to.deep.eq(['no @DataSubject model of the manifest has the type robots; known: customers, users']);
      expect(process.exitCode).to.eq(1);
    });

    it('privacy:map --format md prints dataMapMarkdown, --format json the data map', async () => {
      const manifest = await readManifest(FIXTURE_MANIFEST);
      const md = new MapCommand();
      await md.execute({ format: 'md', manifest: FIXTURE_MANIFEST });
      expect(md.lines).to.deep.eq([dataMapMarkdown(dataMap(manifest))]);
      const json = new MapCommand();
      await json.execute({ format: 'json', manifest: FIXTURE_MANIFEST });
      expect(JSON.parse(json.lines.join('\n'))).to.deep.eq(JSON.parse(JSON.stringify(dataMap(manifest))));

      const dir = await mkdtemp(join(tmpdir(), 'privacy-cli-'));
      try {
        const file = join(dir, 'map.json');
        const written = new MapCommand();
        await written.execute({ format: 'json', manifest: FIXTURE_MANIFEST, out: file });
        expect(written.lines).to.deep.eq([`data map written to ${file}`]);
        expect(JSON.parse(await readFile(file, 'utf8'))).to.deep.eq(JSON.parse(JSON.stringify(dataMap(manifest))));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });

  describe('erase', () => {
    let down = false;
    let usersLocked = false;
    const told: PrivacyEvent[] = [];

    class RequiredRecorder extends PrivacyListener {
      public readonly required = true;

      public on(event: PrivacyEvent): Promise<void> {
        told.push(event);
        return down ? Promise.reject(new Error('audit store down')) : Promise.resolve();
      }
    }

    class LocksUsers extends QueryMiddleware {
      public beforeQueryExecution(query: QueryBuilder): void {
        if (usersLocked && query instanceof UpdateQueryBuilder && query.Model?.name === 'User') throw new Error('users table locked');
      }
    }

    let dir: string;
    async function replayOf(report: unknown): Promise<ForgetAuditCommand> {
      const file = join(dir, 'report.json');
      await writeFile(file, typeof report === 'string' ? report : JSON.stringify(report));
      process.exitCode = undefined;
      const command = new ForgetAuditCommand();
      await command.execute({ report: file });
      return command;
    }

    before(async () => {
      dir = await mkdtemp(join(tmpdir(), 'privacy-cli-'));
      await boot({
        extra: [...GRAPH_MODELS.keys()],
        register: (c: IContainer) => {
          c.register(RequiredRecorder).as(PrivacyListener);
          c.register(LocksUsers).as(QueryMiddleware);
        },
      });
      const db = await sqlite();
      await db.insert('users', [
        { Id: 42, Email: 'ann@example.com', Name: 'Ann' },
        { Id: 43, Email: 'dan@example.com', Name: 'Dan' },
      ]);
      await db.insert('orders', [{ Id: 10, UserId: 42, DeliveryAddress: 'Main 1', Amount: 5 }]);
      await db.insert('customers', [{ Id: 7, AccountManagerId: null }]);
      await db.insert('customer_notes', [{ Id: 1, CustomerId: 7, Text: 'secret' }]);
    });
    after(async () => {
      await shutdown();
      await rm(dir, { recursive: true, force: true });
    });
    beforeEach(() => {
      down = false;
      usersLocked = false;
      told.length = 0;
    });

    it('privacy:erase users 42 without --yes prints the plan and exits with code 1 without writing', async () => {
      const command = new EraseCommand();
      await command.execute('users', '42', { allowUnreachable: true });
      expect(command.lines[0]).to.eq('erasure plan of User (users), referencing tables first:');
      expect(command.errors).to.deep.eq(['nothing was erased: rerun with --yes to erase users:42']);
      expect(process.exitCode).to.eq(1);
      expect(await (await sqlite()).row('users', 42)).to.include({ Email: 'ann@example.com', Name: 'Ann' });
      expect(told).to.deep.eq([]);
    });

    it('privacy:erase --dry-run prints the counts and writes nothing', async () => {
      const command = new EraseCommand();
      await command.execute('users', '42', { allowUnreachable: true, dryRun: true });
      expect(command.lines).to.include.members(['dry run of users:42 outside any tenant scope, nothing written:', '  blank Order (orders): 1 row(s)', '  blank User (users): 1 row(s)']);
      expect(process.exitCode).to.eq(undefined);
      expect(await (await sqlite()).row('orders', 10)).to.include({ DeliveryAddress: 'Main 1' });

      await new EraseCommand().execute('users', '42', { allowUnreachable: true, dryRun: true, yes: true });
      expect(await (await sqlite()).row('orders', 10)).to.include({ DeliveryAddress: 'Main 1' });
      expect(told).to.deep.eq([]);
    });

    it('privacy:erase users 42 --yes with a required listener that throws exits with code 1 and prints the report with keys as JSON on stderr; privacy:forget-audit replays it', async () => {
      down = true;
      const command = new EraseCommand();
      await command.execute('users', '42', { allowUnreachable: true, yes: true });
      expect(process.exitCode).to.eq(1);
      expect(command.errors).to.have.length(1);
      const report: unknown = JSON.parse(command.errors[0]);
      expect(report).to.deep.include({ subject: 'users:42', dryRun: false, scope: { acrossTenants: false } });
      expect(report).to.have.nested.property('steps').that.deep.includes({ model: 'Order', table: 'orders', action: 'blank', rows: 1, connection: 'sqlite', committed: true, keys: ['10'] });
      expect(command.lines.at(-1)).to.match(/^privacy: users:42 is erased, but RequiredRecorder failed; .*the report is on stderr, for privacy:forget-audit --report <file>$/);
      expect(await (await sqlite()).row('orders', 10)).to.include({ DeliveryAddress: null });

      const file = join(dir, 'failed.json');
      // A console logger's warning lands in the same stderr file, before the report. `later` stands for a field a newer erase() adds.
      const saved = `{"later":["kept"],${command.errors[0].slice(1)}`;
      await writeFile(file, `{"level":"warn","message":"privacy: RequiredRecorder failed on a erased event"}\n\u001b[33mWARN privacy: RequiredRecorder failed\u001b[39m\n${saved}\n`);
      down = false;
      told.length = 0;

      const elsewhere = new ForgetAuditCommand();
      await runInTenant('acme', () => elsewhere.execute({ report: file }));
      expect(elsewhere.errors[0]).to.match(/was made outside any tenant scope and is replayed inside tenant acme/);
      expect(told).to.deep.eq([]);

      process.exitCode = undefined;
      const replay = new ForgetAuditCommand();
      await replay.execute({ report: file });
      expect([replay.errors, process.exitCode]).to.deep.eq([[], undefined]);
      expect(told.map((e) => e.type)).to.deep.eq(['erased']);
      expect(told[0]).to.have.nested.property('report.later').that.deep.eq(['kept']);
      expect(replay.lines[0]).to.eq('replayed the erasure report of users:42');
    });

    it('privacy:forget-audit replays the report of a subject model without personal columns once every step committed', async () => {
      down = true;
      const command = new EraseCommand();
      await command.execute('customers', '7', { allowUnreachable: true, yes: true });
      expect(command.lines.at(-1)).to.match(/^privacy: customers:7 is erased, but RequiredRecorder failed; .*for privacy:forget-audit --report <file>$/);
      down = false;
      told.length = 0;

      const replay = await replayOf(command.errors[0]);
      expect([replay.errors, process.exitCode]).to.deep.eq([[], undefined]);
      expect(told).to.have.length(1);
      expect(told[0]).to.include({ type: 'erased', subject: 'customers:7' });
    });

    it('privacy:forget-audit refuses a file that holds no erasure report', async () => {
      const step = { model: 'Order', table: 'orders', action: 'blank', rows: 1, committed: true };
      for (const report of [
        { subject: 'users:42', dryRun: false, scope: { acrossTenants: false }, steps: [{ ...step, keys: [10] }] },
        { subject: 'users:42', dryRun: false, scope: {}, steps: [{ ...step, keys: ['10'] }] },
        'not json',
      ]) {
        const command = await replayOf(report);
        expect(command.errors).to.deep.eq([`${join(dir, 'report.json')} holds no erasure report: save the JSON privacy:erase prints on stderr`]);
        expect([process.exitCode, told]).to.deep.eq([1, []]);
      }
    });

    it('privacy:forget-audit refuses a dry-run report and one in which the subject was not erased', async () => {
      for (const report of [
        { subject: 'users:43', dryRun: true, scope: { acrossTenants: false }, steps: [{ model: 'User', table: 'users', action: 'blank', rows: 1, committed: true, keys: ['43'] }] },
        { subject: 'users:43', dryRun: false, scope: { acrossTenants: false }, steps: [] },
        { subject: 'users:43', dryRun: false, scope: { acrossTenants: false }, steps: [{ model: 'User', table: 'users', action: 'blank', rows: 1, committed: true, keys: ['42'] }] },
      ]) {
        const command = await replayOf(report);
        expect(command.errors).to.deep.eq(['users:43 was not erased by this report: rerun privacy:erase instead of replaying it']);
        expect([process.exitCode, told]).to.deep.eq([1, []]);
      }
    });

    it('privacy:erase that commits nothing does not point at privacy:forget-audit, and its report is refused', async () => {
      usersLocked = true;
      const command = new EraseCommand();
      await command.execute('users', '43', { allowUnreachable: true, yes: true });
      expect(command.lines.at(-1)).to.match(/failed on connection sqlite \(users table locked\); 0 steps committed, rerun it; the report is on stderr$/);
      expect(process.exitCode).to.eq(1);

      const replay = await replayOf(command.errors[0]);
      expect([replay.errors, process.exitCode, told]).to.deep.eq([['users:43 was not erased by this report: rerun privacy:erase instead of replaying it'], 1, []]);
      expect(await (await sqlite()).row('users', 43)).to.include({ Email: 'dan@example.com' });
    });

    it('privacy:erase users 43 --yes erases and prints the counts and what stayed of the audit', async () => {
      const command = new EraseCommand();
      await command.execute('users', '43', { allowUnreachable: true, yes: true });
      expect(command.lines).to.include.members(['erased users:43 outside any tenant scope:', '  blank User (users): 1 row(s)', 'audit: no listener reported on audit payloads']);
      expect([command.errors, process.exitCode]).to.deep.eq([[], undefined]);
    });

    // Runs after the tests above (mocha runs a suite's own tests before its children), on a boot without CustomerNote.
    describe('a subject whose plan has no step', () => {
      before(async () => {
        await boot({ extra: [Customer], register: (c: IContainer) => c.register(RequiredRecorder).as(PrivacyListener) });
        await (await sqlite()).insert('customers', [{ Id: 8, AccountManagerId: null }]);
      });

      it('privacy:erase with a listener that fails does not point at privacy:forget-audit, and its report is refused', async () => {
        down = true;
        const command = new EraseCommand();
        await command.execute('customers', '8', { allowUnreachable: true, yes: true });
        expect(process.exitCode).to.eq(1);
        expect(JSON.parse(command.errors[0])).to.deep.include({ subject: 'customers:8', steps: [] });
        expect(command.lines.at(-1)).to.match(/^privacy: customers:8 is erased, but RequiredRecorder failed; .*the report is on stderr; rerun privacy:erase, the report cannot be replayed$/);
        down = false;
        told.length = 0;

        const replay = await replayOf(command.errors[0]);
        expect([replay.errors, process.exitCode, told]).to.deep.eq([['customers:8 was not erased by this report: rerun privacy:erase instead of replaying it'], 1, []]);
      });
    });
  });

  describe('retention', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
    const contact = (Id: number, days: number): Row => ({ Id, Phone: `+48 600 000 00${Id}`, Handle: `h${Id}`, CreatedAt: ago(days), UpdatedAt: ago(days) });
    const newsletter = (Id: number, days: number): Row => ({ Id, UserId: 42, Email: `n${Id}@example.com`, SubscribedAt: ago(days) });

    let down = false;
    const scope: { tenant?: string; across: boolean; tenantModels: unknown[] } = { across: false, tenantModels: [] };

    // Contact stands in for a tenant model: the scope decides, without tenancy-orm filtering a table that has no tenant_id.
    class StubScope extends PersonalDataScope {
      public isTenantModel(model: unknown): boolean {
        return scope.tenantModels.includes(model);
      }
      public currentTenant(): string | undefined {
        return scope.tenant;
      }
      public acrossTenants(): boolean {
        return scope.across;
      }
    }

    class RequiredRecorder extends PrivacyListener {
      public readonly required = true;
      public on(): Promise<void> {
        return down ? Promise.reject(new Error('audit store down')) : Promise.resolve();
      }
    }

    before(async () => {
      await boot({
        extra: Contact,
        scope: false,
        register: (c: IContainer) => {
          c.register(StubScope).as(PersonalDataScope);
          c.register(RequiredRecorder).as(PrivacyListener);
        },
      });
    });
    after(shutdown);
    beforeEach(() => {
      down = false;
      Object.assign(scope, { tenant: undefined, across: false, tenantModels: [] });
    });

    it('privacy:retention without --yes prints what it covers and exits with code 1 without writing', async () => {
      const db = await sqlite();
      await db.insert('contacts', [contact(1, 731)]);
      const command = new RetentionCommand();
      await command.execute({});
      expect(command.lines[0]).to.eq('retention outside any tenant scope covers:');
      expect(command.lines).to.include.members(['  Contact (contacts): blank Phone, Handle 730d after CreatedAt', '  Newsletter (newsletters): delete the rows 365d after SubscribedAt']);
      expect([command.errors, process.exitCode]).to.deep.eq([['nothing was written: rerun with --yes to apply retention outside any tenant scope'], 1]);
      expect(await db.row('contacts', 1)).to.include({ Handle: 'h1' });
    });

    it('privacy:retention -y blanks and deletes the expired rows and prints the counts', async () => {
      const db = await sqlite();
      await db.insert('contacts', [contact(2, 731), contact(3, 10)]);
      await db.insert('newsletters', [newsletter(20, 366), newsletter(21, 10)]);
      const command = new RetentionCommand();
      await command.execute({ yes: true });
      expect([command.lines, command.errors, process.exitCode]).to.deep.eq([['retention outside any tenant scope:', '  delete Newsletter (newsletters): 1 row(s)', '  blank Contact (contacts): 2 row(s)'], [], undefined]);
      expect(await db.row('contacts', 2)).to.include({ Phone: null, Handle: 'erased:contacts:2' });
      expect(await db.row('contacts', 3)).to.include({ Handle: 'h3' });
      expect(await db.row('newsletters', 20)).to.eq(undefined);

      const again = new RetentionCommand();
      await again.execute({ yes: true });
      expect(again.lines).to.deep.eq(['retention outside any tenant scope:', '  no rows written']);
    });

    it('privacy:retention -y prints what was written and the failure, and exits with code 1, when a required listener fails', async () => {
      down = true;
      await (await sqlite()).insert('contacts', [contact(4, 731)]);
      const command = new RetentionCommand();
      await command.execute({ yes: true });
      expect(command.lines).to.deep.eq(['retention outside any tenant scope:', '  blank Contact (contacts): 1 row(s)']);
      expect(command.errors).to.deep.eq(['privacy: retention failed for Contact (privacy: retention of Contact is written, but RequiredRecorder (audit store down) failed on the retained event)']);
      expect(process.exitCode).to.eq(1);
    });

    it('privacy:retention inside a tenant covers and writes the tenant models only', async () => {
      Object.assign(scope, { tenant: 'acme', tenantModels: [Contact] });
      const db = await sqlite();
      await db.insert('contacts', [contact(5, 731)]);
      await db.insert('newsletters', [newsletter(22, 366)]);
      const preview = new RetentionCommand();
      await preview.execute({});
      expect(preview.lines).to.deep.eq(['retention inside tenant acme covers:', '  Contact (contacts): blank Phone, Handle 730d after CreatedAt']);

      process.exitCode = undefined;
      const command = new RetentionCommand();
      await command.execute({ yes: true });
      expect([command.lines, process.exitCode]).to.deep.eq([['retention inside tenant acme:', '  blank Contact (contacts): 1 row(s)'], undefined]);
      expect(await db.row('newsletters', 22)).to.include({ Email: 'n22@example.com' });

      const global = new RetentionCommand();
      scope.tenant = undefined;
      await global.execute({ yes: true });
      expect(global.lines).to.deep.eq(['retention outside any tenant scope:', '  delete Newsletter (newsletters): 1 row(s)']);
    });

    it('prints a retention in the largest whole unit', () => {
      const spec = (ms: number): PersonalModelSpec => ({
        model: Contact,
        id: 'Contact',
        table: 'contacts',
        pk: 'Id',
        connection: undefined,
        erase: 'blank',
        columns: [{ column: 'Phone', category: 'contact', erased: { kind: 'value', value: null }, nullable: true, retention: { ms, from: 'CreatedAt' } }],
        hidden: [],
      });
      expect(coverageLines([spec(36 * 3_600_000)], 'outside any tenant scope')).to.deep.eq(['retention outside any tenant scope covers:', '  Contact (contacts): blank Phone 36h after CreatedAt']);
      expect(coverageLines([spec(90 * 60_000)], 'outside any tenant scope')[1]).to.eq('  Contact (contacts): blank Phone 90m after CreatedAt');
      expect(coverageLines([], 'inside tenant acme')).to.deep.eq(['retention inside tenant acme covers:', '  no personal model with a retention']);
    });

    it('privacy:retention across tenants is refused, with or without --yes, and writes nothing', async () => {
      await (await sqlite()).insert('contacts', [contact(6, 731)]);
      // With a tenant set, only the service's acrossTenants() check refuses.
      for (const tenant of [undefined, 'acme']) {
        Object.assign(scope, { tenant, across: true, tenantModels: [Contact] });
        for (const yes of [false, true]) {
          process.exitCode = undefined;
          const command = new RetentionCommand();
          await command.execute({ yes });
          expect([command.lines, command.errors, process.exitCode]).to.deep.eq([[], ['privacy: retention of tenant models runs inside one tenant: runInTenant(id, ...), --tenant <id> or a schedule with tenancy: each'], 1]);
        }
      }
      expect(await (await sqlite()).row('contacts', 6)).to.include({ Handle: 'h6' });
    });
  });

  describe('in a spinajs run, two tenants', () => {
    let dir: string;

    before(async () => {
      dir = await mkdtemp(join(tmpdir(), 'privacy-cli-'));
      await bootTenants({
        config: {
          tenancy: { tenants: ['acme', 'globex'].map((id) => ({ id, slug: id, name: id, state: 'active', domains: [], settings: {} })) },
          system: { dirs: { cli: [join(process.cwd(), 'src', 'cli', 'commands')] } },
        },
      });
    });
    after(async () => {
      await shutdown();
      await rm(dir, { recursive: true, force: true });
    });

    async function spinajs(...argv: string[]): Promise<unknown> {
      DI.register(() => ['node', 'spinajs', ...argv]).as('__cli_argv_provider__', { replace: true });
      DI.uncache(Cli);
      return DI.resolve(Cli).then(
        () => 'ran',
        (err: unknown) => err,
      );
    }

    it("privacy:export members 42 --tenant acme writes acme's rows only", async () => {
      const file = join(dir, 'acme.json');
      expect(await spinajs('privacy:export', 'members', '42', '--out', file, '--tenant', 'acme')).to.eq('ran');
      const found: unknown = JSON.parse(await readFile(file, 'utf8'));
      expect(found).to.deep.include({ subject: 'members:42' });
      expect(found).to.have.nested.property('models.Member').that.deep.eq([{ Id: 42, tenant_id: 'acme', Email: 'ann@acme.example' }]);
      expect(found).to.have.nested.property('models.Purchase').that.deep.eq([{ Id: 1, tenant_id: 'acme', MemberId: 42, ShipTo: 'Acme street 1' }]);
    });

    it('privacy:export --out refuses to overwrite a file unless --force', async () => {
      const file = join(dir, 'twice.json');
      await writeFile(file, 'kept');
      expect(await spinajs('privacy:export', 'members', '42', '--out', file, '--tenant', 'acme')).to.eq('ran');
      expect([process.exitCode, await readFile(file, 'utf8')]).to.deep.eq([1, 'kept']);

      process.exitCode = undefined;
      expect(await spinajs('privacy:export', 'members', '42', '--out', file, '--force', '--tenant', 'acme')).to.eq('ran');
      expect(process.exitCode).to.eq(undefined);
      expect(JSON.parse(await readFile(file, 'utf8'))).to.deep.include({ subject: 'members:42' });
    });

    it('privacy:erase people 5 --tenant acme -y is refused and writes nothing', async () => {
      expect(await spinajs('privacy:erase', 'people', '5', '--tenant', 'acme', '-y', '--allow-unreachable')).to.eq('ran');
      expect(process.exitCode).to.eq(1);
      const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
      if (!driver) throw new Error('no sqlite connection');
      const notes = await runAcrossTenants('test', async () => (await driver.select<Row[]>().from('tickets')).map((r) => r.Note));
      expect(notes).to.have.members(['acme ticket', 'globex ticket']);
    });

    it('privacy:retention runs with --tenant <id> and is refused with --all-tenants <reason>', async () => {
      expect(await spinajs('privacy:retention', '--tenant', 'acme', '-y')).to.eq('ran');
      expect(process.exitCode).to.eq(undefined);
      expect(await spinajs('privacy:retention', '--all-tenants', 'DSR-1', '-y')).to.eq('ran');
      expect(process.exitCode).to.eq(1);
    });

    it('privacy:export members 42 without --tenant prints the refusal and exits with code 1', async () => {
      const file = join(dir, 'none.json');
      expect(await spinajs('privacy:export', 'members', '42', '--out', file)).to.eq('ran');
      expect(process.exitCode).to.eq(1);
      expect(existsSync(file)).to.eq(false);
    });
  });
});

function isCommandMap(value: unknown): value is Record<string, string | null> {
  return typeof value === 'object' && value !== null && Object.values(value).every((v) => v === null || typeof v === 'string');
}

describe('privacy cli discovery', function () {
  this.timeout(30000);

  const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  // The built files run in their own process: this one already holds the src copy of the package.
  const FIRST_EXPORTS = `
import { META_COMMAND } from '@spinajs/cli';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const dir = process.argv[1];
const out = {};
for (const f of readdirSync(dir).filter((x) => x.endsWith('.js'))) {
  const first = Object.values(await import(pathToFileURL(join(dir, f)).href))[0];
  out[f] = Reflect.getMetadata(META_COMMAND, first)?.nameAndArgs ?? null;
}
console.log(JSON.stringify(out));
`;

  it('adds lib/cli/commands of @spinajs/privacy to system.dirs.cli', () => {
    const dirs = privacyCli.system.dirs.cli;
    expect(dirs).to.have.length(2);
    for (const d of dirs) expect(d.split(/[\\/]/).slice(-5)).to.deep.equal(['@spinajs', 'privacy', 'lib', 'cli', 'commands']);
  });

  it('finds the six commands: the first export of every built file is a command', () => {
    const dir = join(PKG_ROOT, 'lib', 'cli', 'commands');
    expect(existsSync(dir)).to.equal(true);
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', FIRST_EXPORTS, dir], { cwd: PKG_ROOT, encoding: 'utf8' });
    const commands: unknown = JSON.parse(stdout.trim().split('\n').pop() ?? '{}');
    if (!isCommandMap(commands)) throw new Error(`unexpected output: ${stdout}`);
    expect(Object.values(commands).map((n) => String(n).split(' ')[0]).sort()).to.deep.equal(['privacy:erase', 'privacy:export', 'privacy:forget-audit', 'privacy:map', 'privacy:plan', 'privacy:retention']);
  });

  it('has the CLI start the ORM and the registry before the export, erase, forget-audit and retention commands', () => {
    for (const command of [PrivacyExportCommand, PrivacyEraseCommand, PrivacyForgetAuditCommand, PrivacyRetentionCommand]) {
      const meta: unknown = Reflect.getMetadata(META_COMMAND, command);
      expect(meta, command.name).to.have.property('dependencies').that.deep.eq([Orm, PersonalDataRegistry]);
    }
  });
});
