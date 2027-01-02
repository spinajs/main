import 'mocha';
import { expect } from 'chai';
import { CONTROLLED_DESCRIPTOR_SYMBOL } from '@spinajs/http';
import type { IControllerDescriptor } from '@spinajs/http';

import { AuthnTokensController } from '../../src/v3/controllers/AuthnTokensController.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '../../src/v3/index.js';

describe('AuthnTokensController: the guards sit in one mandatory group, on every /user/tokens route', () => {
  // Stored on the prototype: the Controller() decorator writes to target.prototype.
  const descriptor = (): IControllerDescriptor => Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, AuthnTokensController.prototype);

  it('the controller scope holds no policy, so the group of each route is mandatory', () => {
    expect(descriptor().Policies).to.deep.eq([]);
  });

  it('serves list, create, revoke, rotate, update and the revocation by plaintext, and nothing that widens a token', () => {
    expect([...descriptor().Routes.keys()].sort()).to.deep.eq(['create', 'list', 'revoke', 'revokeByPlaintext', 'rotate', 'update']);
  });

  it('the revocation by plaintext has no policy: it needs no session, no principal and no fresh authentication', () => {
    expect(descriptor().Routes.get('revokeByPlaintext')!.Policies).to.deep.eq([]);
  });

  it('each other route carries exactly one group with Authenticated, NoTokenAuthPolicy and NoImpersonationPolicy together', () => {
    for (const [name, route] of descriptor().Routes) {
      if (name === 'revokeByPlaintext') continue;
      // A second @Policy() on the route would be ORed with this group and make each member optional.
      expect(route.Policies, `route ${String(name)}: one group`).to.have.length(1);
      expect(
        route.Policies[0].map((p) => p.Type),
        `route ${String(name)}`,
      ).to.have.members([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy]);
    }
  });
});
