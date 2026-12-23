import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';

import { AuthnOrmConfigBootstrapper } from '../src/index.js';
import { registeredSchemasAfter } from './support/registered-schemas.js';

describe('AuthnOrmConfigBootstrapper', () => {
  it('registers the authn schema', () => {
    expect(registeredSchemasAfter(() => new AuthnOrmConfigBootstrapper().bootstrap())).to.include(AUTHN_CONFIGURATION_SCHEMA);
  });
});
