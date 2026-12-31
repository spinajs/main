import 'mocha';
import { expect } from 'chai';
import { fileURLToPath } from 'node:url';
import { installContractTesting, manifestOfFragments } from '@spinajs/testing';

const FRAGMENT = fileURLToPath(new URL('../lib/manifest.fragment.json', import.meta.url));

describe('contract testing coverage', () => {
  it('checks the 19 routes that answer data; the others answer { ok: true } or, GET /user/teams, a type the compiler cannot derive', async () => {
    const handle = await installContractTesting({ manifest: await manifestOfFragments([FRAGMENT]) });
    expect(handle.checkedRoutes).to.equal(19);
  });
});
