import 'mocha';
import { expect } from 'chai';

import shipped from '../src/config/configuration-db-source.js';
import CONFIGURATION_SCHEMA from '../src/schemas/configuration.db.source.schema.js';

describe('configuration-db-source shipped config', () => {
  it('holds the schema defaults of configuration_db_source', () => {
    const { connection, table } = CONFIGURATION_SCHEMA.properties;
    expect(shipped).to.deep.equal({ configuration_db_source: { connection: connection.default, table: table.default } });
    expect(shipped.configuration_db_source).to.deep.equal({ connection: 'default', table: 'configuration' });
  });
});
