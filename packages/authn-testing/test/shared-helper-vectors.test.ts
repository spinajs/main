import { expect } from 'chai';
import { contentDigest, fakeHash, fakeVerify, sha256b64, signCompactJws, thumbprint } from '../src/index.js';
import { encodeB64url, sha256 } from '@spinajs/util/crypto';

// Fixed vectors: the kit's hashes and encodings are compared by the suites that use it.
describe('kit hashing and encoding vectors', () => {
  it('sha256 hashes strings as UTF-8 and bytes as they are', () => {
    expect(sha256('abc')).to.eq('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256(new Uint8Array([0, 255, 16]))).to.eq('2da45f2cd1f9c8e69a67abf7a6b26c282533d0a7686787a9533265418680d4d2');
  });

  it('b64url is unpadded base64url of a UTF-8 string or bytes', () => {
    expect(encodeB64url('zażółć')).to.eq('emHFvMOzxYLEhw');
    expect(encodeB64url(new Uint8Array([251, 255, 254]))).to.eq('-__-');
  });

  it('sha256b64, thumbprint and contentDigest', () => {
    expect(sha256b64(new Uint8Array([1, 2, 3]))).to.eq('A5BYxvLAy0ksUzsKTRTvd8wPeKvMztUofYShogEc+4E=');
    expect(thumbprint({ kty: 'OKP', crv: 'Ed25519', x: 'abcdEF12' })).to.eq('UQYtVzyPfV9ftRffKhWTupE8ikt5L5xoxVf56EQKp3A');
    expect(thumbprint({ kty: 'EC', crv: 'P-256', x: 'xx1', y: 'yy2' })).to.eq('hskBfZmu7VXmazLvAGNxH6b613-hhlXeEBVl8HIjVds');
    expect(contentDigest(new Uint8Array([104, 105]))).to.eq('sha-256=:j0NDRmSPa5bfid2pAcUXaxCm2Dlh3TwayItZstwyeqQ=:');
  });

  it('the fake password hash and its check', () => {
    expect(fakeHash('hunter2')).to.eq('fake$f52fbd32b2b3b86ff88ef6c490628285f482af15ddcb29541f94bcf526a3f6c7');
    expect(fakeVerify(fakeHash('hunter2'), 'hunter2')).to.eq(true);
    expect(fakeVerify(fakeHash('hunter2'), 'hunter3')).to.eq(false);
  });

  it('signCompactJws signs HS256 with the given key', () => {
    expect(signCompactJws({ alg: 'HS256' }, { sub: 'u1' }, { hmacKey: new Uint8Array([1, 2, 3, 4]) })).to.eq(
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1MSJ9.GhCRfT_996f8gnlaMcBpuiBZoep21BRGj0tfMvGVQ-E',
    );
  });
});
