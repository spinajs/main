import { expect } from 'chai';
import 'mocha';
import { batchSignature } from '../src/queue/signing.js';

describe('audit batch signature', () => {
  it('keeps its encoding: HMAC-SHA256, base64url, of the canonical JSON of the batch', () => {
    const secret = '0123456789abcdef0123456789abcdef';
    expect(batchSignature(secret, 'orders', 'app', [{ id: 'e1', n: 1 }])).to.eq('pYbzfXaXCldPrVp_88Jc6bFrUW_7qq5-LrvYsS8nCLM');
    expect(batchSignature(secret.toUpperCase(), 'orders', 'app', [{ id: 'e1', n: 1 }])).to.not.eq('pYbzfXaXCldPrVp_88Jc6bFrUW_7qq5-LrvYsS8nCLM');
  });
});
