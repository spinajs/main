import { createHash } from 'crypto';
import { Readable } from 'stream';
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { fsNative } from '@spinajs/fs';

import { fsS3, IS3Config } from './../src/index.js';
import { newProvider, quiet } from './backends.js';

interface StoredObject {
  body: Buffer;
  etag: string;
  modified: Date;
}

/** The buckets of one S3 endpoint, for the commands copy and move send. */
export class FakeS3 {
  public readonly buckets = new Map<string, Map<string, StoredObject>>();
  public readonly sent: string[] = [];
  /** The IfMatch of every DeleteObject, undefined for an unconditional one. */
  public readonly deleteConditions: (string | undefined)[] = [];
  /** AWS and MinIO refuse a CopyObject onto itself; some S3-compatible stores accept it. */
  public acceptsSelfCopy = false;
  /** Runs once after a GetObject or CopyObject read the source, as another writer would. */
  public afterRead?: () => void;
  /** A store that does not implement conditional deletes and refuses the header. */
  public refusesConditionalDelete = false;

  public keys(bucket: string): string[] {
    return [...(this.buckets.get(bucket)?.keys() ?? [])];
  }

  public content(bucket: string, key: string): string | undefined {
    return this.buckets.get(bucket)?.get(key)?.body.toString();
  }

  public put(bucket: string, key: string, body: Buffer): void {
    const objects = this.buckets.get(bucket) ?? new Map<string, StoredObject>();
    this.buckets.set(bucket, objects);
    objects.set(key, { body, etag: `"${createHash('md5').update(body).digest('hex')}"`, modified: new Date(Math.floor(Date.now() / 1000) * 1000) });
  }

  public async send(command: unknown): Promise<unknown> {
    this.sent.push((command as object).constructor.name);
    if (command instanceof GetObjectCommand) {
      const body = this.object(command.input.Bucket, command.input.Key).body;
      this.read();
      return { Body: Readable.from([body]) };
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
      this.read();
      return {};
    }
    if (command instanceof DeleteObjectCommand) {
      this.deleteConditions.push(command.input.IfMatch);
      const objects = this.buckets.get(command.input.Bucket!);
      const current = objects?.get(command.input.Key!);
      if (command.input.IfMatch !== undefined) {
        if (this.refusesConditionalDelete) throw new S3ServiceException({ name: 'NotImplemented', $fault: 'server', $metadata: { httpStatusCode: 501 } });
        if (!current) throw new S3ServiceException({ name: 'NoSuchKey', $fault: 'client', $metadata: { httpStatusCode: 404 } });
        if (command.input.IfMatch !== '*' && command.input.IfMatch !== current.etag) {
          throw new S3ServiceException({ name: 'PreconditionFailed', $fault: 'client', $metadata: { httpStatusCode: 412 } });
        }
      }
      objects?.delete(command.input.Key!);
      return {};
    }
    throw new Error(`FakeS3 does not answer ${(command as object).constructor.name}`);
  }

  private read(): void {
    const hook = this.afterRead;
    this.afterRead = undefined;
    hook?.();
  }

  private object(bucket: string | undefined, key: string | undefined, missing = 'NoSuchKey'): StoredObject {
    const o = this.buckets.get(bucket ?? '')?.get(key ?? '');
    if (!o) throw Object.assign(new Error(missing), { name: missing });
    return o;
  }
}

/** An fsS3 on `bucket` of the fake, with its temp files in `sandbox`. */
export function fakeProvider(s3: FakeS3, sandbox: string, name: string, bucket = 'files', options: Partial<IS3Config> = {}): fsS3 {
  const client = new S3Client({ region: 'us-east-1', credentials: { accessKeyId: 'unit', secretAccessKey: 'unit' } });
  Object.defineProperty(client, 'send', { value: (command: unknown) => s3.send(command) });
  const temp = new fsNative({ name: 'temp', basePath: sandbox });
  Object.defineProperty(temp, 'Logger', { value: quiet });
  const p = newProvider({ ...options, name, bucket });
  Object.defineProperty(p, 'S3', { value: client });
  Object.defineProperty(p, 'Logger', { value: quiet });
  Object.defineProperty(p, 'TempFs', { value: temp });
  return p;
}
