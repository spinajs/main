import { expect } from 'chai';
import 'mocha';
import type { OrmDriver, OrmMigration } from '@spinajs/orm';
import { AuditArchiveTableMigration, AuditDataSubjectIndexMigration, AuditTrailTableMigration } from '../src/index.js';
import { TestDb } from './support/db.js';

class BillingTrailMigration extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_billing';
  }
}

class BillingDataSubjectMigration extends AuditDataSubjectIndexMigration {
  protected override table(): string {
    return 'audit_billing';
  }
}

class ShippedArchiveMigration extends AuditArchiveTableMigration {
  protected override table(): string {
    return 'audit_shipped';
  }
}

// What docs/audit/06-shipping.md gives for an archive created before AuditArchiveTableMigration made the index.
class ShippedArchiveDataSubjectMigration extends AuditDataSubjectIndexMigration {
  protected override table(): string {
    return 'audit_shipped';
  }
}

async function indexColumns(driver: OrmDriver, table: string, name: string): Promise<string[] | undefined> {
  if (driver.supportedFeatures().tableIndexes !== true) throw new Error(`driver ${driver.Options.Name} cannot list indexes`);
  return (await driver.schema().tableIndexes(table)).find((i) => i.name === name)?.columns;
}

describe('audit-orm migrations: the subject type feed index', function () {
  this.timeout(60000);
  let db: TestDb;

  before(async () => {
    db = await TestDb.open();
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of TestDb.dialects()) {
    describe(dialect, () => {
      const driver = () => db.driver(dialect);
      const cases: readonly [string, () => OrmMigration, string, string[]][] = [
        ['a trail table', () => new AuditTrailTableMigration(), 'audit_event', ['subject_type', 'seq']],
        ['a trail table of a subclass', () => new BillingTrailMigration(), 'audit_billing', ['subject_type', 'seq']],
        ['an archive table', () => new ShippedArchiveMigration(), 'audit_shipped', ['source', 'subject_type', 'seq']],
      ];

      before(function () {
        if (!db.has(dialect)) this.skip();
      });

      for (const [what, migration, table, columns] of cases) {
        it(`gives ${what} ${table}_type_seq, and survives up, down and up`, async () => {
          await migration().down(driver());
          await migration().up(driver());
          expect(await indexColumns(driver(), table, `${table}_type_seq`)).to.deep.eq(columns);

          await migration().down(driver());
          await migration().up(driver());
          expect(await indexColumns(driver(), table, `${table}_type_seq`)).to.deep.eq(columns);
          await migration().down(driver());
        });
      }

      it('adds <table>_data_subject to an existing trail table, and drops only that index', async () => {
        const trail = new BillingTrailMigration();
        const index = new BillingDataSubjectMigration();
        await trail.down(driver());
        await trail.up(driver());
        await index.up(driver());
        expect(await indexColumns(driver(), 'audit_billing', 'audit_billing_data_subject')).to.deep.eq(['data_subject', 'seq']);

        await index.down(driver());
        expect(await indexColumns(driver(), 'audit_billing', 'audit_billing_data_subject')).to.eq(undefined);
        expect(await indexColumns(driver(), 'audit_billing', 'audit_billing_type_seq')).to.deep.eq(['subject_type', 'seq']);
        await trail.down(driver());
      });

      it('gives a new archive table <table>_data_subject; the index migration of an existing archive then adds nothing', async () => {
        const archive = new ShippedArchiveMigration();
        const index = new ShippedArchiveDataSubjectMigration();
        await archive.down(driver());
        await archive.up(driver());
        expect(await indexColumns(driver(), 'audit_shipped', 'audit_shipped_data_subject')).to.deep.eq(['data_subject', 'seq']);

        await index.up(driver());
        expect(await indexColumns(driver(), 'audit_shipped', 'audit_shipped_data_subject')).to.deep.eq(['data_subject', 'seq']);
        await archive.down(driver());
      });
    });
  }
});
