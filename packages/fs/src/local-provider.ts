/* eslint-disable security/detect-non-literal-fs-filename */
import { IOFail, ResourceDuplicated } from '@spinajs/exceptions';
import { constants, createReadStream, createWriteStream, existsSync, readFileSync, Stats, WriteStream } from 'fs';
import { rm, stat, readdir, rename, mkdir, access, open, appendFile, readFile, copyFile, lstat, realpath } from 'node:fs/promises';
import { DateTime } from 'luxon';
import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { fs, IFsLocalOptions, IFsUploadOptions, IStat, IWriteStreamOptions, IZipResult } from './interfaces.js';
import { basename, dirname, isAbsolute, join, parse, relative, resolve as pathResolve } from 'path';
import { Log, Logger } from '@spinajs/log-common';
import type { Archiver } from 'archiver';
import type { File, Open } from 'unzipper';
import type {} from './typings/unzipper.js';
import { cp, FileHandle } from 'fs/promises';
import { finished, PassThrough, Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { onceAsync, toArray } from '@spinajs/util';
import { getFs } from './helpers.js';
import { FS_NATIVE_OPTIONS_SCHEMA } from './schemas/provider-options.js';
import { archiveEntryTarget, findEndRecord, isWithin } from './archive.js';

const loadArchiver = onceAsync(() => import('archiver'));
const loadUnzipper = onceAsync(() => import('unzipper'));

// Positional reads: unzipper destroys each entry's stream, and destroying a FileHandle stream closes the handle.
function rangeStream(handle: FileHandle, start: number, end: number): Readable {
  let position = start;
  const fill = async (stream: Readable, size: number) => {
    const length = Math.min(size, end - position);
    if (length <= 0) {
      stream.push(null);
      return;
    }
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(length), 0, length, position);
    position += bytesRead;
    stream.push(bytesRead > 0 ? buffer.subarray(0, bytesRead) : null);
  };

  return new Readable({
    read(size) {
      fill(this, size).catch((err: unknown) => this.destroy(err instanceof Error ? err : new IOFail(String(err))));
    },
  });
}

/**
 * Extracts the zip file `srcPath` into `destination`. Every entry of the central directory is checked before the first
 * one is written, and each is written to its checked path, never to the name its local header carries (it may differ).
 *
 * @param archive - the archive's name in errors
 * @throws IOFail when the archive cannot be read, an entry is refused (see {@link archiveEntryTarget}) or a write fails
 */
async function extractArchive(archive: string, srcPath: string, destination: string, openArchive: typeof Open): Promise<void> {
  // one handle for the directory and every entry: unzipper's Open.file reopens the file per entry, 4 to 6 times slower
  const handle = await open(srcPath, 'r').catch((err: unknown) => {
    throw new IOFail(`Cannot read zip file ${archive}`, err);
  });

  try {
    let entries: File[];
    try {
      entries = await readCentralDirectory(handle, openArchive);
    } catch (err) {
      throw new IOFail(`Cannot read zip file ${archive}`, err);
    }

    const targets = entries.map((entry) => ({ entry, ...archiveEntryTarget(archive, destination, entry) }));

    let realRoot: string;
    try {
      await mkdir(destination, { recursive: true });
      realRoot = await realpath(destination);
    } catch (err) {
      throw new IOFail(`Cannot unzip ${archive}: cannot create the destination ${destination}`, err);
    }

    for (const { entry, target, isDirectory } of targets) {
      await assertNoLinkOnDisk(archive, entry.path, realRoot, target, isDirectory);
      await writeEntry(archive, entry, target, isDirectory);
    }
  } finally {
    await handle.close();
  }
}

async function readCentralDirectory(handle: FileHandle, openArchive: typeof Open): Promise<File[]> {
  const { size } = await handle.stat();
  // unzipper looks for the end record in the last 80 bytes only, so a comment over 58 bytes hid it
  const tail = Buffer.alloc(Math.min(size, 22 + 0xffff));
  await handle.read(tail, 0, tail.length, size - tail.length);
  const end = findEndRecord(tail, size - tail.length);
  if (end === -1) throw new IOFail('no end of central directory record');

  const directory = await openArchive.custom(
    {
      size: () => Promise.resolve(size),
      stream: (start, length) => rangeStream(handle, start, length ? Math.min(start + length, size) : size),
    },
    { tailSize: tail.length - end },
  );
  return directory.files;
}

// Names were checked; this checks real paths, for links that were on disk before the unzip. A link swapped in between
// this check and the write is not caught: whoever can write into the destination during the unzip is out of scope.
async function assertNoLinkOnDisk(archive: string, entryPath: string, realRoot: string, target: string, isDirectory: boolean): Promise<void> {
  const refuse = (reason: string) => new IOFail(`Cannot unzip ${archive}: entry ${JSON.stringify(entryPath)} ${reason}`);
  const own = await lstat(target).catch(() => undefined);
  if (own?.isSymbolicLink()) throw refuse('is a link on disk');

  let existing = isDirectory ? target : dirname(target);
  for (;;) {
    const real = await realpath(existing).catch(() => undefined);
    if (real !== undefined) {
      if (!isWithin(realRoot, real)) throw refuse('resolves outside the destination through a link on disk');
      return;
    }
    if (dirname(existing) === existing) return;
    existing = dirname(existing);
  }
}

async function writeEntry(archive: string, entry: File, target: string, isDirectory: boolean): Promise<void> {
  let opened = false;
  try {
    if (isDirectory) {
      await mkdir(target, { recursive: true });
      return;
    }
    await mkdir(dirname(target), { recursive: true });
    const out = createWriteStream(target).once('open', () => {
      opened = true;
    });
    await pipeline(entry.stream(), out);
  } catch (err) {
    // the file this entry opened is empty or cut short; a file it never opened is not its to remove
    if (opened) await rm(target, { force: true }).catch(() => undefined);
    throw new IOFail(`Cannot unzip ${archive}: cannot write entry ${JSON.stringify(entry.path)}`, err);
  }
}

/** Pipes `source` into a stream of writeStream() and resolves on its 'close': a remote upload can still fail after 'finish'. */
async function pipeToClose(source: Readable, target: Writable): Promise<void> {
  const closed = new Promise<void>((resolve, reject) => {
    target.on('error', reject);
    target.once('close', () => resolve());
  });
  closed.catch(() => undefined);
  await pipeline(source, target);
  await closed;
}

/**
 * Abstract layer for file operations.
 * Basic implementation is just wrapper for native node fs functions
 *
 * It allows to wrap other libs eg. aws s3, ftp
 * and inject it into code without changing logic that use them.
 *
 * All failures are surfaced as IOFail ( the original error is preserved as the
 * inner cause ). When basePath is set, all paths are sandboxed to it - resolved
 * paths escaping basePath ( eg. via `..` ) throw IOFail.
 */
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema(FS_NATIVE_OPTIONS_SCHEMA)
export class fsNative<T extends IFsLocalOptions> extends fs {
  @Logger('fs')
  protected Logger: Log;

  /**
   * Name of provider. We can have multiple providers of the same type but with different options.
   * Also used in InjectService decorator for mapping
   */
  public get Name(): string {
    return this.Options.name;
  }

  // resolvePath leaves relative paths to the cwd when no basePath is set; WORKSPACE_ROOT_PATH only names the dir resolve() creates.
  public get BasePath(): string | undefined {
    return pathResolve(this.Options.basePath ?? '');
  }

  protected zipDestination(): fs {
    return getFs('fs-temp');
  }

  constructor(public Options: T) {
    super();

    if (!this.Options) {
      throw new IOFail('Options for fs provider not provided, cannot create fs provider instance');
    }
  }

  public async resolve() {
    await super.resolve();

    // canonicalize configured base path once - a relative basePath would otherwise
    // resolve against cwd at every call ( and self-join in checks below )
    if (this.Options.basePath) {
      this.Options.basePath = pathResolve(this.Options.basePath);
    }

    const basePath = this.Options.basePath ?? process.env.WORKSPACE_ROOT_PATH ?? process.cwd();

    this.Logger.info({ provider: this.Options.name, basePath }, 'Initializing file provider ${provider} with base path ${basePath}');

    // check the raw path - this.exists() would resolve it against basePath again
    if (!existsSync(basePath)) {
      this.Logger.warn(
        { basePath, provider: this.Options.name },
        'Base path ${basePath} for file provider ${provider} not exists, trying to create base folder',
      );

      // use the computed base path - Options.basePath may be undefined when the
      // env / cwd fallback was taken
      await mkdir(basePath, { recursive: true });

      this.Logger.success({ basePath }, 'Base path ${basePath} created');
    }
  }

  /**
   *
   * Tries to download file to local filesystem, then returns local filesystem path.
   * Native implementation simply returns local path and does nothing.
   *
   * @param path - file to download
   */
  protected async doDownload(path: string): Promise<string> {
    const p = this.readPath(path);
    const exists = await this.exists(path);
    if (!exists) {
      throw new IOFail(`file ${p} does not exists`);
    }
    return p;
  }

  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions) {
    if (!existsSync(srcPath)) {
      throw new IOFail(`file ${srcPath} does not exists`);
    }

    const dPath = this.resolvePath(destPath);

    try {
      if (options?.exclusive) {
        // cp() stats the target before copying, so two exclusive uploads could both pass; COPYFILE_EXCL is atomic
        await mkdir(dirname(dPath), { recursive: true });
        await copyFile(srcPath, dPath, constants.COPYFILE_EXCL);
      } else {
        // cp creates missing destination parent directories itself
        await cp(srcPath, dPath, { force: true, recursive: true });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ResourceDuplicated(`Cannot upload ${srcPath}, ${dPath} already exists`, err);
      }
      throw new IOFail(`Cannot upload ${srcPath} to ${dPath}`, err);
    }
  }

  /**
   * read all content of file
   */
  protected async doRead(path: string, encoding?: BufferEncoding) {
    const p = this.resolvePath(path);

    try {
      // no encoding -> raw Buffer. Defaulting to 'binary' ( latin1 ) would return
      // a string and corrupt binary data for callers expecting a Buffer.
      return await readFile(p, { encoding: encoding ?? null });
    } catch (err) {
      throw new IOFail(`Cannot read file ${path}`, err);
    }
  }

  protected async doReadStream(path: string, encoding?: BufferEncoding) {
    const p = this.resolvePath(path);

    // fail fast with a consistent error - otherwise the error surfaces asynchronously
    // on the returned stream. NOTE: runtime read failures are still stream errors.
    if (!(await this.exists(path))) {
      throw new IOFail(`Cannot read file ${path}, file does not exists`);
    }
    if (await this.isDir(path)) {
      throw new IOFail(`Cannot read file "${path}", it is a directory`);
    }

    return createReadStream(p, encoding ? { encoding } : {});
  }

  /**
   * Write to file string or buffer
   */
  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding) {
    const p = this.resolvePath(path);

    let fHandle: FileHandle;
    try {
      fHandle = await open(p, 'w');
    } catch (err) {
      throw new IOFail(`Cannot open file ${path} for writing`, err);
    }

    try {
      await fHandle.writeFile(data, { encoding });

      // flush to disk so data is durable before success is reported
      await fHandle.sync();
    } catch (err) {
      throw new IOFail(`Cannot write to file ${path}`, err);
    } finally {
      // close must ALWAYS run and must never mask the original error
      await fHandle.close().catch(() => {});
    }
  }

  protected async doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const p = this.resolvePath(path);

    try {
      await appendFile(p, data, encoding);
    } catch (err) {
      throw new IOFail(`Cannot append to file ${path}`, err);
    }
  }

  /** `options.exclusive` creates missing parent dirs and opens with 'wx', as doUpload's exclusive branch does with COPYFILE_EXCL. */
  protected async doWriteStream(path: string, rStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<WriteStream> {
    const p = this.resolvePath(path);
    const streamOptions = options.encoding ? { encoding: options.encoding } : {};
    const stream = options.exclusive ? await this.exclusiveWriteStream(path, p, streamOptions) : createWriteStream(p, streamOptions);

    // pipe ANY readable stream, not only fs.ReadStream instances - the contract accepts
    // NodeJS.ReadableStream ( PassThrough, http/s3 bodies etc. ), instanceof would
    // silently skip those and stall the caller
    if (rStream) {
      // pipe() forwards neither a source error nor a source that closes before its end -
      // without this the write stream stays open and the caller waiting for 'close' hangs
      finished(rStream, { writable: false }, (err) => {
        if (err) stream.destroy(err instanceof Error ? err : new IOFail(String(err)));
      });
      rStream.pipe(stream);
    }

    return stream;
  }

  private async exclusiveWriteStream(path: string, fullPath: string, streamOptions: { encoding?: BufferEncoding }): Promise<WriteStream> {
    const handle = await this.openExclusive(path, fullPath);
    try {
      return handle.createWriteStream(streamOptions);
    } catch (err) {
      // 'wx' already created the file: left behind, it would refuse every later exclusive write of this key.
      await handle.close().catch(() => {});
      await rm(fullPath, { force: true }).catch(() => {});
      throw new IOFail(`Cannot write to file ${path}`, err);
    }
  }

  private async openExclusive(path: string, fullPath: string): Promise<FileHandle> {
    // A separate step: mkdir reports a parent that is a file as EEXIST (ENOTDIR for a deeper ancestor on Linux),
    // which must not read as "the target exists".
    try {
      await mkdir(dirname(fullPath), { recursive: true });
    } catch (err) {
      throw new IOFail(`Cannot create the directory of ${path}`, err);
    }

    try {
      return await open(fullPath, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ResourceDuplicated(`Cannot write ${path}, it already exists`, err);
      }
      throw new IOFail(`Cannot open file ${path} for writing`, err);
    }
  }

  /**
   * Checks if file existst
   * @param path - path to check
   */
  protected async doExists(path: string) {
    try {
      await access(this.readPath(path), constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  protected async doDirExists(path: string) {
    return this.isDir(path);
  }

  /**
   * Copy file or dir to another location
   * @param path - src path
   * @param dest - dest path
   */
  protected async doCopy(path: string, dest: string, dstFs?: fs) {
    const sPath = this.resolvePath(path);
    const exists = await this.exists(path);
    if (!exists) {
      throw new IOFail(`File ${path} not exists`);
    }

    if (dstFs) {
      await dstFs.upload(sPath, dest);
    } else {
      const dPath = this.resolvePath(dest);

      try {
        await cp(sPath, dPath, {
          recursive: true,
          force: true,
        });
      } catch (err) {
        throw new IOFail(`Cannot copy ${path} to ${dest}`, err);
      }
    }
  }

  /**
   * Copy file to another location and deletes src file
   */
  protected async doMove(oldPath: string, newPath: string, dstFs?: fs) {
    const oPath = this.resolvePath(oldPath);

    if (dstFs) {
      await dstFs.upload(oPath, newPath);
      await this.rm(oldPath);
      return;
    }

    const nPath = this.resolvePath(newPath);

    // rename does not create missing destination directories - align with copy
    // ( cp creates them ). Failures here are ignored, rename reports the real error.
    await mkdir(dirname(nPath), { recursive: true }).catch(() => {});

    try {
      await this._rename(oPath, nPath);
    } catch (err) {
      // rename cannot cross devices / mounts ( eg. C: -> D:, docker volumes ) -
      // fall back to copy + delete
      if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
        await cp(oPath, nPath, { recursive: true, force: true });
        await this.rm(oldPath);
        return;
      }

      throw new IOFail(`Cannot move ${oldPath} to ${newPath}`, err);
    }
  }

  /**
   * Change name of a file
   */
  protected async doRename(oldPath: string, newPath: string) {
    const oPath = this.resolvePath(oldPath);
    const nPath = this.resolvePath(newPath);

    try {
      await this._rename(oPath, nPath);
    } catch (err) {
      throw new IOFail(`Cannot rename ${oldPath} to ${newPath}`, err);
    }
  }

  /**
   * Native rename seam - extracted so move/rename logic ( eg. EXDEV fallback )
   * can be tested without a real cross-device setup.
   */
  protected _rename(oldPath: string, newPath: string): Promise<void> {
    return rename(oldPath, newPath);
  }

  /**
   *
   * Deletes file OR
   * Deletes dir recursively & all contents inside
   *
   * @param path - dir to remove
   */
  protected async doRm(path: string) {
    const p = this.resolvePath(path);

    try {
      await rm(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 1000 });
    } catch (err) {
      throw new IOFail(`Cannot remove ${path}`, err);
    }
  }

  /**
   *
   * Creates directory, recursively
   *
   * @param path - directory to create
   */
  protected async doMkdir(path: string) {
    const p = this.resolvePath(path);

    try {
      await mkdir(p, { recursive: true });
    } catch (err) {
      throw new IOFail(`Cannot create directory ${path}`, err);
    }
  }

  /**
   * Returns file statistics, not all fields may be accesible
   */
  protected async doStat(path: string): Promise<IStat> {
    const p = this.readPath(path);

    try {
      return this.toStatEntry(await stat(p));
    } catch (err) {
      throw err instanceof IOFail ? err : new IOFail(`Cannot stat ${path}`, err);
    }
  }

  /**
   * Maps native fs.Stats onto IStat.
   *
   * birthtime is the creation time; ctime is inode CHANGE time and would reset
   * file age on chmod / rename ( breaks temp fs cleanup ageing ). Defensive:
   * some filesystems report epoch 0 when birthtime is unsupported - fall back
   * to mtime so age-based logic does not treat files as infinitely old.
   */
  protected toStatEntry(result: Stats): IStat {
    const birth = result.birthtime && result.birthtime.getTime() > 0 ? result.birthtime : result.mtime;

    return {
      IsDirectory: result.isDirectory(),
      IsFile: result.isFile(),
      CreationTime: DateTime.fromJSDate(birth),
      ModifiedTime: DateTime.fromJSDate(result.mtime),
      AccessTime: DateTime.fromJSDate(result.atime),
      Size: result.size,
    };
  }

  public tmppath(ext?: string): string {
    // without basePath relative paths resolve against cwd, so the temp path does too
    return pathResolve(this.Options.basePath ?? '', super.tmpname(ext));
  }

  /**
   * List content of directory
   *
   * @param path - path to directory
   */
  protected async doList(path: string) {
    const p = this.readPath(path);

    try {
      return await readdir(p);
    } catch (err) {
      throw new IOFail(`Cannot list directory ${path}`, err);
    }
  }

  protected async doUnzip(path: string, destPath: string, dstFs: fs) {
    const srcPath = this.resolvePath(path);

    if (!(await this.exists(path))) {
      throw new IOFail(`Cannot unzip, file ${path} does not exists`);
    }

    const dst = dstFs.resolvePath(destPath);
    const { default: unzipper } = await loadUnzipper();

    // unzipper.Extract streams the local headers, which do not say which entries are links
    await extractArchive(path, srcPath, dst, unzipper.Open);

    return dst;
  }

  protected async doIsDir(path: string): Promise<boolean> {
    try {
      const pStat = await this.stat(path);
      return pStat.IsDirectory ?? false;
    } catch {
      return false;
    }
  }

  protected async doZip(path: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    const paths = toArray(path as any) as (string | string[])[];

    await this.assertSourcesExist(paths);

    const fs = dstFs;
    const outFile = dstFile;
    const { default: archiver } = await loadArchiver();
    const wStream = await fs.writeStream(outFile);
    const archive = archiver('zip');
    // Between the two, so a failed destination does not destroy the archive: that would leave the source being read open.
    const body = new PassThrough();

    let opened = false;
    wStream.once('open', () => {
      opened = true;
    });

    archive.on('entry', (entry) => {
      this.Logger.trace(
        { entry: entry.name, size: entry.stats?.size, outFile, fsName: fs.Name },
        'Archiving file ${entry}, size: ${size} into ${outFile}, fs: ${fsName}',
      );
    });

    archive.on('progress', (entry) => {
      this.Logger.trace(
        {
          entriesTotal: entry.entries.total,
          entriesProcessed: entry.entries.processed,
          bytesTotal: entry.fs.totalBytes,
          bytesProcessed: entry.fs.processedBytes,
        },
        'Entries ${entriesTotal}/${entriesProcessed}, fs: ${bytesTotal}/${bytesProcessed}',
      );
    });

    const fail = (err: unknown) => body.destroy(err instanceof IOFail ? err : new IOFail('Archiving error', err));

    archive.on('warning', (err) => {
      if (err.code === 'ENOENT') {
        this.Logger.error({ error: err }, 'File not found ( archiving file )');
        return;
      }

      fail(err);
    });

    archive.on('error', fail);
    archive.pipe(body);

    const stored = pipeToClose(body, wStream);
    this.addZipEntries(archive, paths)
      .then(() => archive.finalize())
      .catch(fail);

    try {
      await stored;
    } catch (err) {
      archive.unpipe(body);
      archive.abort();
      // An aborted archiver still reads its current entry to the end and closes it only then.
      archive.resume();

      // Only a file stream emits 'open'. A store that never opened the target may still hold the previous archive there.
      if (opened) {
        await fs.rm(outFile).catch((error: unknown) => this.Logger.warn({ error, outFile }, 'Cannot remove the partial archive ${outFile}'));
      }

      throw err instanceof IOFail ? err : new IOFail(`Cannot write the archive ${outFile}, fs: ${fs.Name}`, err);
    }

    return this.buildZipResult(fs, outFile);
  }

  /**
   * Source path of a zip entry. Entries are either a plain path or a
   * [ sourcePath, entryName ] tuple.
   */
  protected zipEntrySource(entry: string | string[]): string {
    return Array.isArray(entry) ? entry[0] : entry;
  }

  /**
   * Name a zip entry is stored under: the explicit entry name of a tuple
   * ( folders kept ), otherwise the base name of the source path.
   */
  protected zipEntryName(entry: string | string[]): string {
    return Array.isArray(entry) ? entry[1] : basename(entry);
  }

  /**
   * Fails fast with a single clear error listing every missing source, so a
   * missing entry never yields a silently incomplete archive.
   */
  protected async assertSourcesExist(paths: (string | string[])[]): Promise<void> {
    const missing: string[] = [];
    for (const p of paths) {
      const src = this.zipEntrySource(p);
      if (!(await this.exists(src))) {
        missing.push(src);
      }
    }

    if (missing.length > 0) {
      throw new IOFail(`Cannot zip, source path(s) not found: ${missing.join(', ')}`);
    }
  }

  /**
   * Adds every source to the archive under its entry name. A directory is added
   * recursively: under the name of its tuple, or at the archive root for a plain path.
   */
  protected async addZipEntries(archive: Archiver, paths: (string | string[])[]): Promise<void> {
    for (const p of paths) {
      const source = this.zipEntrySource(p);

      if (await this.isDir(source)) {
        archive.directory(this.readPath(source), Array.isArray(p) && this.zipEntryName(p));
        continue;
      }

      archive.file(this.resolvePath(source), { name: this.zipEntryName(p) });
    }
  }

  /**
   * Builds the {@link IZipResult} accessor object for a finished archive.
   *
   * The zip path is resolved against the DESTINATION fs ( outFile is relative
   * to its base path ). Remote destinations may not support path resolving -
   * fall back to the raw name so the accessors still work.
   */
  protected buildZipResult(fs: fs, outFile: string): IZipResult {
    let zipPath = outFile;
    try {
      zipPath = fs.resolvePath(outFile);
    } catch {
      /* keep outFile as-is */
    }

    return {
      fs,
      asFilePath: () => zipPath,
      asStream: (encoding?: BufferEncoding) => createReadStream(zipPath, encoding ? { encoding } : {}),
      asBase64: () => readFileSync(zipPath, { encoding: 'base64' }),
      unlink: async () => await fs.rm(outFile),
    };
  }

  // Without basePath the root is '', which node does not take for the working directory. Only calls that read use this:
  // rm() of the root must not empty the working directory.
  private readPath(path: string): string {
    return this.resolvePath(path) || '.';
  }

  public resolvePath(path: string) {
    if (!this.Options.basePath) return path;

    const base = this.Options.basePath;

    if (isAbsolute(path)) {
      // absolute path already inside basePath is returned as-is. Using
      // path.relative instead of startsWith avoids false positives on sibling
      // directories (eg. basePath `/data/files` and path `/data/files-2/x`)
      // and is separator-safe across platforms.
      const rel = relative(base, path);
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
        return path;
      }

      // fully-qualified paths ( drive letter / UNC on windows ) outside the
      // sandbox are rejected. Rooted-but-driveless paths ( `/x`, `\x` ) are the
      // established "fs root" idiom ( eg. list('/') ) and fall through to be
      // resolved relative to basePath, exactly like join() always treated them.
      const root = parse(path).root;
      if (root !== '/' && root !== '\\') {
        throw new IOFail(`Path ${path} is outside of filesystem base path ( ${base} ), fs: ${this.Options.name}`);
      }
    }

    // join normalizes `..` segments - verify the result still lives inside basePath
    // so relative paths cannot escape the sandbox ( eg. ../../etc/passwd )
    const joined = join(base, path);
    const rel = relative(base, joined);

    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new IOFail(`Path ${path} escapes filesystem base path ( ${base} ), fs: ${this.Options.name}`);
    }

    return joined;
  }
}
