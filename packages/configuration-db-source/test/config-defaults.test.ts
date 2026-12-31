import 'mocha';
import { expect } from 'chai';

import CONFIGURATION_SCHEMA from '../src/schemas/configuration.db.source.schema.js';

describe('configuration-db-source configuration schema', () => {
  it('defaults to the configuration table of the default connection', () => {
    const { connection, table } = CONFIGURATION_SCHEMA.properties;
    expect({ connection: connection.default, table: table.default }).to.deep.equal({ connection: 'default', table: 'configuration' });
  });
});
