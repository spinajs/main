import 'mocha';
import { once } from 'events';
import { createReadStream, mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough, Readable } from 'stream';
import { expect } from 'chai';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { IOFail } from '@spinajs/exceptions';
import { fsNative } from '@spinajs/fs';

import './common.js';
import { fsS3 } from './../src/index.js';
import { newProvider, quiet } from './backends.js';

const RESET = new Error('connection reset');

/** Sends a chunk, then fails as a dropped connection does. */
function droppedBody(): Readable {
  return Readable.from(
    (async function* () {
      yield Buffer.from('partial');
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw RESET;
    })(),
    { objectMode: false },
  );
}

describe('fs s3 stream errors (no server)', function () {
  this.timeout(5000);

  let sandbox: string;
  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'spinajs-fs-s3-streams-'));
  });
  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  function provider(reply: (command: unknown) => unknown, tempDir = sandbox): fsS3 {
    const client = new S3Client({ region: 'us-west-1', endpoint: 'http://localhost:1', forcePathStyle: true, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } });
    Object.defineProperty(client, 'send', { value: async (command: unknown) => reply(command) });
    const temp = new fsNative({ name: 'temp', basePath: tempDir });
    Object.defineProperty(temp, 'Logger', { value: quiet });
    const s3 = newProvider({ name: 's3-streams', bucket: 'b' });
    Object.defineProperty(s3, 'S3', { value: client });
    Object.defineProperty(s3, 'Logger', { value: quiet });
    Object.defineProperty(s3, 'TempFs', { value: temp });
    return s3;
  }

  const answers = (body: unknown) => (command: unknown) => (command instanceof GetObjectCommand ? { Body: body } : {});

  describe('download', () => {
    it('returns the local copy', async () => {
      const local = await provider(answers(Readable.from(['he', 'llo'], { objectMode: false }))).download('a.txt');

      const chunks: Buffer[] = [];
      for await (const chunk of createReadStream(local)) chunks.push(chunk as Buffer);
      expect(Buffer.concat(chunks).toString()).to.equal('hello');
    });

    it('rejects with the error of a body that breaks off, and leaves no temp file', async () => {
      const err: unknown = await provider(answers(droppedBody())).download('a.txt').catch((e: unknown) => e);

      expect(err).to.be.instanceOf(IOFail);
      expect((err as IOFail).inner).to.equal(RESET);
      expect(readdirSync(sandbox)).to.deep.equal([]);
    });

    it('leaves no temp file when S3 refuses the request', async () => {
      const missing = new Error('NoSuchKey');
      const s3 = provider(() => {
        throw missing;
      });

      expect(await s3.download('a.txt').catch((e: unknown) => e)).to.equal(missing);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(readdirSync(sandbox)).to.deep.equal([]);
    });

    it('rejects and destroys the body when the temp file cannot be written', async () => {
      const body = new PassThrough();
      body.write('x');

      await expect(provider(answers(body), join(sandbox, 'missing')).download('a.txt')).to.be.rejectedWith(IOFail);
      expect(body.destroyed).to.be.true;
    });
  });

  describe('read', () => {
    const body = () => Readable.from([Buffer.from('zażó'), Buffer.from('łć')], { objectMode: false });

    it('returns a Buffer, or text with an encoding', async () => {
      expect(await provider(answers(body())).read('a.txt')).to.deep.equal(Buffer.from('zażółć'));
      expect(await provider(answers(body())).read('a.txt', 'utf-8')).to.equal('zażółć');
    });

    it('writes no temp file', async () => {
      const s3 = provider(answers(body()), join(sandbox, 'missing'));

      expect(await s3.read('a.txt', 'utf-8')).to.equal('zażółć');
      expect(readdirSync(sandbox)).to.deep.equal([]);
    });

    it('rejects with the error of a body that breaks off', async () => {
      const err: unknown = await provider(answers(droppedBody())).read('a.txt').catch((e: unknown) => e);

      expect(err).to.be.instanceOf(IOFail);
      expect((err as IOFail).inner).to.equal(RESET);
    });

    it('rejects with an IOFail for an answer without a body', async () => {
      await expect(provider(answers(undefined)).read('a.txt')).to.be.rejectedWith(IOFail);
    });

    it('passes the error of a refused request through', async () => {
      const missing = new Error('NoSuchKey');
      const s3 = provider(() => {
        throw missing;
      });

      expect(await s3.read('a.txt').catch((e: unknown) => e)).to.equal(missing);
    });
  });

  describe('readStream with an encoding', () => {
    it('decodes the body', async () => {
      const stream = await provider(answers(Readable.from([Buffer.from('zażółć', 'utf16le')], { objectMode: false }))).readStream('a.txt', 'utf16le');

      let text = '';
      for await (const chunk of stream) text += chunk.toString();
      expect(text).to.equal('zażółć');
    });

    it('keeps a character split between chunks, and a byte order mark as the other providers do', async () => {
      const bytes = Buffer.from('\ufeffzażółć');
      const stream = await provider(answers(Readable.from([bytes.subarray(0, 6), bytes.subarray(6)], { objectMode: false }))).readStream('a.txt', 'utf-8');

      let text = '';
      for await (const chunk of stream) text += chunk.toString();
      expect(text).to.equal('\ufeffzażółć');
    });

    it('fails the returned stream when the body breaks off', async () => {
      const stream = await provider(answers(droppedBody())).readStream('a.txt', 'utf-8');
      stream.resume();

      const [err] = await once(stream, 'error');
      expect(err).to.equal(RESET);
    });

    it('destroys the body when the reader stops early', async () => {
      const body = new PassThrough();
      const stream = (await provider(answers(body)).readStream('a.txt', 'utf-8')) as Readable;
      stream.on('error', () => undefined);

      const closed = new Promise<void>((resolve) => body.once('close', () => resolve()));
      stream.destroy();
      await closed;
      expect(body.destroyed).to.be.true;
    });
  });

  describe('writeStream with a source', () => {
    it('fails when the source closes before its end', async () => {
      const source = new PassThrough();
      const stream = await provider(() => ({})).writeStream('a.txt', source);
      const failed = once(stream, 'error');

      source.write('partial');
      source.destroy();

      const [err] = await failed;
      expect((err as NodeJS.ErrnoException).code).to.equal('ERR_STREAM_PREMATURE_CLOSE');
    });

    it('fails with an IOFail when the source emits an error that is not an Error', async () => {
      const source = new PassThrough();
      const stream = await provider(() => ({})).writeStream('a.txt', source);
      const failed = once(stream, 'error');

      source.emit('error', 'disk gone');

      const [err] = await failed;
      expect(err).to.be.instanceOf(IOFail);
    });
  });
});
