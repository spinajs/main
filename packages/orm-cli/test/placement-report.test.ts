import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import '@spinajs/orm-sqlite';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { Class, DI } from '@spinajs/di';
import { Migration, Orm, OrmDriver, OrmMigration, PlacementMigrations } from '@spinajs/orm';
import type { IPlacementMigrationReport } from '@spinajs/orm';

import { MigrateUpCommand, describePlacements } from '../src/cli/MigrateUp.js';

describe('migrate-up: the report of the placements', () => {
  it('names every placement with what ran, and fails on one that failed', () => {
    const report = describePlacements({
      outcomes: [
        { placement: 'acme', status: 'migrated', executed: ['Docs_2026_12_01_00_00_01', 'Tags_2026_12_02_00_00_00'] },
        { placement: 'globex', status: 'current', executed: [] },
        { placement: 'initech', status: 'failed', executed: [], error: 'relation "docs" already exists' },
      ],
    });
    expect(report.failed).to.eq(true);
    expect(report.lines).to.deep.eq(['Placement acme: migrated ( Docs_2026_12_01_00_00_01, Tags_2026_12_02_00_00_00 )', 'Placement globex: current', 'Placement initech: FAILED - relation "docs" already exists']);
  });

  it('fails a run that stopped before any placement, and passes an empty one', () => {
    expect(describePlacements({ outcomes: [], aborted: 'tenancy-orm: tenant "t9" has unreadable placement (an array)' })).to.deep.eq({ failed: true, lines: ['Placements were not migrated: tenancy-orm: tenant "t9" has unreadable placement (an array)'] });
    expect(describePlacements({ outcomes: [] })).to.deep.eq({ failed: false, lines: ['No placement to migrate'] });
  });
});

class RequestedPlacements extends PlacementMigrations {
  public static ran = 0;

  public static report: IPlacementMigrationReport = { outcomes: [] };

  public requested(): boolean {
    return true;
  }

  public run(): Promise<IPlacementMigrationReport> {
    RequestedPlacements.ran++;
    return Promise.resolve(RequestedPlacements.report);
  }
}

class PlacementsOnly extends MigrateUpCommand {
  public placementsAlone(placements: PlacementMigrations): Promise<IPlacementMigrationReport | void> {
    return this.migratePlacements(placements);
  }
}

describe('migrate-up with placements requested', () => {
  const originalExitCode = process.exitCode;

  before(() => {
    DI.register(RequestedPlacements).as(PlacementMigrations);
  });

  after(() => {
    DI.unregister(RequestedPlacements);
    DI.clearCache();
    process.exitCode = originalExitCode;
  });

  beforeEach(() => {
    process.exitCode = 0;
    RequestedPlacements.ran = 0;
  });

  // No database is configured here: a run that got past the refusal would fail on resolving the migrator.
  for (const options of [{ fake: true }, { name: 'Docs_2026_12_01_00_00_01' }, { connection: 'default' }]) {
    it(`refuses ${JSON.stringify(options)} before the shared run, migrates no placement and exits 1`, async () => {
      const cmd = await DI.resolve(MigrateUpCommand);
      expect(await cmd.execute(options)).to.deep.eq({ applied: [] });
      expect(process.exitCode).to.eq(1);
      expect(RequestedPlacements.ran).to.eq(0);
    });
  }

  it('exits 1 when a placement failed, and leaves the exit code alone when none did; resolves with the report', async () => {
    const cmd = await DI.resolve(PlacementsOnly);
    RequestedPlacements.report = { outcomes: [{ placement: 'acme', status: 'current', executed: [] }] };
    expect(await cmd.placementsAlone(new RequestedPlacements())).to.eq(RequestedPlacements.report);
    expect(process.exitCode).to.eq(0);

    RequestedPlacements.report = { outcomes: [{ placement: 'acme', status: 'failed', executed: [], error: 'boom' }] };
    expect(await cmd.placementsAlone(new RequestedPlacements())).to.eq(RequestedPlacements.report);
    expect(process.exitCode).to.eq(1);
  });
});

const SHARED_CONNECTION = 'orm-cli-placement-result';

class SharedConnectionConf extends FrameworkConfiguration {
  // The file sources would load every installed @spinajs package's config.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): IConfigLike {
    return {
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
      db: {
        Connections: [{ Driver: 'orm-driver-sqlite', Filename: ':memory:', Name: SHARED_CONNECTION, Migration: { Table: 'orm_cli_placement_result_migrations' } }],
      },
    };
  }
}

describe('migrate-up with placements requested, run in-process', function () {
  this.timeout(20000);

  const originalExitCode = process.exitCode;
  let sharedMigration: Class<OrmMigration>;

  before(() => {
    DI.clearCache();

    @Migration(SHARED_CONNECTION)
    class OrmCliPlacementResult_2021_10_02_00_00_00 extends OrmMigration {
      public async up(connection: OrmDriver): Promise<void> {
        await connection.schema().createTable('orm_cli_placement_result', (table) => {
          table.int('Id').primaryKey();
        });
      }

      public async down(connection: OrmDriver): Promise<void> {
        await connection.schema().dropTable('orm_cli_placement_result');
      }
    }

    sharedMigration = OrmCliPlacementResult_2021_10_02_00_00_00;
    DI.register(SharedConnectionConf).as(Configuration);
    DI.register(RequestedPlacements).as(PlacementMigrations);
  });

  after(async () => {
    try {
      await DI.get(Orm)?.dispose();
    } finally {
      DI.unregister(RequestedPlacements);
      DI.unregister(SharedConnectionConf);
      DI.unregister(sharedMigration);
      DI.clearCache();
      process.exitCode = originalExitCode;
    }
  });

  beforeEach(() => {
    process.exitCode = 0;
    RequestedPlacements.ran = 0;
  });

  // The tests run in order on one database.
  it('resolves --dry-run with nothing applied and migrates no placement', async () => {
    const cmd = await DI.resolve(MigrateUpCommand);
    expect(await cmd.execute({ dryRun: true })).to.deep.eq({ applied: [] });
    expect(RequestedPlacements.ran).to.eq(0);
  });

  it("resolves with the shared run in applied and the placements' report next to it", async () => {
    RequestedPlacements.report = { outcomes: [{ placement: 'acme', status: 'migrated', executed: ['Docs_2026_12_01_00_00_01'] }] };

    const result = await (await DI.resolve(MigrateUpCommand)).execute({});

    expect(result?.applied.map((m) => m.constructor.name)).to.deep.eq(['OrmCliPlacementResult_2021_10_02_00_00_00']);
    expect(result?.tableCheckError).to.eq(undefined);
    expect(result?.placements).to.eq(RequestedPlacements.report);
    expect(RequestedPlacements.ran).to.eq(1);
    expect(process.exitCode).to.eq(0);
  });
});
