import { expect } from 'chai';
import { sessionHandleOf, storageKeyOf } from '../src/index.js';
import { externalKeyOf } from '../src/session-ids.js';

// Fixed vectors: these values are the stored session keys, a change would sign everybody out.
describe('session storage key vectors', () => {
  it('storageKeyOf is the SHA-256 hex of the raw id', () => {
    expect(storageKeyOf('raw-id-1')).to.eq('69a41fdd15956170de13e94bcc1b54434eb1c4679009140df38c8fb965957c01');
    expect(storageKeyOf('zażółć')).to.eq('7eefe5e3046c86cec19ce1215e0a04724124d948468005a1ebc4adf2643bea13');
  });

  it('sessionHandleOf is domain separated from the storage key', () => {
    expect(sessionHandleOf(storageKeyOf('raw-id-1'))).to.eq('c3d8ae5f3a9d64069317ec65240aece0652f21a574e103284d721f7cfe0f0948');
  });

  it('externalKeyOf joins the provider and the IdP session id with a NUL', () => {
    expect(externalKeyOf('oidc-acme', 'idp-sid-1')).to.eq('ad9f8cae100443cb9720cebf364543d320757b4bd2759f8dcbf6db4102be1cef');
  });
});
