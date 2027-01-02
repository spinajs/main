import 'mocha';
import { expect } from 'chai';
import { fileURLToPath } from 'node:url';
import { installContractTesting, manifestOfFragments } from '@spinajs/testing';

const FRAGMENT = fileURLToPath(new URL('../lib/manifest.fragment.json', import.meta.url));

describe('contract testing coverage', () => {
  it('checks the 6 list routes, the ones with a derived response schema', async () => {
    const handle = await installContractTesting({ manifest: await manifestOfFragments([FRAGMENT]) });
    expect(handle.checkedRoutes).to.equal(6);
  });
});
