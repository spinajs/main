import 'mocha';
import { expect } from 'chai';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { inspect } from 'util';
import { fsNative } from '@spinajs/fs';

import { fsS3 } from './../src/index.js';
import { newProvider, quiet, writeAll } from './backends.js';

const CONTENT = 'made-up-content';
const HEX = Buffer.from(CONTENT).toString('hex').replace(/(..)(?=.)/g, '$1 ');

interface HttpRequest {
  method: string;
  query?: Record<string, unknown>;
}

const xml = (root: string) => `<${root}><UploadId>upload-1</UploadId><ETag>"etag"</ETag></${root}>`;

/** What S3 sends back for the requests of these tests; the stream already holds the bytes, as that of a socket does. */
function answer({ method, query = {} }: HttpRequest): PassThrough {
  const body = new PassThrough();
  if (method === 'GET') return body.end(CONTENT);
  if (method === 'POST') return body.end(xml('uploads' in query ? 'InitiateMultipartUploadResult' : 'CompleteMultipartUploadResult'));
  return body.end();
}

describe('fsS3 log of AWS requests', () => {
  let sandbox: string;
  let s3: fsS3;
  let entries: string[];
  let refuse: boolean;

  const expectNoContent = (command: string) => {
    const log = entries.join('\n');
    expect(log).to.include(`'${command}'`);
    expect(log).to.include("Key: 'dir/a.txt'");
    expect(log).to.not.include(CONTENT);
    expect(log).to.not.include(HEX);
  };

  beforeEach(async () => {
    sandbox = mkdtempSync(join(tmpdir(), 'fs-s3-log-'));
    entries = [];
    refuse = false;

    const temp = new fsNative({ name: 'temp', basePath: sandbox });
    Object.defineProperty(temp, 'Logger', { value: quiet });

    s3 = newProvider({ name: 'media', bucket: 'acme-media' });
    // every level of the logger records its arguments
    Object.defineProperty(s3, 'Logger', { value: new Proxy({}, { get: () => (...args: unknown[]) => entries.push(inspect(args, { depth: Infinity, maxArrayLength: null })) }) });
    Object.defineProperty(s3, 'TempFs', { value: temp });
    Object.defineProperty(s3, 'FileInfo', { value: { getInfo: () => Promise.resolve({}) } });
    Object.defineProperty(s3, 'AwsConfig', {
      value: {
        region: 'us-east-1',
        credentials: { accessKeyId: 'unit', secretAccessKey: 'unit' },
        maxAttempts: 1,
        requestHandler: {
          handle: (request: HttpRequest) =>
            Promise.resolve({ response: { statusCode: refuse ? 403 : 200, headers: { etag: '"etag"' }, body: answer(request) } }),
        },
      },
    });
    await s3.resolve();
  });

  afterEach(async () => {
    await s3.dispose();
    rmSync(sandbox, { recursive: true, force: true });
  });

  it('leaves out the content of write()', async () => {
    await s3.write('dir/a.txt', CONTENT);
    expectNoContent('PutObjectCommand');
  });

  it('leaves out the content of a refused write()', async () => {
    refuse = true;
    await s3.write('dir/a.txt', CONTENT).then(
      () => expect.fail('the write was accepted'),
      () => undefined,
    );
    expectNoContent('PutObjectCommand');
  });

  it('leaves out the parts of a multipart upload', async () => {
    await s3.write('dir/a.txt', Buffer.alloc(6 * 1024 * 1024, CONTENT));
    expectNoContent('UploadPartCommand');
  });

  it('leaves out the content of writeStream() and upload()', async () => {
    await writeAll(s3, 'dir/a.txt', Buffer.from(CONTENT));
    expectNoContent('PutObjectCommand');

    entries.length = 0;
    const source = join(sandbox, 'source.txt');
    writeFileSync(source, CONTENT);
    await s3.upload(source, 'dir/a.txt');
    expectNoContent('PutObjectCommand');
  });

  it('leaves out the content of read()', async () => {
    expect(await s3.read('dir/a.txt', 'utf8')).to.equal(CONTENT);
    expectNoContent('GetObjectCommand');
  });
});
