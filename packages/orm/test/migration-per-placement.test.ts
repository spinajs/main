import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { ClassInfo } from '@spinajs/di';
import { Migration } from '../src/decorators.js';
import { extractMigrationDescriptor } from '../src/descriptor.js';
import type { OrmDriver } from '../src/driver.js';
import { OrmException } from '../src/exceptions.js';
import { OrmMigration } from '../src/interfaces.js';
import { MigrationRunner } from '../src/migration-runner.js';

@Migration('pp-main')
class PpShared_2026_01_01_00_00_00 extends OrmMigration {
  public up(): Promise<void> {
    return Promise.resolve();
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

@Migration('pp-main', { PerPlacement: true })
class PpPlaced_2026_01_02_00_00_00 extends OrmMigration {
  public up(): Promise<void> {
    return Promise.resolve();
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

@Migration('pp-other', { PerPlacement: true })
class PpOtherPlaced_2026_01_03_00_00_00 extends OrmMigration {
  public up(): Promise<void> {
    return Promise.resolve();
  }

  public down(): Promise<void> {
    return Promise.resolve();
  }
}

const driver = (name: string): OrmDriver => ({ Options: { Name: name, Driver: 'fake' } }) as unknown as OrmDriver;
const info = (type: new () => OrmMigration): ClassInfo<OrmMigration> => ({ name: type.name, file: `${type.name}.registered`, type });

class Probe extends MigrationRunner {
  public planned(connection?: string, placement?: string): Array<[string, string[]]> {
    return this.plan(undefined, connection, true, placement).map(([d, units]) => [d.Options.Name, units.map((u) => u.name)]);
  }
}

function probe(): Probe {
  return new Probe({
    Migrations: [info(PpShared_2026_01_01_00_00_00), info(PpPlaced_2026_01_02_00_00_00), info(PpOtherPlaced_2026_01_03_00_00_00)],
    Connections: new Map([
      ['pp-main', driver('pp-main')],
      ['pp-other', driver('pp-other')],
      ['pp-main#t_acme', driver('pp-main#t_acme')],
    ]),
  });
}

describe('PerPlacement migrations', () => {
  // @Migration registers in the root container at import, and migration.test.ts counts what is registered there.
  after(() => {
    for (const type of [PpShared_2026_01_01_00_00_00, PpPlaced_2026_01_02_00_00_00, PpOtherPlaced_2026_01_03_00_00_00]) DI.unregister(type);
  });

  it('records the marker on the migration', () => {
    expect(extractMigrationDescriptor(PpPlaced_2026_01_02_00_00_00)?.PerPlacement).to.equal(true);
    expect(extractMigrationDescriptor(PpShared_2026_01_01_00_00_00)?.PerPlacement).to.equal(undefined);
  });

  it('are left out of a run on their connection', () => {
    expect(probe().planned()).to.deep.equal([['pp-main', ['PpShared_2026_01_01_00_00_00']]]);
    expect(probe().planned('pp-main')).to.deep.equal([['pp-main', ['PpShared_2026_01_01_00_00_00']]]);
    expect(probe().planned('pp-other')).to.deep.equal([]);
  });

  it('are the only ones of a placement run, applied on the placement connection', () => {
    expect(probe().planned('pp-main', 'pp-main#t_acme')).to.deep.equal([['pp-main#t_acme', ['PpPlaced_2026_01_02_00_00_00']]]);
  });

  it('resolve() of a migration the named connection does not run names that connection', async () => {
    let error: unknown;
    try {
      await probe().resolve('PpShared_2026_01_01_00_00_00', 'rolled-back', { connection: 'pp-main', placement: 'pp-main#t_acme' });
    } catch (err) {
      error = err;
    }
    expect(error).to.be.instanceOf(OrmException);
    expect(String((error as Error).message)).to.contain('does not run on pp-main#t_acme');
  });

  it('need the base connection and a registered placement connection', () => {
    expect(() => probe().planned(undefined, 'pp-main#t_acme')).to.throw(OrmException, 'pass `connection` with `placement`');
    expect(() => probe().planned('pp-main', 'pp-main#nobody')).to.throw(OrmException, 'Placement connection pp-main#nobody is not registered');
  });
});
