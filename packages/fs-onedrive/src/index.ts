import { open } from 'node:fs/promises';
import { basename, extname, posix } from 'node:path';
import { finished as whenEnded, PassThrough, Readable } from 'node:stream';
import { finished, pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { setTimeout as delay } from 'node:timers/promises';
import { DateTime } from 'luxon';
import { ClientSecretCredential } from '@azure/identity';
import { Client, ClientOptions, GraphError, Middleware, MiddlewareFactory, ResponseType } from '@microsoft/microsoft-graph-client';

import { Autoinject, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { fs, FileHasher, FileInfoService, FileSystem, IFileInfo, IFsUploadOptions, IStat, IWriteStreamOptions, IZipResult } from '@spinajs/fs';
import { Config, OptionsSchema } from '@spinajs/configuration';
import { InvalidArgument, IOFail, MethodNotImplemented, ResourceDuplicated } from '@spinajs/exceptions';
import { IDriveItem, IDriveItemPage, isDriveItem, isGraphStatus, STAT_FIELDS } from './graph.js';
import { bufferSource, DEFAULT_FRAGMENT_SIZE, DEFAULT_SIMPLE_UPLOAD_LIMIT, fileSource, FRAGMENT_UNIT, IUploadSource, MAX_FRAGMENT_SIZE, MAX_SIMPLE_UPLOAD_LIMIT } from './upload-session.js';

export * from './graph.js';
export * from './schemas/fs-onedrive.configuration.js';

/** As the Graph client retries its own requests, plus the 5xx codes Graph asks to retry for an upload range. */
const RETRY_STATUSES = [429, 500, 502, 503, 504];
const MAX_RETRIES = 3;
const MAX_RETRY_AFTER = 180;

/** The options of a provider after `checkOptions()` filled in the defaults. */
export interface IOnedriveConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  name: string;
  /** Graph drive id; items are addressed under `/drives/{drive}`. A subclass that overrides `driveRoot()` may leave it empty. */
  drive: string;
  debug: boolean;
  /** Largest file stored with one PUT; larger files go through an upload session. Default 4 MiB, at most 250 MB. */
  simpleUploadLimit: number;
  /** Bytes per upload session request: a multiple of 320 KiB below 60 MiB. Default 10 MiB. */
  uploadFragmentSize: number;
}

export interface IOnedriveEndpoints {
  aad_endpoint: string;
  graph_endpoint: string;
}

/**
 * OneDrive filesystem provider.
 *
 * Items are addressed by path on the drive of the provider entry. A drive has no local paths and no signed URLs, so
 * `tmppath()`, `resolvePath()` and `signedUrl()` throw `MethodNotImplemented`.
 */
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({
  type: 'object',
  // Not `drive`: a subclass that overrides driveRoot() needs none.
  required: ['tenantId', 'clientId', 'clientSecret'],
  properties: {
    provider: { type: 'string', description: 'Provider that fsService creates before this one.' },
    tenantId: { type: 'string', minLength: 1 },
    clientId: { type: 'string', minLength: 1 },
    clientSecret: { type: 'string', minLength: 1 },
    drive: { type: 'string' },
    debug: { type: 'boolean', default: false },
    simpleUploadLimit: { type: 'integer', minimum: 0, maximum: MAX_SIMPLE_UPLOAD_LIMIT, default: DEFAULT_SIMPLE_UPLOAD_LIMIT },
    uploadFragmentSize: { type: 'integer', minimum: FRAGMENT_UNIT, maximum: MAX_FRAGMENT_SIZE, multipleOf: FRAGMENT_UNIT, default: DEFAULT_FRAGMENT_SIZE },
  },
})
export class fsOneDrive extends fs {
  @Logger('fs-onedrive')
  protected Logger: Log;

  @Config('fs.onedrive')
  protected Config: IOnedriveEndpoints;

  /**
   * File system for temporary files. Resolved lazily, so provider creation order does not matter.
   */
  @FileSystem('fs-temp')
  protected TempFs: fs;

  @Autoinject()
  protected FileInfo: FileInfoService;

  protected OneDriveCredentials: ClientSecretCredential;
  protected Client: Client;

  /** Milliseconds before the first repeat of a request, doubled for each further one. */
  protected readonly RetryDelay: number = 1000;

  /** Graph drive id, read once; the copy body needs it next to the parent folder id. */
  protected DriveId?: string;

  protected readonly CopyPollInterval: number = 500;
  protected readonly CopyTimeout: number = 10 * 60 * 1000;

  /**
   * Graph scope used when requesting access tokens. Typed `string` so a subclass can redeclare it for a national cloud.
   */
  protected static readonly GRAPH_SCOPE: string = 'https://graph.microsoft.com/.default';

  /**
   * Name of provider. We can have multiple providers of the same type but with different options.
   * Also used in InjectService decorator for mapping
   */
  public get Name(): string {
    return this.Options.name;
  }

  protected get FragmentSize(): number {
    return this.Options.uploadFragmentSize;
  }

  protected get SimpleUploadLimit(): number {
    return this.Options.simpleUploadLimit;
  }

  constructor(public Options: IOnedriveConfig) {
    super();
  }

  public async resolve() {
    await super.resolve();

    this.OneDriveCredentials = new ClientSecretCredential(this.Options.tenantId, this.Options.clientId, this.Options.clientSecret, {
      authorityHost: this.Config.aad_endpoint,
    });

    const middleware = MiddlewareFactory.getDefaultMiddlewareChain({
      getAccessToken: async () => {
        const token = await this.OneDriveCredentials.getToken((this.constructor as typeof fsOneDrive).GRAPH_SCOPE);
        return token?.token ?? '';
      },
    });
    if (this.Options.debug) {
      middleware.unshift(this.requestLog());
    }

    this.Client = Client.initWithMiddleware({ middleware, ...this.graphHost() });
  }

  /** Logs every Graph request. The client's own `debugLogging` can only print to the console. */
  protected requestLog(): Middleware {
    let next: Middleware;
    return {
      setNext: (middleware) => {
        next = middleware;
      },
      execute: (context) => {
        const url = typeof context.request === 'string' ? context.request : context.request.url;
        this.Logger.debug({ provider: this.Name, method: context.options?.method, url }, 'Graph request of ${provider}: ${method} ${url}');
        return next.execute(context);
      },
    };
  }

  /**
   * The client appends the API version to `baseUrl` itself and attaches the token only to the Graph hosts it knows and
   * to `customHosts`.
   */
  protected graphHost(): Pick<ClientOptions, 'baseUrl' | 'customHosts'> {
    const endpoint = this.Config.graph_endpoint;
    return { baseUrl: endpoint, customHosts: new Set([new URL(endpoint).hostname]) };
  }

  /** Graph path of the drive. Override for another root, such as `/users/{id}/drive`. */
  protected driveRoot(): string {
    if (!this.Options.drive) {
      throw new InvalidArgument(`fs onedrive ${this.Name} has no drive configured`, 'drive');
    }
    return `/drives/${encodeURIComponent(this.Options.drive)}`;
  }

  /** Graph path of the item at a normalised fs path ('' is the drive root); OneDrive names may hold '#' and '?'. */
  protected itemPath(path: string): string {
    const root = `${this.driveRoot()}/root`;
    return path ? `${root}:/${path.split('/').map(encodeURIComponent).join('/')}:` : root;
  }

  /** Graph path of an item by id: it stays valid when the item is renamed or moved. */
  protected itemPathById(id: string): string {
    return `${this.driveRoot()}/items/${encodeURIComponent(id)}`;
  }

  /** The item at `path`, or undefined when Graph answers 404. */
  protected async getItem(path: string, select: string): Promise<IDriveItem | undefined> {
    return this.readItem(this.itemPath(path), select, `Cannot read ${path}`);
  }

  protected async readItem(itemPath: string, select: string, failure: string): Promise<IDriveItem | undefined> {
    try {
      const item: IDriveItem = await this.Client.api(itemPath).select(select).get();
      return item;
    } catch (err) {
      if (isGraphStatus(err, 404)) {
        return undefined;
      }
      throw this.ioError(err, failure);
    }
  }

  /** A provider without a drive is a configuration mistake, so its InvalidArgument is not turned into an IOFail. */
  protected ioError(err: unknown, message: string): Error {
    return err instanceof InvalidArgument ? err : new IOFail(`${message} in onedrive ${this.Name}`, err);
  }

  protected async doExists(path: string): Promise<boolean> {
    return (await this.getItem(path, 'id')) !== undefined;
  }

  protected async doDirExists(path: string): Promise<boolean> {
    return (await this.getItem(path, 'id,folder'))?.folder !== undefined;
  }

  protected async doIsDir(path: string): Promise<boolean> {
    return this.doDirExists(path);
  }

  protected async doHasEntries(path: string): Promise<boolean> {
    return ((await this.getItem(path, 'id,folder'))?.folder?.childCount ?? 0) > 0;
  }

  protected async doStat(path: string): Promise<IStat> {
    const item = await this.getItem(path, STAT_FIELDS);
    if (!item) {
      throw new IOFail(`Cannot stat ${path}, it does not exist in onedrive ${this.Name}`);
    }

    return {
      IsDirectory: item.folder !== undefined,
      IsFile: item.file !== undefined,
      Size: item.size,
      CreationTime: item.createdDateTime ? DateTime.fromISO(item.createdDateTime) : undefined,
      ModifiedTime: item.lastModifiedDateTime ? DateTime.fromISO(item.lastModifiedDateTime) : undefined,
      AccessTime: undefined,
      // cTag changes with the content only; eTag also changes on a rename.
      Version: item.cTag,
      AdditionalData: item,
    };
  }

  protected async doList(path: string): Promise<string[]> {
    const names: string[] = [];
    try {
      let page: IDriveItemPage = await this.Client.api(`${this.itemPath(path)}/children`).select('name').get();
      names.push(...page.value.map((x) => x.name));
      while (page['@odata.nextLink']) {
        page = await this.Client.api(page['@odata.nextLink']).get();
        names.push(...page.value.map((x) => x.name));
      }
    } catch (err) {
      throw this.ioError(err, `Cannot list ${path}`);
    }
    return names;
  }

  protected async doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    let body: ArrayBuffer;
    try {
      body = await this.Client.api(`${this.itemPath(path)}/content`).responseType(ResponseType.ARRAYBUFFER).get();
    } catch (err) {
      throw this.ioError(err, `Cannot read ${path}`);
    }
    const data = Buffer.from(body);
    return encoding ? data.toString(encoding) : data;
  }

  protected async doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    let body: ReadableStream<Uint8Array>;
    try {
      // The client calls the global fetch, so the body is a web stream.
      body = await this.Client.api(`${this.itemPath(path)}/content`).responseType(ResponseType.STREAM).get();
    } catch (err) {
      throw this.ioError(err, `Cannot read ${path}`);
    }
    const stream = Readable.fromWeb(body);
    return encoding ? stream.setEncoding(encoding) : stream;
  }

  protected async doDownload(path: string): Promise<string> {
    const body = await this.doReadStream(path);
    const local = this.TempFs.tmppath(extname(path));
    try {
      await pipeline(body, await this.TempFs.writeStream(local));
    } catch (err) {
      // writeStream() itself may have failed, before the pipeline owned the body
      if (body instanceof Readable) body.destroy();
      await this.TempFs.rm(local).catch(() => undefined);
      throw err instanceof IOFail ? err : this.ioError(err, `Cannot download ${path}`);
    }
    return local;
  }

  protected async doHash(path: string, algo?: string): Promise<string> {
    return DI.resolve<FileHasher>(FileHasher, [algo]).hashStream(await this.doReadStream(path));
  }

  protected async doMetadata(path: string): Promise<IFileInfo> {
    const local = await this.doDownload(path);
    try {
      return await this.FileInfo.getInfo(local);
    } finally {
      await this.TempFs.rm(local);
    }
  }

  protected async doZip(sources: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    const paths = Array.isArray(sources) ? sources : [sources];
    const downloaded: [string, string][] = [];

    try {
      for (const entry of paths) {
        const remote = Array.isArray(entry) ? entry[0] : entry;
        downloaded.push([await this.doDownload(remote), Array.isArray(entry) ? entry[1] : entry]);
      }
      return await this.TempFs.zip(downloaded, dstFs, dstFile);
    } finally {
      for (const [local] of downloaded) {
        await this.TempFs.rm(local).catch(() => undefined);
      }
    }
  }

  protected async doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    const local = await this.doDownload(srcPath);
    try {
      return await this.TempFs.unzip(local, destPath, dstFs);
    } finally {
      await this.TempFs.rm(local).catch(() => undefined);
    }
  }

  protected zipDestination(): fs {
    return this.TempFs;
  }

  protected unzipDestination(): fs {
    return this.TempFs;
  }

  protected async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const body = typeof data === 'string' ? Buffer.from(data, encoding ?? 'utf8') : Buffer.from(data);
    await this.store(path, bufferSource(body), false);
  }

  protected async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    await this.uploadFile(srcPath, destPath, options?.exclusive === true);
  }

  protected async uploadFile(srcPath: string, destPath: string, exclusive: boolean, ifMatch?: string): Promise<void> {
    let handle;
    try {
      handle = await open(srcPath, 'r');
    } catch (err) {
      throw new IOFail(`file ${srcPath} does not exists`, err);
    }

    try {
      const info = await handle.stat();
      if (!info.isFile()) {
        throw new IOFail(`Cannot upload ${srcPath}, it is not a file`);
      }
      await this.store(destPath, fileSource(handle, info.size), exclusive, ifMatch);
    } finally {
      await handle.close();
    }
  }

  /**
   * One PUT for small overwrites; an upload session for large files, for exclusive writes (conflictBehavior 'fail' is
   * atomic only there) and for guarded writes (If-Match is documented only there).
   */
  protected async store(path: string, source: IUploadSource, exclusive: boolean, ifMatch?: string): Promise<void> {
    if (source.size === 0) {
      // An upload session cannot carry zero bytes.
      if (exclusive && (await this.doExists(path))) {
        throw new ResourceDuplicated(`Cannot write ${path}, it already exists in onedrive ${this.Name}`);
      }
      await this.putContent(path, Buffer.alloc(0));
      return;
    }

    if (!exclusive && !ifMatch && source.size <= this.SimpleUploadLimit) {
      await this.putContent(path, await source.read(0, source.size));
      return;
    }

    await this.uploadSession(path, source, exclusive, ifMatch);
  }

  protected async putContent(path: string, body: Buffer<ArrayBuffer>): Promise<void> {
    try {
      await this.Client.api(`${this.itemPath(path)}/content`).header('Content-Type', 'application/octet-stream').put(body);
    } catch (err) {
      throw this.ioError(err, `Cannot write ${path}`);
    }
  }

  protected async uploadSession(path: string, source: IUploadSource, exclusive: boolean, ifMatch?: string): Promise<void> {
    const request = this.Client.api(`${this.itemPath(path)}/createUploadSession`);
    if (ifMatch) {
      request.header('If-Match', ifMatch);
    }

    let uploadUrl: string;
    try {
      const session: { uploadUrl: string } = await request.post({ item: { '@microsoft.graph.conflictBehavior': exclusive ? 'fail' : 'replace' } });
      uploadUrl = session.uploadUrl;
    } catch (err) {
      throw this.writeError(err instanceof GraphError ? err.statusCode : undefined, path, exclusive, err);
    }

    try {
      let offset = 0;
      while (offset < source.size) {
        const chunk = await source.read(offset, Math.min(this.FragmentSize, source.size - offset));
        const end = offset + chunk.length;
        const { response, resent } = await this.fetchPreauthenticated(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Range': `bytes ${offset}-${end - 1}/${source.size}` },
          body: chunk,
        });

        // 202 after the last byte means that Graph still waits for a range.
        if (end < source.size ? response.ok : [200, 201].includes(response.status)) {
          offset = end;
          continue;
        }
        const resumeAt = resent ? await this.resumeOffset(response.status, uploadUrl, path, source) : undefined;
        if (resumeAt === undefined || resumeAt <= offset) {
          throw this.writeError(response.status, path, exclusive, await response.text());
        }
        offset = resumeAt;
      }
    } catch (err) {
      await fetch(uploadUrl, { method: 'DELETE' }).catch(() => undefined);
      throw err instanceof ResourceDuplicated || err instanceof IOFail ? err : this.ioError(err, `Cannot upload ${path}`);
    }
  }

  /**
   * Where to go on when Graph refuses a fragment that was sent again: the first try may have arrived and only its answer
   * was lost. Graph then answers 416, or 404 when that fragment completed the file. Undefined: the upload has failed.
   */
  protected async resumeOffset(status: number, uploadUrl: string, path: string, source: IUploadSource): Promise<number | undefined> {
    let refusal = status;
    if (refusal === 416) {
      const { response } = await this.fetchPreauthenticated(uploadUrl);
      if (response.ok) {
        const session: { nextExpectedRanges?: string[] } = await response.json();
        const next = Number.parseInt(session.nextExpectedRanges?.[0] ?? '', 10);
        return next < source.size ? next : undefined;
      }
      refusal = response.status;
    }
    return refusal === 404 && (await this.holds(path, source)) ? source.size : undefined;
  }

  /** Whether the item at `path` has exactly the content of `source`. */
  protected async holds(path: string, source: IUploadSource): Promise<boolean> {
    if ((await this.getItem(path, 'id,size'))?.size !== source.size) {
      return false;
    }
    let offset = 0;
    for await (const chunk of await this.doReadStream(path)) {
      const stored = Buffer.from(chunk);
      if (offset + stored.length > source.size || !stored.equals(await source.read(offset, stored.length))) {
        return false;
      }
      offset += stored.length;
    }
    return offset === source.size;
  }

  /**
   * Upload and monitor URLs are pre-authenticated and may answer 401 when a bearer token comes along, so the Graph
   * client is not used. `resent`: an earlier try may have been carried out without its answer arriving.
   */
  protected async fetchPreauthenticated(url: string, init?: RequestInit): Promise<{ response: Response; resent: boolean }> {
    for (let attempt = 0; ; attempt++) {
      const last = attempt === MAX_RETRIES;
      let retryAfter = 0;
      try {
        const response = await fetch(url, init);
        if (last || !RETRY_STATUSES.includes(response.status)) {
          return { response, resent: attempt > 0 };
        }
        retryAfter = Number(response.headers.get('Retry-After'));
        await response.body?.cancel();
      } catch (err) {
        if (last) {
          throw err;
        }
      }
      await delay(retryAfter > 0 ? Math.min(retryAfter, MAX_RETRY_AFTER) * 1000 : this.RetryDelay * 2 ** attempt);
    }
  }

  protected writeError(status: number | undefined, path: string, exclusive: boolean, cause: unknown): Error {
    // With 'replace' a 409 means a folder is in the way, not a refused overwrite.
    if (status === 409 && exclusive) {
      return new ResourceDuplicated(`Cannot write ${path}, it already exists in onedrive ${this.Name}`, cause);
    }
    if (status === 412) {
      return new IOFail(`Cannot write ${path}, it changed while it was written in onedrive ${this.Name}`, cause);
    }
    return this.ioError(cause, `Cannot write ${path}`);
  }

  /**
   * Graph has no writable stream and needs the total size before the first fragment, so the body is staged in fs-temp
   * and uploaded on end. Emits 'close' once the item is stored, 'error' otherwise: wait for one of them, not 'finish'.
   */
  protected async doWriteStream(path: string, rStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<PassThrough> {
    const staged = this.TempFs.tmppath(extname(path));
    const local = await this.TempFs.writeStream(staged);
    // Not auto-destroyed and no automatic 'close': 'close' must mean "stored", not "staged".
    const pass = new PassThrough({
      emitClose: false,
      autoDestroy: false,
      defaultEncoding: options.encoding,
      // Not an 'error' listener: destroy() without an error emits nothing and would leave the staged file open.
      destroy: (err, done) => {
        local.destroy(err ?? undefined);
        done(err);
      },
    });

    const removeStaged = () =>
      this.TempFs.rm(staged).catch((err: unknown) => this.Logger.warn({ error: err, staged }, 'Cannot remove the staged file ${staged}'));
    // pipe() forwards neither a source error nor a source that closes before its end; the upload would wait forever
    const unwatchSource =
      rStream &&
      whenEnded(rStream, { writable: false }, (err) => {
        if (err) pass.destroy(err instanceof Error ? err : new IOFail(String(err)));
      });

    const complete = async (): Promise<void> => {
      try {
        await finished(local);
        await this.uploadFile(this.TempFs.resolvePath(staged), path, options.exclusive === true);
      } catch (err) {
        await removeStaged();
        pass.destroy(err instanceof ResourceDuplicated ? err : this.ioError(err, `Cannot write stream to ${path}`));
        return;
      }
      await removeStaged();
      unwatchSource?.();
      pass.destroy();
      pass.emit('close');
    };
    void complete();

    pass.pipe(local);
    rStream?.pipe(pass);
    return pass;
  }

  protected async doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const body = typeof data === 'string' ? Buffer.from(data, encoding ?? 'utf8') : Buffer.from(data);
    let item = await this.getItem(path, 'id,eTag,file');
    if (!item) {
      try {
        await this.store(path, bufferSource(body), true);
        return;
      } catch (err) {
        if (!(err instanceof ResourceDuplicated)) {
          throw err;
        }
        // Another append created the file meanwhile.
        item = await this.getItem(path, 'id,eTag,file');
      }
    }
    if (!item?.file) {
      throw new IOFail(`Cannot append to ${path}, it is not a file in onedrive ${this.Name}`);
    }
    if (body.length === 0) {
      return;
    }

    const local = await this.doDownload(path);
    try {
      await this.TempFs.append(local, body);
      // Graph compares the eTag when the session is created, so a write that landed since the read above fails the append.
      await this.uploadFile(this.TempFs.resolvePath(local), path, false, item.eTag);
    } finally {
      await this.TempFs.rm(local);
    }
  }

  protected async doMkdir(path: string): Promise<void> {
    let parent = '';
    for (const segment of path.split('/').filter(Boolean)) {
      const current = parent ? `${parent}/${segment}` : segment;
      try {
        await this.Client.api(`${this.itemPath(parent)}/children`).post({ name: segment, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' });
      } catch (err) {
        if (!isGraphStatus(err, 409) || !(await this.doIsDir(current))) {
          throw this.ioError(err, `Cannot create directory ${current}`);
        }
      }
      parent = current;
    }
  }

  protected async doRm(path: string): Promise<void> {
    if (path === '') {
      throw new InvalidArgument(`fs onedrive ${this.Name} does not remove the drive root`, 'path');
    }
    await this.deleteItem(this.itemPath(path), `Cannot remove ${path}`);
  }

  /** Deletes the item Graph finds at `itemPath`; a missing one is fine, one that no longer has the eTag `ifMatch` is not. */
  protected async deleteItem(itemPath: string, failure: string, ifMatch?: string): Promise<void> {
    const request = this.Client.api(itemPath);
    if (ifMatch) {
      request.header('If-Match', ifMatch);
    }
    try {
      await request.delete();
    } catch (err) {
      if (isGraphStatus(err, 412)) {
        throw new IOFail(`${failure}, it changed meanwhile in onedrive ${this.Name}`, err);
      }
      if (!isGraphStatus(err, 404)) {
        throw this.ioError(err, failure);
      }
    }
  }

  protected async doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    if (dstFs && dstFs !== this) {
      await this.transfer(path, dest, dstFs);
      return;
    }

    const { source, existing } = await this.destinationState(path, dest);
    if (existing?.id === source.id) {
      throw new IOFail(`Cannot copy ${path} to ${dest}, they are the same item in onedrive ${this.Name}`);
    }
    const parent = await this.destinationParent(dest);
    let response: Response;
    try {
      response = await this.Client.api(`${this.itemPath(path)}/copy`)
        .query({ '@microsoft.graph.conflictBehavior': 'replace' })
        .responseType(ResponseType.RAW)
        .post({ parentReference: parent, name: basename(dest) });
    } catch (err) {
      throw this.ioError(err, `Cannot copy ${path} to ${dest}`);
    }

    const monitor = response.headers.get('Location');
    if (response.status !== 202 || !monitor) {
      throw new IOFail(`Cannot copy ${path} to ${dest} in onedrive ${this.Name}, Graph answered ${response.status}`);
    }
    await this.waitForOperation(monitor, `Cannot copy ${path} to ${dest}`);
  }

  protected async doMove(oldPath: string, newPath: string, dstFs?: fs): Promise<void> {
    if (dstFs && dstFs !== this) {
      const { eTag } = await this.transfer(oldPath, newPath, dstFs);
      await this.deleteItem(this.itemPath(oldPath), `Cannot remove ${oldPath} after it was stored in ${dstFs.Name}`, eTag);
      return;
    }

    const { source, existing } = await this.destinationState(oldPath, newPath);
    const replaced = existing?.id === source.id ? undefined : existing;
    const parent = await this.destinationParent(newPath);
    const name = basename(newPath);
    const failure = `Cannot move ${oldPath} to ${newPath}`;

    // PATCH has no documented conflict behaviour, so the file in the way is renamed first and deleted only once the
    // move is done: a failed move gives it its name back.
    const aside = this.tmpname(extname(newPath));
    try {
      if (replaced) {
        await this.patchItem(replaced.id, { name: aside }, failure, replaced.eTag);
      }
      await this.patchItem(source.id, { parentReference: { id: parent.id }, name }, failure, source.eTag);
    } catch (err) {
      if (!(await this.recoverMove(source.id, parent.id, newPath, aside, replaced?.id))) {
        throw err;
      }
    }
    if (replaced) {
      // By path, not by id: another process may have moved the old file to a place of its own.
      await this.deleteItem(this.itemPath(posix.join(posix.dirname(newPath), aside)), `Cannot remove the replaced file ${aside}`).catch((err: unknown) =>
        this.Logger.warn({ error: err, aside, newPath }, 'Cannot remove ${aside}, the file that ${newPath} replaced'),
      );
    }
  }

  /**
   * After a failed move: true when the source is at `newPath` anyway and only the answers got lost. Otherwise gives the
   * file renamed to `aside` its name back, unless it was moved on or the name is taken.
   */
  protected async recoverMove(sourceId: string, parentId: string, newPath: string, aside: string, replacedId?: string): Promise<boolean> {
    const name = basename(newPath);
    const failure = `Cannot restore ${newPath}`;
    try {
      const source = await this.readItem(this.itemPathById(sourceId), 'id,name,parentReference', failure);
      if (source?.name === name && source.parentReference?.id === parentId) {
        return true;
      }
      const old = replacedId === undefined ? undefined : await this.readItem(this.itemPathById(replacedId), 'id,name,eTag', failure);
      if (old?.name === aside) {
        if (await this.getItem(newPath, 'id')) {
          throw new IOFail(`${failure}, another item took the name in onedrive ${this.Name}`);
        }
        await this.patchItem(old.id, { name }, failure, old.eTag);
      }
    } catch (err) {
      this.Logger.error({ error: err, aside, newPath }, 'Cannot clean up after the failed move to ${newPath}, a file it was to replace may be called ${aside} in the same folder');
    }
    return false;
  }

  /**
   * Addresses the item by id, so a request whose answer was lost can be sent again. With `ifMatch` the repeated request
   * is refused when the lost one was carried out, so the name and the parent tell whether the change is done.
   */
  protected async patchItem(id: string, change: { name: string; parentReference?: { id: string } }, failure: string, ifMatch?: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const request = this.Client.api(this.itemPathById(id));
      if (ifMatch) {
        request.header('If-Match', ifMatch);
      }
      try {
        await request.patch(change);
        return;
      } catch (err) {
        if (ifMatch && isGraphStatus(err, 412)) {
          const item = await this.readItem(this.itemPathById(id), 'id,name,parentReference', failure);
          if (item?.name === change.name && (!change.parentReference || item.parentReference?.id === change.parentReference.id)) {
            return;
          }
          throw new IOFail(`${failure}, the ${change.parentReference ? 'source' : 'destination'} changed meanwhile in onedrive ${this.Name}`, err);
        }
        // The Graph client repeats 429, 503 and 504 itself; -1 is its status for a request without an answer.
        if (attempt === MAX_RETRIES || ![-1, 500, 502].some((status) => isGraphStatus(err, status))) {
          throw this.ioError(err, failure);
        }
      }
      await delay(this.RetryDelay * 2 ** attempt);
    }
  }

  /**
   * The items at both ends of a copy or a move. Both have the same id when `dest` is the source itself: OneDrive ignores
   * the case of names, so a rename from a.txt to A.txt finds a.txt there.
   */
  protected async destinationState(path: string, dest: string): Promise<{ source: IDriveItem; existing?: IDriveItem }> {
    const source = await this.getItem(path, 'id,eTag');
    if (!source) {
      throw new IOFail(`Cannot copy or move ${path}, it does not exist in onedrive ${this.Name}`);
    }
    const existing = await this.getItem(dest, 'id,eTag,file');
    if (existing && existing.id !== source.id && !existing.file) {
      throw new IOFail(`Cannot replace ${dest}, it is not a file in onedrive ${this.Name}`);
    }
    return { source, existing };
  }

  protected async doRename(oldPath: string, newPath: string): Promise<void> {
    await this.doMove(oldPath, newPath);
  }

  /** Stores the file at `dest` of another provider. Returns the source item as it was before the download. */
  protected async transfer(path: string, dest: string, dstFs: fs): Promise<IDriveItem> {
    const source = await this.getItem(path, STAT_FIELDS);
    if (!source) {
      throw new IOFail(`Cannot copy or move ${path}, it does not exist in onedrive ${this.Name}`);
    }
    if (await this.isSameItem(source, dest, dstFs)) {
      throw new IOFail(`Cannot copy or move ${path} to ${dest} in ${dstFs.Name}, they are the same item in onedrive ${this.Name}`);
    }

    const local = await this.doDownload(path);
    try {
      await dstFs.upload(local, dest);
    } finally {
      await this.TempFs.rm(local);
    }
    return source;
  }

  /**
   * Another provider entry or a wrapper can lead to the item that is copied. Only its stat tells: a wrapper may map
   * paths, and one such as fsTenant picks the provider per call, so its Backend need not be the provider it uses.
   */
  protected async isSameItem(source: IDriveItem, dest: string, dstFs: fs): Promise<boolean> {
    if (!(await dstFs.exists(dest))) {
      return false;
    }
    const { AdditionalData: existing } = await dstFs.stat(dest);
    return isDriveItem(existing) && existing.id === source.id && existing.parentReference?.driveId === source.parentReference?.driveId;
  }

  /** Creates the parent folders of `dest` and returns the parent as the itemReference copy and move expect. */
  protected async destinationParent(dest: string): Promise<{ driveId: string; id: string }> {
    const parentPath = posix.dirname(dest) === '.' ? '' : posix.dirname(dest);
    let parent = await this.getItem(parentPath, 'id,folder');
    if (!parent) {
      await this.doMkdir(parentPath);
      parent = await this.getItem(parentPath, 'id,folder');
    }
    if (!parent?.folder) {
      throw new IOFail(`Cannot reach the folder ${parentPath} in onedrive ${this.Name}`);
    }
    return { driveId: await this.driveId(), id: parent.id };
  }

  protected async driveId(): Promise<string> {
    if (!this.DriveId) {
      try {
        const drive: { id: string } = await this.Client.api(this.driveRoot()).select('id').get();
        this.DriveId = drive.id;
      } catch (err) {
        throw this.ioError(err, 'Cannot read the drive');
      }
    }
    return this.DriveId;
  }

  /** Polls a long-running action until it completes. */
  protected async waitForOperation(monitorUrl: string, failure: string): Promise<void> {
    const deadline = Date.now() + this.CopyTimeout;
    while (Date.now() < deadline) {
      const { response } = await this.fetchPreauthenticated(monitorUrl, { redirect: 'manual' });
      // A finished action may answer 303 to the new item instead of a status body.
      if (response.status === 303) {
        return;
      }
      if (!response.ok) {
        throw new IOFail(`${failure} in onedrive ${this.Name}, the monitor answered ${response.status}`);
      }

      const operation: { status: string; error?: { code?: string; message?: string } } = await response.json();
      if (operation.status === 'completed') {
        return;
      }
      if (operation.status === 'failed') {
        throw new IOFail(`${failure} in onedrive ${this.Name}: ${operation.error?.code ?? operation.error?.message ?? 'failed'}`);
      }
      await delay(this.CopyPollInterval);
    }
    throw new IOFail(`${failure} in onedrive ${this.Name}, the copy did not finish in ${this.CopyTimeout / 1000} s`);
  }

  public tmppath(): string {
    throw new MethodNotImplemented(`fs onedrive ${this.Name} has no local temp paths, use the fs-temp provider`);
  }

  public resolvePath(_path: string): string {
    throw new MethodNotImplemented(`fs onedrive ${this.Name} has no local paths`);
  }
}
