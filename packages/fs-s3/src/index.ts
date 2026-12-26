import { Autoinject, DI, Injectable, PerInstanceCheck, ResolveException } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { fs, fsWrapper, IStat, IZipResult, FileSystem, FileInfoService, IFileInfo, IFsUploadOptions, IWriteStreamOptions, DigestStream } from '@spinajs/fs';
import {
  AbortMultipartUploadCommand,
  S3Client,
  S3ClientConfig,
  S3ServiceException,
  HeadObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
  BucketLocationConstraint,
} from '@aws-sdk/client-s3';

import { Upload } from '@aws-sdk/lib-storage';
import { checkOptions, Config, OptionsSchema } from '@spinajs/configuration';
import path, { extname } from 'path';
import { InvalidArgument, InvalidOperation, IOFail, MethodNotImplemented, ResourceDuplicated } from '@spinajs/exceptions';
import { createReadStream, existsSync } from 'fs';
import crypto from 'crypto';
import { DateTime } from 'luxon';
import { finished, PassThrough, pipeline as pipelineWithCallback, Readable, Writable } from 'stream';
import { buffer } from 'stream/consumers';
import { pipeline } from 'stream/promises';
import iconv from 'iconv-lite';
import { S3UrlSigner, IS3Config, IS3UrlSigner } from './interfaces.js';

export * from './interfaces.js';
export * from './s3BucketSigner.js';
export * from './cloudFrontSigner.js';


const toNumber = (v: string) => Number(v);
const toText = (v: string) => v;
const toDate = (v: string) => DateTime.fromISO(v);

// 412: the condition does not hold (the key exists, or its ETag changed); 409: a concurrent write to the key won (AWS ConditionalRequestConflict)
const conditionFailed =(err: unknown): boolean => err instanceof S3ServiceException && [409, 412].includes(err.$metadata?.httpStatusCode ?? 0);

/** The algorithm of the `hash` metadata that write() and upload() store. */
const STORED_HASH_ALGORITHM = 'sha256';

/** The DeleteObjects key limit on AWS and MinIO (localstack accepts more, so only the unit test pins it). */
const DELETE_BATCH = 1000;

/**
 * IFileInfo fields upload() stores as s3 metadata
 */
const FILE_INFO_FIELDS: [string, (v: string) => unknown][] = [
  ['FileSize', toNumber],
  ['MimeType', toText],
  ['Encoding', toText],
  ['Width', toNumber],
  ['Height', toNumber],
  ['Duration', toNumber],
  ['FrameCount', toNumber],
  ['FrameRate', toNumber],
  ['AudioChannels', toNumber],
  ['Bitrate', toNumber],
  ['Codec', toText],
  ['WordCount', toNumber],
  ['LineCount', toNumber],
  ['AccessDate', toDate],
  ['CreationDate', toDate],
  ['ModificationDate', toDate],
];

/** An SDK log entry without the content of files: the SDK does not mask `Body`, and the output of a read holds its stream. */
const withoutContent = (entry: { input?: object }) => ({ ...entry, input: { ...entry.input, Body: undefined }, output: undefined });

/**
 * Abstract layer for file operations.
 * Basic implementation is just wrapper for native node fs functions
 *
 * It allows to wrap other libs eg. aws s3, ftp
 * and inject it into code without changing logic that use them.
 *
 * TODO: map errors to some kind of common errors shared with other implementations
 */
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  required: ['bucket'],
  properties: {
    bucket: { type: 'string', minLength: 1 },
    createBucketIfNotExists: { type: 'boolean', default: true },
    conditionalDelete: { type: 'boolean', default: true },
    provider: { type: 'string', minLength: 1, description: 'Read by fsService: a provider that is created before this one.' },
    signer: {
      type: 'object',
      required: ['service'],
      properties: { service: { type: 'string', minLength: 1, description: 'DI name of the signer; the other keys are the options of its class.' } },
    },
  },
})
export class fsS3 extends fs {
  @Logger('fs')
  protected Logger: Log;

  protected S3: S3Client;

  @Config('fs.s3.config')
  protected AwsConfig: S3ClientConfig;

  /**
   * File system for temporary files
   */
  @FileSystem('fs-temp-s3')
  protected TempFs: fs;

  @Autoinject()
  protected FileInfo: FileInfoService;

  protected Signer?: S3UrlSigner;

  /**
   * Name of provider. We can have multiple providers of the same type but with different options.
   * Also used in InjectService decorator for mapping
   */
  public get Name(): string {
    return this.Options.name;
  }

  constructor(public Options: IS3Config) {
    super();
  }

  /**
   * Ensures the S3 bucket exists, creating it if necessary based on configuration
   * @private
   */
  private async ensureBucketExists(): Promise<void> {
    try {
      this.Logger.trace({ bucket: this.Options.bucket }, 'Checking if bucket ${bucket} exists');
      await this.S3.send(new HeadBucketCommand({ Bucket: this.Options.bucket }));
      this.Logger.info({ bucket: this.Options.bucket }, 'Bucket ${bucket} exists and is accessible');
    } catch (err) {
      const error = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        if (!this.Options.createBucketIfNotExists) {
          this.Logger.error({ bucket: this.Options.bucket }, 'Bucket ${bucket} does not exist and createBucketIfNotExists is disabled');
          throw new IOFail(`Bucket '${this.Options.bucket}' does not exist`);
        }

        this.Logger.warn({ bucket: this.Options.bucket }, 'Bucket ${bucket} does not exist, attempting to create it');
        try {
          // AWS rejects a CreateBucket without LocationConstraint outside us-east-1
          const region = await this.S3.config.region();
          await this.S3.send(
            new CreateBucketCommand({
              Bucket: this.Options.bucket,
              CreateBucketConfiguration: region && region !== 'us-east-1' ? { LocationConstraint: region as BucketLocationConstraint } : undefined,
            }),
          );
          this.Logger.info({ bucket: this.Options.bucket }, 'Successfully created bucket ${bucket}');
        } catch (createError) {
          this.Logger.error({ error: createError, bucket: this.Options.bucket }, 'Failed to create bucket ${bucket}');
          throw createError;
        }
      } else {
        this.Logger.error(
          { error, bucket: this.Options.bucket, errorName: error.name, statusCode: error.$metadata?.httpStatusCode },
          'Error checking bucket ${bucket}: ${errorName}, code: ${statusCode}',
        );
        throw err;
      }
    }
  }

  public async resolve() {

    await super.resolve();

    this.Logger.info(
      { provider: this.Options.name, bucket: this.Options.bucket },
      'Initializing S3 file provider ${provider} for bucket ${bucket}',
    );
    
    const credentials = typeof this.AwsConfig.credentials === 'function' ? undefined : this.AwsConfig.credentials;
    this.Logger.debug(
      {
        config: {
          endpoint: this.AwsConfig.endpoint,
          region: this.AwsConfig.region,
          secretAccessKey: credentials?.secretAccessKey ? '****' : undefined,
          accessKeyId: credentials?.accessKeyId ? '****' : undefined,
        },
      },
      'S3 Configuration: ${config}',
    );

    this.S3 = new S3Client(
      Object.assign({}, this.AwsConfig, {
        logger: {
          trace: (msg: any) => this.Logger.trace(msg),
          debug: (msg: any) => this.Logger.debug(msg),
          info: (entry: object) => this.Logger.info(withoutContent(entry)),
          warn: (msg: any) => this.Logger.warn(msg),
          error: (entry: object) => this.Logger.error(withoutContent(entry)),
        },
      }),
    );

    // Check if bucket exists, create if it doesn't
    await this.ensureBucketExists();

    if (this.Options.signer) {
      this.Logger.info({ service: this.Options.signer.service }, 'Initializing URL signer for service ${service}');
      this.Signer = await DI.resolve(this.Options.signer.service, [this.signerOptions(this.Options.signer)]);
      // DI answers null for a name nothing is registered under
      if (!this.Signer) {
        throw new ResolveException(`Signer ${this.Options.signer.service} of fs provider ${this.Options.name} is not registered, make sure it is imported`);
      }
      this.Logger.trace(`URL signer initialized successfully`);
    }

    this.Logger.info({ provider: this.Options.name }, 'S3 file provider ${provider} initialized successfully');
  }

  private signerOptions(signer: NonNullable<IS3Config['signer']>): IS3UrlSigner {
    const options = { ...signer, bucket: this.Options.bucket, s3Client: this.S3 };
    const type = DI.RootContainer.getImplementation(signer.service);
    return type ? checkOptions(type, options, `fs.providers.${this.Options.name}.signer`) : options;
  }

  /**
   * Cleanup method to properly close S3 client connections
   * This ensures the event loop can exit and the process can terminate
   */
  public async dispose(): Promise<void> {
    this.Logger.trace({ provider: this.Options.name }, 'Disposing S3 provider ${provider}');

    // fs-temp-s3 is a separately registered provider shared by every fsS3 - do not dispose it here

    if (this.S3) {
      this.Logger.trace({ provider: this.Options.name }, 'Destroying S3 client for provider ${provider}');
      this.S3.destroy();
      this.Logger.info({ provider: this.Options.name }, 'S3 client destroyed for provider ${provider}');
    }

    this.Logger.info({ provider: this.Options.name }, 'S3 provider ${provider} disposed successfully');
  }

  /**
   *
   * Tries to download file to local filesystem, then returns local filesystem path.
   * Native implementation simply returns local path and does nothing.
   *
   * @param path - file to download
   */
  protected async doDownload(path: string): Promise<string> {
    const tmpName = this.TempFs.tmppath(extname(path));
    const { Body: body } = await this.S3.send(new GetObjectCommand({ Bucket: this.Options.bucket, Key: path }));

    if (!(body instanceof Readable)) {
      throw new IOFail(`Cannot download file ${path}, empty response`);
    }

    try {
      await pipeline(body, await this.TempFs.writeStream(tmpName));
    } catch (err) {
      // writeStream() itself may have failed, before the pipeline owned the body
      body.destroy();
      await this.TempFs.rm(tmpName).catch((error: unknown) => this.Logger.warn({ error, tmpName }, 'Cannot remove the partial download ${tmpName}'));
      throw new IOFail(`Cannot download file ${path}, bucket ${this.Options.bucket}`, err);
    }

    return tmpName;
  }

  /**
   * read all content of file
   */
  protected async doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const body = await this.doReadStream(path);
    try {
      const content = await buffer(body);
      return encoding ? content.toString(encoding) : content;
    } catch (err) {
      throw new IOFail(`Cannot read file ${path}, bucket ${this.Options.bucket}`, err);
    }
  }

  /**
   *
   * @param path
   * @param _encoding
   * @returns
   */
  protected async doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    const command = new GetObjectCommand({
      Bucket: this.Options.bucket,
      Key: path,
    });

    const result = await this.S3.send(command);
    const rStream = result.Body as Readable;
    if (encoding) {
      // the callback form returns the decoder, destroys it when the body fails, and the body when the reader stops
      return pipelineWithCallback(rStream, iconv.decodeStream(encoding), () => undefined);
    }

    return rStream;
  }

  /**
   * Write to file string or buffer
   */
  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    // store the same hash metadata as upload() does - otherwise hash() throws
    // for files created via write()
    const shaHash = crypto.createHash('sha256');
    const md5Hash = crypto.createHash('md5');

    if (typeof data === 'string') {
      shaHash.update(data, encoding ?? 'utf8');
      md5Hash.update(data, encoding ?? 'utf8');
    } else {
      shaHash.update(data);
      md5Hash.update(data);
    }

    const upload = new Upload({
      client: this.S3,
      params: {
        Bucket: this.Options.bucket,
        Key: path,
        // the SDK would send a string as utf8 regardless of `encoding`, so the stored bytes would not match the hashes
        Body: typeof data === 'string' ? Buffer.from(data, encoding ?? 'utf8') : data,
        Metadata: {
          hash: shaHash.digest('hex'),
          md5: md5Hash.digest('hex'),
        },
      },
    });

    await upload.done();
  }

  /**
   * NOTE: append on s3 downloads file, appends to it, then uploads it again
   * so it can be slow on large files
   *
   * @param path
   * @param data
   * @param encoding
   */
  protected async doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    /**
     * We cannot append to file in s3 directly,
     * we have to download file first, append locally, then upload again new file
     */
    const fLocal = await this.download(path);

    try {
      await this.TempFs.append(fLocal, data, encoding);
      await this.upload(fLocal, path);
    } finally {
      await this.TempFs.rm(fLocal);
    }
  }

  protected async doMetadata(path: string): Promise<IFileInfo> {
    const command = new HeadObjectCommand({
      Bucket: this.Options.bucket,
      Key: path,
    });
    const result = await this.S3.send(command);
    const info: Record<string, unknown> = { ...result.Metadata };

    // s3 returns metadata keys lowercased and values as strings - restore the IFileInfo fields upload() stores
    for (const [key, parse] of FILE_INFO_FIELDS) {
      const raw = info[key.toLowerCase()];
      delete info[key.toLowerCase()];
      if (typeof raw === 'string') {
        info[key] = parse(raw);
      }
    }

    return info as IFileInfo;
  }

  /**
   * Returns the hex digest of the object. The `hash` metadata that write() and upload() store answers a sha256
   * request with one HeadObject and is trusted as stored; anything else streams the object through DigestStream.
   *
   * @param algo any algorithm node's crypto supports, default sha256
   */
  protected async doHash(path: string, algo?: string): Promise<string> {
    const algorithm = (algo ?? STORED_HASH_ALGORITHM).toLowerCase();
    if (!crypto.getHashes().some((h) => h.toLowerCase() === algorithm)) {
      throw new InvalidArgument(`Hash algorithm ${algo} is not supported`);
    }

    if (algorithm === STORED_HASH_ALGORITHM) {
      const head = await this.S3.send(new HeadObjectCommand({ Bucket: this.Options.bucket, Key: path }));
      const stored = head.Metadata?.['hash'];
      if (stored) {
        return stored;
      }
    }

    const digest = new DigestStream(algorithm);
    await pipeline(await this.doReadStream(path), digest, new Writable({ write: (_chunk, _encoding, done) => done() }));
    return digest.digest('hex');
  }

  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    if (!existsSync(srcPath)) {
      throw new IOFail(`file ${srcPath} does not exists`);
    }

    // srcPath is a local file; the public hash() would read it as a key of this bucket.
    const hash = await super.doHash(srcPath, 'md5');
    const shaHash = await super.doHash(srcPath, 'sha256');

    let fInfo: Partial<IFileInfo> = {};

    try {
      fInfo = await this.FileInfo.getInfo(this.resolvePath(srcPath));
      // delete raw information from exif
      delete fInfo.Raw;
    } catch (err) {
      this.Logger.warn({ error: err, srcPath }, 'Could not extract file info for ${srcPath}');
    }

    // Create stream after file info extraction to ensure it hasn't been consumed
    const rStream = createReadStream(srcPath);

    const upload = new Upload({
      client: this.S3,
      params: {
        Bucket: this.Options.bucket,
        Key: destPath,
        IfNoneMatch: options?.exclusive ? '*' : undefined,
        Body: rStream,
        ContentType: fInfo.MimeType,

        // IFileInfo now carries every raw exiftool tag; storing all of them would
        // exceed s3's 2KB user-metadata limit, so persist only a bounded, stable
        // subset ( plus the content hashes ). Undefined fields are skipped.
        Metadata: Object.fromEntries(
          Object.entries({
            FileSize: fInfo.FileSize,
            MimeType: fInfo.MimeType,
            Encoding: fInfo.Encoding,
            Width: fInfo.Width,
            Height: fInfo.Height,
            Duration: fInfo.Duration,
            FrameCount: fInfo.FrameCount,
            FrameRate: fInfo.FrameRate,
            AudioChannels: fInfo.AudioChannels,
            Bitrate: fInfo.Bitrate,
            Codec: fInfo.Codec,
            WordCount: fInfo.WordCount,
            LineCount: fInfo.LineCount,
            AccessDate: fInfo.AccessDate,
            CreationDate: fInfo.CreationDate,
            ModificationDate: fInfo.ModificationDate,
            hash: shaHash,
            md5: hash,
          })
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => [key, String(value)]),
        ),
      },
    });

    await this.finishUpload(upload, destPath, options?.exclusive, `Cannot upload ${srcPath}`);
  }

  /**
   *
   * Gets metadata of file in s3 bucket
   *
   * @param path path to file
   * @returns
   */
  public async getMetadata(path: string): Promise<Record<string, string> | undefined> {
    return this.runAction('getMetadata', [{ path, kind: 'file', access: ['stat'] }], [], async ([target]) => {
      const result = await this.S3.send(new HeadObjectCommand({ Bucket: this.Options.bucket, Key: target.path }));
      return result.Metadata;
    });
  }

  /**
   * Replaces the user metadata of an object ( x-amz-meta-* ) with `metadata`, keeping its content and content headers.
   * S3 cannot edit metadata in place: the object is copied onto itself, so this is limited to objects of up to 5 GB.
   */
  public async setMetadata(path: string, metadata: Record<string, string>): Promise<void> {
    return this.runAction('setMetadata', [{ path, kind: 'file', access: ['write'] }], [metadata], async ([target], [replacement]) => {
      const key = target.path;
      const head = await this.S3.send(new HeadObjectCommand({ Bucket: this.Options.bucket, Key: key }));

      await this.S3.send(
        new CopyObjectCommand({
          Bucket: this.Options.bucket,
          Key: key,
          CopySource: this.copySource(key),
          MetadataDirective: 'REPLACE',
          Metadata: replacement as Record<string, string>,
          // REPLACE drops every header not given again
          ContentType: head.ContentType,
          ContentEncoding: head.ContentEncoding,
          ContentDisposition: head.ContentDisposition,
          ContentLanguage: head.ContentLanguage,
          CacheControl: head.CacheControl,
          Expires: head.Expires,
        }),
      );
    });
  }

  /**
   * Returns a writable stream whose data is uploaded with lib-storage: one PutObject up to 5 MiB, a multipart upload
   * above. `contentType` and `metadata` become ContentType and Metadata; `exclusive` sends IfNoneMatch '*'.
   *
   * The stream emits 'close' once the object is stored, or 'error' (ResourceDuplicated, IOFail) when the upload
   * fails, also after 'finish': wait for one of them, not for 'finish'.
   */
  protected async doWriteStream(path: string, rStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<PassThrough> {
    // lib-storage drains the body with for-await, which destroys an auto-destroying stream after its last chunk; a
    // failure reported after that (a refused exclusive write) could then never reach the caller
    const pass = new PassThrough({ emitClose: false, autoDestroy: false, defaultEncoding: options.encoding });

    const upload = new Upload({
      client: this.S3,
      params: {
        Bucket: this.Options.bucket,
        Key: path,
        Body: pass,
        ContentType: options.contentType,
        Metadata: options.metadata,
        IfNoneMatch: options.exclusive ? '*' : undefined,
      },
    });

    // pipe() forwards neither a source error nor a source that closes before its end; the upload would wait for the rest of the body forever
    const unwatchSource =
      rStream &&
      finished(rStream, { writable: false }, (err) => {
        if (err) pass.destroy(err instanceof Error ? err : new IOFail(String(err)));
      });

    // two-argument then: a throw from the success path must not be reported as a failed upload of a stored object;
    // the trailing catch only logs it. The source listener stays after a failure: a late source error must still be handled
    void this.finishUpload(upload, path, options.exclusive, `Cannot write stream to ${path}`)
      .then(
        () => {
          unwatchSource?.();
          this.Logger.trace({ path, bucket: this.Options.bucket }, 'Stream upload to ${path} finished, bucket: ${bucket}');
          pass.destroy();
          pass.emit('close');
        },
        (err: unknown) => {
          pass.destroy(err instanceof ResourceDuplicated ? err : new IOFail(`Cannot write stream to ${path}, bucket ${this.Options.bucket}`, err));
        },
      )
      .catch((err: unknown) => this.Logger.error({ error: err, path }, 'Stream upload to ${path} was stored, but its completion handling failed'));

    rStream?.pipe(pass);

    return pass;
  }

  /**
   * lib-storage aborts a multipart upload when a part fails, but not when CompleteMultipartUpload is refused
   * (@aws-sdk/lib-storage dist-cjs/index.js:437-445), so a refused exclusive write would leave its parts stored.
   */
  private async finishUpload(upload: Upload, key: string, exclusive: boolean | undefined, action: string): Promise<void> {
    try {
      await upload.done();
    } catch (err) {
      await this.abortMultipartUpload(key, upload.uploadId);
      if (exclusive && conditionFailed(err)) {
        throw new ResourceDuplicated(`${action}, ${key} already exists`, err);
      }
      throw err;
    }
  }

  private async abortMultipartUpload(key: string, uploadId: string | undefined): Promise<void> {
    if (!uploadId) return;
    try {
      await this.S3.send(new AbortMultipartUploadCommand({ Bucket: this.Options.bucket, Key: key, UploadId: uploadId }));
    } catch (err) {
      // lib-storage already aborted it after a failed part
      if ((err as { name?: string } | undefined)?.name !== 'NoSuchUpload') {
        this.Logger.warn({ error: err, key }, 'Cannot abort the multipart upload of ${key}');
      }
    }
  }

  /**
   * Checks if file existst
   * @param path - path to check
   */
  protected async doExists(path: string): Promise<boolean> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.Options.bucket,
        Key: path,
      });

      await this.S3.send(command);
    } catch (err) {

      if(err instanceof Error && err.name === 'NotFound') {
        return false;
      }

      throw err;
    }

    return true;
  }

  protected async doDirExists(_path: string): Promise<boolean> {
    // always true, s3 does not have concept od directories
    return Promise.resolve(true);
  }

  /**
   * Copy file to another location
   * @param path - src path
   * @param dest - dest path
   */
  protected async doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    if (dstFs) {
      if (await this.isSameObject(path, dest, dstFs)) {
        throw new IOFail(`Cannot copy or move ${path} to ${dest} in ${dstFs.Name}, they are the same object in bucket ${this.Options.bucket}`);
      }
      const file = await this.download(path);
      try {
        await dstFs.upload(file, dest);
      } finally {
        await this.TempFs.rm(file);
      }
    } else {
      // AWS refuses a copy onto itself, not every S3-compatible store does: move() would then delete the only copy
      if (path === dest) {
        throw new IOFail(`Cannot copy or move ${path} onto itself in bucket ${this.Options.bucket}`);
      }
      const command = new CopyObjectCommand({
        Bucket: this.Options.bucket,
        CopySource: this.copySource(path),
        Key: dest,
      });

      await this.S3.send(command);
    }
  }

  /**
   * Copy file to another location and deletes src file
   */
  protected async doMove(oldPath: string, newPath: string, dstFs?: fs): Promise<void> {
    // The ETag is read before the copy, so a version written during the transfer fails the delete instead of being lost
    const version = this.Options.conditionalDelete ? await this.currentVersion(oldPath) : undefined;
    await this.copy(oldPath, newPath, dstFs);
    try {
      // copy took one key; rm would also remove the keys under oldPath/, which were not copied
      await this.deleteKey(oldPath, version);
    } catch (err) {
      if (conditionFailed(err)) {
        throw new IOFail(`Cannot move ${oldPath} to ${newPath}: it changed in bucket ${this.Options.bucket} during the copy, so it was not deleted`, err);
      }
      // With If-Match, S3 answers 404 for a key someone else removed after the copy: the move is done
      if (err instanceof S3ServiceException && err.$metadata?.httpStatusCode === 404) {
        return;
      }
      if (version !== undefined) {
        throw new IOFail(
          `Cannot move ${oldPath} to ${newPath}: ${newPath} was written, but bucket ${this.Options.bucket} refused the conditional delete of ${oldPath}, which is kept. A store without conditional deletes needs conditionalDelete: false`,
          err,
        );
      }
      throw err;
    }
  }

  /** Undefined for a missing key: the copy that follows then rejects with the error a move of it always had. */
  private async currentVersion(key: string): Promise<string | undefined> {
    try {
      return (await this.doStat(key)).Version;
    } catch (err) {
      if (err instanceof Error && err.name === 'NotFound') {
        return undefined;
      }
      throw err;
    }
  }

  /** Another provider entry on this bucket, or a wrapper around one, can lead to the object that is copied. */
  protected async isSameObject(path: string, dest: string, dstFs: fs): Promise<boolean> {
    if (dstFs instanceof fsS3) {
      return dstFs.Options.bucket === this.Options.bucket && dest === path;
    }
    // A wrapper may map paths or lead to another provider per call, so the object it names is compared.
    if (!(dstFs instanceof fsWrapper) || !(await dstFs.exists(dest))) {
      return false;
    }
    let source: IStat;
    try {
      source = await this.doStat(path);
    } catch (err) {
      // A missing source is not the destination; the download then rejects with the error a copy of it always had
      if (err instanceof Error && err.name === 'NotFound') {
        return false;
      }
      throw err;
    }
    const target = await dstFs.stat(dest);
    return source.Version === target.Version && source.Size === target.Size && source.ModifiedTime?.toMillis() === target.ModifiedTime?.toMillis();
  }

  /**
   * Change name of a file
   */
  protected async doRename(oldPath: string, newPath: string): Promise<void> {
    await this.move(oldPath, newPath);
  }

  /**
   * Deletes the key and every key under `path/`, as fsNative removes a directory with its contents. Removing a path
   * that does not exist succeeds.
   */
  protected async doRm(path: string): Promise<void> {
    // DeleteObject with an empty key goes out as DeleteBucket, and the prefix of '' is every key in the bucket
    if (path === '') {
      throw new InvalidArgument(`fs s3 ${this.Name} does not remove the bucket root`, 'path');
    }

    try {
      await this.deleteKey(path);

      let token: string | undefined;
      do {
        const page = await this.S3.send(new ListObjectsV2Command({ Bucket: this.Options.bucket, Prefix: `${path}/`, MaxKeys: DELETE_BATCH, ContinuationToken: token }));
        const keys = (page.Contents ?? []).flatMap((o) => (o.Key ? [o.Key] : []));
        for (let i = 0; i < keys.length; i += DELETE_BATCH) {
          await this.deleteKeys(keys.slice(i, i + DELETE_BATCH));
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    } catch (err) {
      if (err instanceof IOFail) throw err;
      throw new IOFail(`Cannot remove ${path} from bucket ${this.Options.bucket}`, err);
    }
  }

  private async deleteKey(key: string, ifMatch?: string): Promise<void> {
    await this.S3.send(new DeleteObjectCommand({ Bucket: this.Options.bucket, Key: key, IfMatch: ifMatch }));
  }

  private async deleteKeys(keys: string[]): Promise<void> {
    const result = await this.S3.send(new DeleteObjectsCommand({ Bucket: this.Options.bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }));
    if (result.Errors?.length) {
      throw new IOFail(`Cannot remove ${result.Errors.map((e) => `${e.Key} (${e.Code})`).join(', ')} from bucket ${this.Options.bucket}`);
    }
  }

  /**
   *
   * Creates directory, recursively
   *
   */
  protected async doMkdir(_path: string): Promise<void> {
    // some users makes dir if not exists in fs
    // as s3 does not make use of directories always return true
    return Promise.resolve();
  }

  protected async doIsDir(_path: string): Promise<boolean> {
    // some users makes dir if not exists in fs
    // as s3 does not make use of directories always return false for simplicity
    return Promise.resolve(false);
  }

  /**
   * Returns file statistics, not all fields may be accesible
   */
  protected async doStat(path: string): Promise<IStat> {
    const command = new HeadObjectCommand({
      Bucket: this.Options.bucket,
      Key: path,
    });

    const result = await this.S3.send(command);

    return {
      // no directories in s3
      IsDirectory: false,

      // only files can be stored in s3
      IsFile: true,

      // no creation or access time in s3
      CreationTime: undefined,
      ModifiedTime: result.LastModified ? DateTime.fromJSDate(result.LastModified) : undefined,
      AccessTime: undefined,
      Size: result.ContentLength,

      // ETag is an opaque change token. Note: for multipart uploads it is NOT the
      // content MD5 (it carries a -N suffix) — only ever compare it for equality.
      Version: result.ETag,
    };
  }

  protected async doSignedUrl(path: string, opts: { until?: DateTime; disposition?: string }): Promise<string> {
    if (!this.Signer) {
      throw new InvalidOperation(`Cannot sign url for this S3, no signer service configured`);
    }

    const exists = await this.exists(path);
    if (!exists) {
      throw new IOFail(`File ${path} does not exists in bucket ${this.Options.bucket}, fs: ${this.Options.name}`);
    }

    // Neither signer supports a content disposition yet, so opts.disposition is not applied.
    return this.Signer.sign(path, opts.until);
  }

  public tmppath(): string {
    throw new MethodNotImplemented('fs s3 does not support temporary paths');
  }

  /**
   * List content of directory
   *
   * @param path - path to directory
   */
  protected async doList(path: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;

    do {
      const result = await this.S3.send(
        new ListObjectsV2Command({
          Bucket: this.Options.bucket,
          Delimiter: '/',
          // normalised paths have no trailing '/'; without it the prefix 'dir' lists the common prefix 'dir/', not its objects
          Prefix: path ? `${path}/` : '',
          ContinuationToken: token,
        }),
      );

      keys.push(...((result.Contents?.map((x) => x.Key) ?? []) as string[]));
      token = result.IsTruncated ? result.NextContinuationToken : undefined;
    } while (token);

    return keys;
  }

  // No Delimiter, unlike doList: a prefix that holds only nested keys (d/sub/a.txt) has entries too.
  protected async doHasEntries(path: string): Promise<boolean> {
    const result = await this.S3.send(
      new ListObjectsV2Command({
        Bucket: this.Options.bucket,
        Prefix: path ? `${path}/` : '',
        MaxKeys: 1,
      }),
    );
    return (result.KeyCount ?? result.Contents?.length ?? 0) > 0;
  }

  /**
   * Downloads the zip to the local temp fs and extracts it there.
   * Destination fs must be a local-path filesystem ( defaults to the temp fs ) -
   * extracting directly onto s3 is not supported.
   */
  protected async doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    const local = await this.download(srcPath);

    try {
      return await this.TempFs.unzip(local, destPath, dstFs);
    } finally {
      try {
        await this.TempFs.rm(local);
      } catch {
        /* best effort cleanup */
      }
    }
  }

  /**
   * Downloads given s3 objects to the local temp fs and zips them there.
   * Result is created on dstFs ( defaults to the temp fs ). Entry names are the
   * object keys.
   */
  protected async doZip(sources: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    const paths = Array.isArray(sources) ? sources : [sources];
    const downloaded: [string, string][] = [];

    try {
      for (const p of paths) {
        const remote = Array.isArray(p) ? p[0] : p;
        const entryName = Array.isArray(p) ? p[1] : p;
        const local = await this.download(remote);
        downloaded.push([local, entryName]);
      }

      return await this.TempFs.zip(downloaded, dstFs, dstFile);
    } finally {
      for (const [local] of downloaded) {
        try {
          await this.TempFs.rm(local);
        } catch {
          /* best effort cleanup */
        }
      }
    }
  }

  protected zipDestination(): fs {
    return this.TempFs;
  }

  protected unzipDestination(): fs {
    return this.TempFs;
  }

  /**
   * CopySource must be URL-encoded; the bucket name and the `/` separators stay as they are
   */
  protected copySource(path: string): string {
    return `${this.Options.bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  public resolvePath(_path: string): string {
    // we checek if path is absolute
    // for hash function
    if (path.isAbsolute(_path)) {
      return _path;
    }

    throw new MethodNotImplemented('fs s3 does not support path resolving');
  }
}
