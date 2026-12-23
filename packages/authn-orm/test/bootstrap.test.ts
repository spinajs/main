import 'mocha';
import { expect } from 'chai';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { Bootstrapper, DI } from '@spinajs/di';

import { AuthnOrmConfigBootstrapper } from '../src/index.js';

describe('AuthnOrmConfigBootstrapper', () => {
  it('is a registered Bootstrapper that registers the authn schema', () => {
    expect(DI.getRegisteredTypes(Bootstrapper)).to.include(AuthnOrmConfigBootstrapper);

    const child = DI.RootContainer.child();
    new AuthnOrmConfigBootstrapper().bootstrap();
    expect(child.getRegisteredTypes('__configurationSchema__')).to.include(AUTHN_CONFIGURATION_SCHEMA);
  });
});
