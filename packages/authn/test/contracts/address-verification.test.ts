import { expect } from 'chai';
import 'mocha';

import * as index from '../../src/contracts/index.js';
import { classMembers, shapeOf } from './source-shape.js';

describe('3.0 contracts: AddressVerificationService', () => {
  it('is a service with the three required methods, exported from the contracts', () => {
    expect(index.AddressVerificationService).to.be.a('function');
    expect(shapeOf(classMembers('address-verification.ts'))).to.deep.eq({
      AddressVerificationService: {
        base: 'Service',
        members: [
          { name: 'requestVerification', modifiers: ['abstract'], optional: false, params: ['id', 'ctx'] },
          { name: 'requestAddressChange', modifiers: ['abstract'], optional: false, params: ['id', 'ctx'] },
          { name: 'redeemVerification', modifiers: ['abstract'], optional: false, params: ['secret', 'ctx'] },
        ],
      },
    });
  });
});
