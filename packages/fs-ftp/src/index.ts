import { OptionsSchema } from '@spinajs/configuration';
import { Autoinject, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { fs, fsWrapper, IStat, IZipResult, FileSystem, FileInfoService, FileHasher, FsTarget, FsTargetSpec, IFileInfo } from '@spinajs/fs';
import { Client, FileInfo, FTPError } from 'basic-ftp';
import path from 'path';
import { errorMessage, InvalidArgument, InvalidOperation, IOFail, MethodNotImplemented, ResourceDuplicated } from '@spinajs/exceptions';
import { DateTime } from 'luxon';
import { PassThrough, Readable } from 'stream';
import { finished } from 'stream/promises';
import type { IFsUploadOptions, IWriteStreamOptions } from '@spinajs/fs';

export interface IFtpConfig {
  host: string;
  port: number;
  /** Without it basic-ftp logs in as anonymous. */
  user?: string;
  /** Without it basic-ftp sends guest. */
  password?: string;
  /** `true`: explicit FTPS (AUTH TLS). `'implicit'`: TLS from the first byte, usually on port 990. */
  secure?: boolean | 'implicit';
  logVerbose: boolean;
  name: string;
}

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
  required: ['host'],
  properties: {
    // basic-ftp connects to localhost when it gets no host
    host: { type: 'string', minLength: 1 },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 21 },
    user: { type: 'string' },
    password: { type: 'string' },
    // The const has no type: a string type there would turn true into 'true'.
    secure: { anyOf: [{ const: 'implicit' }, { type: 'boolean' }], default: false },
    logVerbose: { type: 'boolean', default: false },
    // fsService reads it from every entry, to order the providers
    provider: { type: 'string', minLength: 1 },
  },
})
export class fsFTP extends fs {
  @Logger('fs')
  protected Logger: Log;

  @Autoinject()
  protected FileInfo: FileInfoService;

  /**
   * File system for temporary files
   */
  @FileSystem('fs-temp')
  protected TempFs: fs;

  protected FtpClient: Client;

  /** Settles when the last task given to `_atRoot()` is over. */
  protected LastTask: Promise<unknown> = Promise.resolve();

  /**
   * Name of provider. We can have multiple providers of the same type but with different options.
   * Also used in InjectService decorator for mapping
   */
  public get Name(): string {
    return this.Options.name;
  }

  constructor(public Options: IFtpConfig) {
    super();
  }

  protected async _ensureDir(dir: string) {
    const dstDir = path.dirname(dir);
    await this.FtpClient.ensureDir(dstDir);
    await this._setWorkingDir(dir);
  }

  protected async _setWorkingDir(dir: string) {
    const dstDir = path.dirname(dir);
    await this.FtpClient.cd(dstDir === '.' || dstDir.startsWith('/') ? dstDir : `/${dstDir}`);
  }

  /**
   * Runs `task` from the root directory once every earlier task is over: basic-ftp closes the connection when two
   * commands overlap. Opens a closed connection again first. A task must not call a public file method of this provider,
   * it would wait for itself.
   */
  protected _atRoot<T>(task: () => Promise<T>): Promise<T> {
    const run = this.LastTask.then(async () => {
      if (this.FtpClient.closed) {
        await this._connect();
      }
      await this._restoreRootDir();
      return task();
    });
    this.LastTask = run.catch(() => undefined);
    return run;
  }

  protected async _connect(): Promise<void> {
    if (!this.resolved) {
      throw new InvalidOperation(`fs ftp ${this.Name} is disposed`);
    }

    try {
      await this.FtpClient.access({
        host: this.Options.host,
        port: this.Options.port,
        user: this.Options.user,
        password: this.Options.password,
        secure: this.Options.secure,
      });
    } catch (e) {
      // after a refused login the connection is still open and would pass for a usable one
      this.FtpClient.close();
      throw new IOFail(`Cannot connect to ftp server: ${errorMessage(e)}`);
    }

    this.Logger.info({ host: this.Options.host, port: this.Options.port }, 'Connected to ftp server at ${host}:${port}');
  }

  protected async _restoreRootDir() {
    const pwd = await this.FtpClient.pwd();
    if (pwd !== '/') {
      const paths = pwd.split('/');
      for (let index = 0; index < paths.length; index++) {
        await this.FtpClient.cd('..');
      }
    }
  }

  public async resolve() {
    
    await super.resolve();

    this.FtpClient = new Client();
    this.FtpClient.ftp.verbose = this.Options.logVerbose;

    // replacing log() drops basic-ftp's own verbose check, so it is repeated here
    this.FtpClient.ftp.log = (msg) => {
      if (this.FtpClient.ftp.verbose) {
        this.Logger.debug(msg);
      }
    };

    this.FtpClient.trackProgress((info) => {
      this.Logger.debug(
        { ...(info.name ? { file: info.name } : { command: info.type }), bytes: info.bytes, bytesOverall: info.bytesOverall },
        'Progress - ${?file}file: ${file}${/file}${?command}command: ${command}${/command}, transferred: ${bytes} of total ${bytesOverall} bytes',
      );
    });

    await this._connect();
  }

  public async dispose(): Promise<void> {
    this.resolved = false;
    this.FtpClient?.close();
    await super.dispose();
  }

  // basic-ftp refuses such a command only after it marked the connection as busy, and the next call then closes it.
  protected runAction<R>(
    action: string,
    targets: readonly FsTargetSpec[],
    args: unknown[],
    impl: (targets: readonly FsTarget[], args: unknown[]) => Promise<R>,
    opts?: { stream?: boolean },
  ): Promise<R> {
    const refused = targets.find((t) => (t.fs ?? this) === this && /[\r\n]/.test(t.path));
    if (refused) {
      return Promise.reject(new InvalidArgument(`fs path ${JSON.stringify(refused.path)} contains a line break, which FTP cannot send`, 'path'));
    }
    return super.runAction(action, targets, args, impl, opts);
  }

  /**
   *
   * Tries to download file to local filesystem, then returns local filesystem path.
   * Native implementation simply returns local path and does nothing.
   *
   * @param path - file to download
   */
  protected async doDownload(p: string): Promise<string> {
    const tmpName = this.TempFs.tmppath(path.extname(p));

    await this._atRoot(async () => {
      await this._setWorkingDir(p);

      const wStream = await this.TempFs.writeStream(tmpName);
      try {
        await this.FtpClient.downloadTo(wStream, path.basename(p));
      } catch (err) {
        // the stream may still be opening the file: removed before that, it would come back
        await finished(wStream.destroy()).catch(() => undefined);
        await this.TempFs.rm(tmpName).catch((error: unknown) => this.Logger.warn({ error, tmpName }, 'Cannot remove the partial download ${tmpName}'));
        throw err;
      }
    });

    this.Logger.debug({ path: p, tmpName }, 'Downloaded file ${path} to ${tmpName}');

    return tmpName;
  }

  /**
   * read all content of file
   */
  protected async doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const tmpName = await this.download(path);

    try {
      return await this.TempFs.read(tmpName, encoding);
    } finally {
      await this.TempFs.rm(tmpName);
    }
  }

  /**
   * Streams a temp copy: an unread stream straight from the server would hold the connection.
   */
  protected async doReadStream(p: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    const tmpName = await this.download(p);
    const remove = () => this.TempFs.rm(tmpName).catch((error: unknown) => this.Logger.warn({ error, tmpName }, 'Cannot remove the temp file ${tmpName}'));

    try {
      const stream = await this.TempFs.readStream(tmpName, encoding);
      return stream.once('close', () => void remove());
    } catch (err) {
      await remove();
      throw err;
    }
  }

  /**
   * Write to file string or buffer
   */
  protected async doWrite(dstPath: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    await this._atRoot(async () => {
      await this._ensureDir(dstPath);
      await this.FtpClient.uploadFrom(Readable.from(this._bytes(data), { encoding }), path.basename(dstPath));
    });
  }

  /**
   * @param path
   * @param data
   * @param encoding
   */
  protected async doAppend(dstPath: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    await this._atRoot(async () => {
      await this._ensureDir(dstPath);

      // use the FTP APPE command ( appendFrom ) so data is appended to the existing
      // remote file. After _ensureDir the working dir is the file's parent, so the
      // remote target must be the basename.
      await this.FtpClient.appendFrom(Readable.from(this._bytes(data), { encoding }), path.basename(dstPath));
    });
  }

  // Readable.from emits a string or a Buffer as one chunk but iterates any other Uint8Array byte by byte.
  protected _bytes(data: string | Uint8Array): string | Buffer {
    return typeof data === 'string' || Buffer.isBuffer(data) ? data : Buffer.from(data);
  }

  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    await this._atRoot(async () => {
      // FTP has no create-if-absent: another client can still create the file between this check and the upload
      if (options?.exclusive) {
        if ((await this._findEntry(destPath))?.isFile) {
          throw new ResourceDuplicated(`Cannot upload ${srcPath}, ${destPath} already exists`);
        }
        await this._restoreRootDir();
      }

      await this._ensureDir(destPath);

      // upload under the destination file name, not the source name. _ensureDir has
      // already switched into destPath's parent directory, so pass the destination basename.
      await this.FtpClient.uploadFrom(srcPath, path.basename(destPath));
    });
  }

  protected async doWriteStream(_path: string, _readStream: NodeJS.ReadableStream | undefined, _options: IWriteStreamOptions): Promise<PassThrough> {
    throw new MethodNotImplemented('fs ftp does not support writing streams');
  }

  /**
   * Checks if file existst
   * @param path - path to check
   */
  protected async doExists(p: string): Promise<boolean> {
    const result = await this.stat(p);
    return result?.IsFile ?? false;
  }

  protected async doDirExists(p: string): Promise<boolean> {
    return this.doIsDir(p);
  }

  /**
   * Copy file to another location of fs
   *
   * FTP implementation does not support copying locally, so we must download it locally, then copy onto ftp server
   *
   * @param path - src path
   * @param dest - dest path
   * @param dstFs - destination file system ( optional )
   */
  protected async doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    await this.refuseSameFile(path, dest, dstFs ?? this);
    let tmpFile = '';

    try {
      tmpFile = await this.download(path);
      if (dstFs) {
        await dstFs.upload(tmpFile, dest);
      } else {
        await this.upload(tmpFile, dest);
      }
    } finally {
      if (tmpFile) {
        await this.TempFs.rm(tmpFile);
      }
    }
  }

  /**
   * Copy file to another location and deletes src file
   */
  protected async doMove(oldPath: string, newPath: string, dstFs?: fs): Promise<void> {
    if (dstFs) {
      await this.refuseSameFile(oldPath, newPath, dstFs);
      let tmpFile = '';
      try {
        tmpFile = await this.download(oldPath);
        await dstFs.upload(tmpFile, newPath);
        await this.rm(oldPath);
      } finally {
        if (tmpFile) {
          await this.TempFs.rm(tmpFile);
        }
      }
    } else {
      // rename also can move file betwen directories
      await this.rename(oldPath, newPath);
    }
  }

  /** Another provider entry for this server, or a wrapper around one, can lead to the file that is copied. */
  protected async refuseSameFile(path: string, dest: string, dstFs: fs): Promise<void> {
    if (await this.isSameFile(path, dest, dstFs)) {
      throw new IOFail(`Cannot copy or move ${path} to ${dest} in ${dstFs.Name}, they are the same file on ftp server ${this.Options.host}`);
    }
  }

  protected async isSameFile(path: string, dest: string, dstFs: fs): Promise<boolean> {
    if (dstFs instanceof fsFTP) {
      const other = dstFs.Options;
      if (other.host.toLowerCase() !== this.Options.host.toLowerCase() || other.port !== this.Options.port) {
        return false;
      }
      // The login decides the root, so only the same account names one file by one path.
      if (other.user === this.Options.user) {
        return dest === path;
      }
    } else if (!(dstFs instanceof fsWrapper)) {
      return false;
    }

    // Another account may share the root, and a wrapper may map paths: the listings are compared.
    if (!(await dstFs.exists(dest))) {
      return false;
    }
    // One after the other: a wrapper around this provider shares its connection.
    const source = await this.stat(path);
    const target = await dstFs.stat(dest);
    // basic-ftp fills modifiedAt only from MLSD; rawModifiedAt is always set (to the minute under LIST)
    const raw = (s: IStat) => (s.AdditionalData instanceof FileInfo ? s.AdditionalData.rawModifiedAt : undefined);
    // doStat() answers null for a missing path
    return (
      source?.IsFile === true &&
      source.Size === target.Size &&
      source.ModifiedTime?.toISO() === target.ModifiedTime?.toISO() &&
      raw(source) === raw(target)
    );
  }

  /**
   * Change name of a file
   */
  protected async doRename(oldPath: string, newPath: string): Promise<void> {
    await this._atRoot(() => this.FtpClient.rename(oldPath, newPath));
  }

  /**
   *
   * Deletes file, or dir recursively & all contents inside
   *
   * @param path - file or dir to remove
   */
  protected async doRm(p: string): Promise<void> {
    await this._atRoot(async () => {
      const entry = await this._findEntry(p);
      // rejects for a missing folder: _findEntry() then stays in the root, where the same name can be another file
      await this._setWorkingDir(p);

      if (entry?.isDirectory) {
        await this.FtpClient.removeDir(path.basename(p));
      } else {
        await this.FtpClient.remove(path.basename(p));
      }
    });
  }

  /**
   *
   * Creates directory, recursively
   *
   */
  protected async doMkdir(dir: string): Promise<void> {
    await this._atRoot(() => this.FtpClient.ensureDir(dir));
  }

  protected async doIsDir(dir: string): Promise<boolean> {
    // no listing has an entry for the root
    if (dir === '') {
      return true;
    }

    const stat = await this.stat(dir);
    return stat?.IsDirectory ?? false;
  }

  /** The entry of `file` in the listing of its folder, undefined when there is no such entry or folder. */
  protected async _findEntry(file: string): Promise<FileInfo | undefined> {
    try {
      await this._setWorkingDir(file);
    } catch (err) {
      if (err instanceof FTPError && err.code === 550) {
        return undefined;
      }
      throw err;
    }

    // LIST <dir> returns the directory's content, not its own entry, so list the parent
    const files = await this.FtpClient.list();
    return files.find((f) => f.name === path.basename(file));
  }

  /**
   * Returns file statistics, not all fields may be accesible
   */
  protected async doStat(file: string): Promise<IStat> {
    const found = await this._atRoot(() => this._findEntry(file));
    if (found) {
      return {
        IsDirectory: found.isDirectory,
        IsFile: found.isFile,
        Size: found.size,
        AccessTime: undefined,
        ModifiedTime: DateTime.fromJSDate(found.modifiedAt!),
        CreationTime: undefined,
        AdditionalData: found,
      };
    }

    return null as any;
  }

  public tmppath(): string {
    throw new MethodNotImplemented('fs ftp does not support temporary paths');
  }

  /**
   * List content of directory
   *
   * @param path - path to directory
   */
  protected async doList(dir: string): Promise<string[]> {
    const files = await this._atRoot(async () => {
      await this.FtpClient.cd(path.dirname(dir));
      return this.FtpClient.list(path.basename(dir));
    });
    return files.map((f) => f.name);
  }

  /**
   * Downloads the zip to the local temp fs and extracts it there.
   * Destination fs must be a local-path filesystem ( defaults to the temp fs ) -
   * extracting directly onto the ftp server is not supported.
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
   * Downloads given remote files to the local temp fs and zips them there.
   * Result is created on dstFs ( defaults to the temp fs ). Entry names are the
   * remote paths.
   */
  protected async doZip(sources: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    const paths = Array.isArray(sources) ? sources : [sources];
    const downloaded: [string, string][] = [];

    try {
      for (const entry of paths) {
        const remote = Array.isArray(entry) ? entry[0] : entry;
        const entryName = Array.isArray(entry) ? entry[1] : entry;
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

  protected async doHash(p: string, algo?: string): Promise<string> {
    const local = await this.download(p);

    try {
      return await DI.resolve<FileHasher>(FileHasher, [algo]).hash(local);
    } finally {
      await this.TempFs.rm(local);
    }
  }

  protected async doMetadata(p: string): Promise<IFileInfo> {
    const local = await this.download(p);

    try {
      return await this.FileInfo.getInfo(local);
    } finally {
      await this.TempFs.rm(local);
    }
  }

  public resolvePath(_path: string): string {
    throw new MethodNotImplemented('fs ftp does not support path resolving');
  }
}
