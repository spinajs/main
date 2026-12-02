import { ResolveException } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import type { WriteStream } from 'fs';
import type { DateTime } from 'luxon';
import type { PassThrough } from 'stream';
import { getFs } from './helpers.js';
import { fs } from './interfaces.js';
import type { IFileInfo, IFsUploadOptions, IProviderConfiguration, IStat, IWriteStreamOptions, IZipResult } from './interfaces.js';

/**
 * A provider that keeps no files itself: every action goes to the provider its `provider` option names. A subclass
 * overrides the hooks it changes. The backend is published and disposed on its own.
 */
export abstract class fsWrapper<T extends Pick<IProviderConfiguration, 'name' | 'provider'> = IProviderConfiguration> extends fs {
  protected Provider!: fs;

  constructor(public Options: T) {
    super();

    if (!this.Options) {
      throw new IOFail('Options for fs provider not provided, cannot create fs provider instance');
    }
  }

  public get Name(): string {
    return this.Options.name;
  }

  /** The provider this one sits on; undefined before resolve(). */
  public get Backend(): fs | undefined {
    return this.Provider;
  }

  public override get BasePath(): string | undefined {
    return this.Provider?.BasePath;
  }

  public override get ReadOnly(): boolean {
    return this.Provider?.ReadOnly === true;
  }

  public override get ScopedPaths(): boolean {
    return this.Provider?.ScopedPaths === true;
  }

  /** How the messages of resolve() name this provider. */
  protected get Kind(): string {
    return 'File provider';
  }

  public async resolve() {
    await super.resolve();

    if (!this.Options.provider) {
      throw new ResolveException(`${this.Kind} ${this.Options.name} has no backend fs configured, set 'provider' option to name of registered fs provider`);
    }

    if (this.Options.provider === this.Options.name) {
      throw new ResolveException(`${this.Kind} ${this.Options.name} cannot use itself as backend fs`);
    }

    // throws ResolveException when backend fs is not registered
    this.Provider = getFs(this.Options.provider);
  }

  public resolvePath(path: string): string {
    return this.Provider.resolvePath(path);
  }

  // `ext` must be forwarded: callers such as fsS3.download() pass extname(path) so the
  // downloaded copy keeps its extension, and consumers pick behaviour from it.
  public tmppath(ext?: string): string {
    return this.Provider.tmppath(ext);
  }

  protected doDownload(path: string): Promise<string> {
    return this.Provider.download(path);
  }

  protected doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    return this.Provider.upload(srcPath, destPath, options);
  }

  protected override doHash(path: string, algo?: string): Promise<string> {
    return this.Provider.hash(path, algo);
  }

  protected override doMetadata(path: string): Promise<IFileInfo> {
    return this.Provider.metadata(path);
  }

  protected doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    return this.Provider.read(path, encoding);
  }

  protected doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    return this.Provider.readStream(path, encoding);
  }

  protected doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    return this.Provider.write(path, data, encoding);
  }

  protected doWriteStream(path: string, readStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<WriteStream | PassThrough> {
    return readStream ? this.Provider.writeStream(path, readStream, options) : this.Provider.writeStream(path, options);
  }

  protected doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    return this.Provider.append(path, data, encoding);
  }

  protected doExists(path: string): Promise<boolean> {
    return this.Provider.exists(path);
  }

  protected doDirExists(path: string): Promise<boolean> {
    return this.Provider.dirExists(path);
  }

  protected doStat(path: string): Promise<IStat> {
    return this.Provider.stat(path);
  }

  protected doIsDir(path: string): Promise<boolean> {
    return this.Provider.isDir(path);
  }

  protected doList(path: string): Promise<string[]> {
    return this.Provider.list(path);
  }

  protected override doHasEntries(path: string): Promise<boolean> {
    return this.Provider.hasEntries(path);
  }

  protected doMkdir(path: string): Promise<void> {
    return this.Provider.mkdir(path);
  }

  protected doRm(path: string): Promise<void> {
    return this.Provider.rm(path);
  }

  protected doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    return this.Provider.copy(path, dest, dstFs);
  }

  protected doMove(oldPath: string, newPath: string, dstFs?: fs): Promise<void> {
    return this.Provider.move(oldPath, newPath, dstFs);
  }

  protected doRename(oldPath: string, newPath: string): Promise<void> {
    return this.Provider.rename(oldPath, newPath);
  }

  // The base class defaults the destination to this provider (zipDestination), not the backend, so
  // IZipResult.fs names this provider.
  protected doZip(path: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    return this.Provider.zip(path, dstFs, dstFile);
  }

  protected doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    return this.Provider.unzip(srcPath, destPath, dstFs);
  }

  protected doSignedUrl(path: string, opts: { until?: DateTime; disposition?: string }): Promise<string> {
    return this.Provider.signedUrl(path, opts);
  }
}
