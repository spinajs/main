import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';

import { PlacementMigrations } from '../src/index.js';

describe('placement migrations', () => {
  it('has no PlacementMigrations unless a package registers one', () => {
    expect(DI.RootContainer.hasRegistered(PlacementMigrations)).to.eq(false);
  });
});
