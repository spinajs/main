import 'mocha';
import { expect } from 'chai';
import { createHash } from 'crypto';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { IOFail } from '@spinajs/exceptions';
import { fs, fsNative, fsWrapper } from '@spinajs/fs';

import './common.js';
import { fsS3 } from './../src/index.js';
import { quiet } from './backends.js';

interface StoredObject {
  body: Buffer;
  etag: string;
  modified: Date;
}

/** The buckets of one S3 endpoint, for the commands copy and move send. */
class FakeS3 {
  public readonly buckets = new Map<string, Map<string, StoredObject>>();
  public readonly sent: string[] = [];
  /** AWS and MinIO refuse a CopyObject onto itself; some S3-compatible stores accept it. */
  public acceptsSelfCopy = false;

  public keys(bucket: string): string[] {
    return [...(this.buckets.get(bucket)?.keys() ?? [])];
  }

  public put(bucket: string, key: string, body: Buffer): void {
    const objects = this.buckets.get(bucket) ?? new Map<string, StoredObject>();
    this.buckets.set(bucket, objects);
    objects.set(key, { body, etag: `"${createHash('md5').update(body).digest('hex')}"`, modified: new Date(Math.floor(Date.now() / 1000) * 1000) });
  }

  public async send(command: unknown): Promise<unknown> {
    this.sent.push((command as object).constructor.name);
    if (command instanceof GetObjectCommand) {
      return { Body: Readable.from([this.object(command.input.Bucket, command.input.Key).body]) };
    }
    if (command instanceof HeadObjectCommand) {
      const o = this.object(command.input.Bucket, command.input.Key, 'NotFound');
      return { ETag: o.etag, LastModified: o.modified, ContentLength: o.body.length, Metadata: {} };
    }
    if (command instanceof PutObjectCommand) {
      const chunks: Buffer[] = [];
      for await (const chunk of Readable.from([command.input.Body as Uint8Array])) chunks.push(Buffer.from(chunk as Uint8Array));
      this.put(command.input.Bucket!, command.input.Key!, Buffer.concat(chunks));
      return {};
    }
    if (command instanceof CopyObjectCommand) {
      const [bucket, ...key] = command.input.CopySource!.split('/');
      const source = key.map(decodeURIComponent).join('/');
      if (bucket === command.input.Bucket && source === command.input.Key && !this.acceptsSelfCopy) {
        throw Object.assign(new Error('This copy request is illegal because it is trying to copy an object to itself'), { name: 'InvalidRequest' });
      }
      this.put(command.input.Bucket!, command.input.Key!, this.object(bucket, source).body);
      return {};
    }
    if (command instanceof DeleteObjectCommand) {
      this.buckets.get(command.input.Bucket!)?.delete(command.input.Key!);
      return {};
    }
    throw new Error(`FakeS3 does not answer ${(command as object).constructor.name}`);
  }

  private object(bucket: string | undefined, key: string | undefined, missing = 'NoSuchKey'): StoredObject {
    const o = this.buckets.get(bucket ?? '')?.get(key ?? '');
    if (!o) throw Object.assign(new Error(missing), { name: missing });
    return o;
  }
}

/** Keeps the paths it is given, as fsReadOnly and fsTemp do. */
class PassThroughFs extends fsWrapper {
  constructor(backend: fs) {
    super({ name: 'wrapped', provider: 'backend', service: 'PassThroughFs' });
    this.Provider = backend;
  }
}

describe('fs s3 copy and move onto the same object (no server)', function () {
  this.timeout(5000);

  let sandbox: string;
  let s3: FakeS3;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-s3-same-'));
    s3 = new FakeS3();
    s3.put('files', 'a.txt', Buffer.from('only copy'));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  function provider(name: string, bucket = 'files'): fsS3 {
    const client = new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'unit', secretAccessKey: 'unit' } });
    Object.defineProperty(client, 'send', { value: (command: unknown) => s3.send(command) });
    const temp = new fsNative({ name: 'temp', basePath: sandbox });
    Object.defineProperty(temp, 'Logger', { value: quiet });
    const p = new fsS3({ name, bucket });
    Object.defineProperty(p, 'S3', { value: client });
    Object.defineProperty(p, 'Logger', { value: quiet });
    Object.defineProperty(p, 'TempFs', { value: temp });
    return p;
  }

  const content = (bucket: string, key: string) => s3.buckets.get(bucket)?.get(key)?.body.toString();

  it('refuses move(a, a, itself) and keeps the object', async () => {
    const files = provider('files');

    await expect(files.move('a.txt', 'a.txt', files)).to.be.rejectedWith(IOFail, 'same object');
    expect(content('files', 'a.txt')).to.equal('only copy');
  });

  it('refuses a move onto the same key through a second provider on the bucket', async () => {
    await expect(provider('files').move('a.txt', 'a.txt', provider('archive'))).to.be.rejectedWith(IOFail, 'same object');
    expect(content('files', 'a.txt')).to.equal('only copy');
    expect(s3.sent).to.not.include('GetObjectCommand');
  });

  it('refuses a move onto the same object through a wrapper', async () => {
    await expect(provider('files').move('a.txt', 'a.txt', new PassThroughFs(provider('archive')))).to.be.rejectedWith(IOFail, 'same object');
    expect(content('files', 'a.txt')).to.equal('only copy');
  });

  it('refuses a copy onto the same object through a second provider', async () => {
    await expect(provider('files').copy('a.txt', 'a.txt', provider('archive'))).to.be.rejectedWith(IOFail, 'same object');
    expect(s3.sent).to.not.include('PutObjectCommand');
  });

  it('refuses move(a, a) on one provider when the store accepts a copy onto itself', async () => {
    s3.acceptsSelfCopy = true;

    await expect(provider('files').move('a.txt', 'a.txt')).to.be.rejectedWith(IOFail, 'onto itself');
    await expect(provider('files').rename('a.txt', 'a.txt')).to.be.rejectedWith(IOFail, 'onto itself');
    expect(content('files', 'a.txt')).to.equal('only copy');
  });

  it('still moves to another key when the destination fs is the provider itself', async () => {
    const files = provider('files');

    await files.move('a.txt', 'b.txt', files);

    expect(s3.keys('files')).to.deep.equal(['b.txt']);
  });

  it('still moves to the same key of another bucket', async () => {
    await provider('files').move('a.txt', 'a.txt', provider('archive', 'archive'));

    expect(s3.keys('files')).to.deep.equal([]);
    expect(content('archive', 'a.txt')).to.equal('only copy');
  });

  it('still moves through a wrapper onto another object', async () => {
    s3.put('files', 'b.txt', Buffer.from('older'));

    await provider('files').move('a.txt', 'b.txt', new PassThroughFs(provider('archive')));

    expect(s3.keys('files')).to.deep.equal(['b.txt']);
    expect(content('files', 'b.txt')).to.equal('only copy');
  });

  it('rejects a move of a missing key through a wrapper with the NoSuchKey error of the download', async () => {
    s3.put('files', 'b.txt', Buffer.from('older'));

    const err = await provider('files')
      .move('missing.txt', 'b.txt', new PassThroughFs(provider('archive')))
      .then(() => expect.fail('the move resolved'), (e: unknown) => e);

    expect(err).to.not.be.instanceOf(IOFail);
    expect(err).to.include({ name: 'NoSuchKey', message: 'NoSuchKey' });
    expect(content('files', 'b.txt')).to.equal('older');
  });
});
