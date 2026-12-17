import 'mocha';
import { expect } from 'chai';
import '@spinajs/log';
import { DI } from '@spinajs/di';
import { PlacementMigrations } from '@spinajs/orm';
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
