import { expect } from 'chai';
import 'mocha';

import * as index from '../../src/contracts/index.js';
import { classMembers, shapeOf } from './source-shape.js';

describe('3.0 contracts: EmailCodeService', () => {
  it('is a service with the two required methods, exported from the contracts', () => {
    expect(index.EmailCodeService).to.be.a('function');
    expect(shapeOf(classMembers('email-code.ts'))).to.deep.eq({
      EmailCodeService: {
        base: 'Service',
        members: [
          { name: 'requestCode', modifiers: ['abstract'], optional: false, params: ['login', 'ctx'] },
          { name: 'challengeCode', modifiers: ['abstract'], optional: false, params: ['id', 'ctx'] },
        ],
      },
    });
  });
});
