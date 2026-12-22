import 'mocha';
import { expect } from 'chai';

import { pepperInput } from '../src/pepper.js';

describe('pepperInput vectors', () => {
  it('keeps its fixed outputs', () => {
    expect(pepperInput('correct horse', 'pepper-secret').toString('hex')).to.eq('ca9d434cde202d7910613499a685efe3abafe89ce6b68db8be05303b411212a9');
    expect(pepperInput('pässwörd-✓', 'séçret').toString('hex')).to.eq('e3aad27fb680b830ddbdd02c1f2f796cf5fb3bc826bce626fae586740e6d8258');
    expect(pepperInput('', 's').toString('hex')).to.eq('64eca07cce67929c357d63d0a4aec207e774800403298914fc04e88ce02ac49f');
  });
});
