import 'mocha';
import { expect } from 'chai';
import { useTestApp } from '@spinajs/testing';
import { sha256 } from '@spinajs/util/crypto';

import { AccessTokenGenerationProvider } from '../src/generation.js';
import { SecureRandomTokenProvider } from '../src/generator.js';
import '../src/index.js';

describe('SecureRandomTokenProvider', () => {
  const app = useTestApp({ config: {} });
  const provider = () => app().resolve(AccessTokenGenerationProvider);

  it('generates prefixed base64url token with matching sha256 hash', async () => {
    const p = await provider();
    const t = await p.generate();

    expect(p).to.be.instanceOf(SecureRandomTokenProvider);
    expect(t.Plaintext).to.match(/^spt_[A-Za-z0-9_-]{43}$/);
    expect(t.Hash).to.equal(sha256(t.Plaintext));
  });

  it('hashes to fixed SHA-256 hex vectors (the stored token hash)', async () => {
    const p = await provider();
    expect(p.hash('spt_abc')).to.equal('a2f2121ea64687cfced4dfa9cdd14c61acf4ed17d3679caa000c647e4297faf3');
    expect(p.hash('zażółć')).to.equal('7eefe5e3046c86cec19ce1215e0a04724124d948468005a1ebc4adf2643bea13');
  });

  it('generates unique tokens', async () => {
    const p = await provider();
    expect((await p.generate()).Plaintext).to.not.equal((await p.generate()).Plaintext);
  });
});
