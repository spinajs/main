import 'mocha';
import { expect } from 'chai';
import { tmpdir } from 'os';
import { IOFail } from '@spinajs/exceptions';

import './common.js';
import { FakeS3, fakeProvider } from './fake-s3.js';

describe('fs s3 errors of HeadObject (no server)', () => {
  let s3: FakeS3;

  beforeEach(() => {
    s3 = new FakeS3();
  });

  const failure = (call: Promise<unknown>) => call.then(
    () => expect.fail('the call resolved'),
    (err: unknown) => err,
  );

  for (const method of ['stat', 'hash', 'metadata', 'getMetadata'] as const) {
    it(`${method}() rejects with IOFail for a missing key and keeps the S3 error inside`, async () => {
      const err = await failure(fakeProvider(s3, tmpdir(), 'files')[method]('missing.txt'));

      expect(err).to.be.instanceOf(IOFail);
      expect(err).to.have.property('message').that.includes('missing.txt');
      expect(err).to.have.nested.property('inner.name', 'NotFound');
    });
  }

  it('passes on any other error as it is', async () => {
    const denied = Object.assign(new Error('denied'), { name: 'AccessDenied' });
    s3.send = () => Promise.reject(denied);

    expect(await failure(fakeProvider(s3, tmpdir(), 'files').stat('a.txt'))).to.equal(denied);
  });
});
