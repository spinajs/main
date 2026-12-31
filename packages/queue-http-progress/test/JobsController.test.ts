import 'mocha';
import { expect } from 'chai';
import { ACCESS_DESCRIPTOR } from '@spinajs/authz-http';

import { JobsController } from '../src/controllers/JobsControllers.js';

describe('JobsController', () => {
  it('guards getStatus with job:read in the root domain', () => {
    const descriptor = Reflect.getMetadata(ACCESS_DESCRIPTOR, JobsController.prototype);
    expect(descriptor.Access.get('getStatus').permissions).to.deep.equal(['job:read']);
  });
});
