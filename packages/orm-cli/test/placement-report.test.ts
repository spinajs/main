import 'mocha';
import { expect } from 'chai';

import { describePlacements } from '../src/cli/MigrateUp.js';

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
