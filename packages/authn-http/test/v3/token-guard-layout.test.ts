import 'mocha';
import { expect } from 'chai';
import { CONTROLLED_DESCRIPTOR_SYMBOL } from '@spinajs/http';
import type { IControllerDescriptor } from '@spinajs/http';

import { AuthnTokensController } from '../../src/v3/controllers/AuthnTokensController.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '../../src/v3/index.js';

describe('AuthnTokensController', () => {
  // Stored on the prototype: the Controller() decorator writes to target.prototype.
  const { Policies, Routes } = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, AuthnTokensController.prototype) as IControllerDescriptor;

  it('each route has Authenticated, NoTokenAuthPolicy and NoImpersonationPolicy in one policy group, not in two that are ORed', () => {
    expect(Policies, 'a group of the controller').to.deep.eq([]);
    expect(Routes).to.not.be.empty;
    for (const [name, route] of Routes) {
      expect(route.Policies, `route ${String(name)}: one group`).to.have.length(1);
      expect(
        route.Policies[0].map((p) => p.Type),
        `route ${String(name)}`,
      ).to.have.members([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]);
    }
  });
});
