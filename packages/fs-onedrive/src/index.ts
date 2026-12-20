import { extname } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { DateTime } from 'luxon';
import { ClientSecretCredential } from '@azure/identity';
import { Client, ClientOptions, ResponseType } from '@microsoft/microsoft-graph-client';

import { Autoinject, DI, Injectable, PerInstanceCheck } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { fs, FileHasher, FileInfoService, FileSystem, IFileInfo, IFsUploadOptions, IStat, IWriteStreamOptions, IZipResult } from '@spinajs/fs';
import { Config } from '@spinajs/configuration';
import { InvalidArgument, IOFail, MethodNotImplemented } from '@spinajs/exceptions';
import { IDriveItem, IDriveItemPage, isGraphStatus, STAT_FIELDS } from './graph.js';

export * from './graph.js';

export interface IOnedriveConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  name: string;
  /** Graph drive id; items are addressed under `/drives/{drive}`. A subclass that overrides `driveRoot()` may leave it empty. */
  drive: string;
  debug: boolean;
}

export interface IOnedriveEndpoints {
  aad_endpoint: string;
  graph_endpoint: string;
}

/**
 * OneDrive filesystem provider.
 *
 * NOTE: this provider is a work in progress. It reads files; the operations that change the drive throw
 * `MethodNotImplemented` until finished, so callers get a clear error instead of silent `undefined` results.
 */
@Injectable('fs')
@PerInstanceCheck()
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

  constructor(public Options: IOnedriveConfig) {
    super();
  }

  public async resolve() {
    await super.resolve();

    this.OneDriveCredentials = new ClientSecretCredential(this.Options.tenantId, this.Options.clientId, this.Options.clientSecret, {
      authorityHost: this.Config?.aad_endpoint,
    });

    this.Client = Client.initWithMiddleware({
      debugLogging: this.Options.debug,
      authProvider: {
        getAccessToken: async () => {
          const token = await this.OneDriveCredentials.getToken((this.constructor as typeof fsOneDrive).GRAPH_SCOPE);
          return token?.token ?? '';
        },
      },
      ...this.graphHost(),
    });
  }

  /**
   * The client appends the API version to `baseUrl` itself, copies an `undefined` option over its default, and attaches
   * the token only to the Graph hosts it knows and to `customHosts`.
   */
  protected graphHost(): Pick<ClientOptions, 'baseUrl' | 'customHosts'> {
    const endpoint = this.Config?.graph_endpoint;
    return endpoint ? { baseUrl: endpoint, customHosts: new Set([new URL(endpoint).hostname]) } : {};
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

  /** The item at `path`, or undefined when Graph answers 404. */
  protected async getItem(path: string, select: string): Promise<IDriveItem | undefined> {
    try {
      const item: IDriveItem = await this.Client.api(this.itemPath(path)).select(select).get();
      return item;
    } catch (err) {
      if (isGraphStatus(err, 404)) {
        return undefined;
      }
      throw this.ioError(err, `Cannot read ${path}`);
    }
  }

  /** A provider without a drive is a configuration mistake, so its InvalidArgument is not turned into an IOFail. */
  protected ioError(err: unknown, message: string): Error {
    return err instanceof InvalidArgument ? err : new IOFail(`${message} in onedrive ${this.Name}`, err);
  }

  private notImplemented(method: string): never {
    throw new MethodNotImplemented(`fs onedrive provider does not implement '${method}' yet`);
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
    const local = this.TempFs.tmppath(extname(path));
    try {
      await pipeline(await this.doReadStream(path), await this.TempFs.writeStream(local));
    } catch (err) {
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

  protected async doUpload(_srcPath: string, _destPath: string, _options?: IFsUploadOptions): Promise<void> {
    return this.notImplemented('upload');
  }

  protected async doWrite(_path: string, _data: string | Uint8Array, _encoding?: BufferEncoding): Promise<void> {
    return this.notImplemented('write');
  }

  protected async doWriteStream(_path: string, _readStream: NodeJS.ReadableStream | undefined, _options: IWriteStreamOptions): Promise<PassThrough> {
    return this.notImplemented('writeStream');
  }

  protected async doAppend(_path: string, _data: string | Uint8Array, _encoding?: BufferEncoding): Promise<void> {
    return this.notImplemented('append');
  }

  protected async doCopy(_path: string, _dest: string, _dstFs?: fs): Promise<void> {
    return this.notImplemented('copy');
  }

  protected async doMove(_oldPath: string, _newPath: string, _dstFs?: fs): Promise<void> {
    return this.notImplemented('move');
  }

  protected async doRename(_oldPath: string, _newPath: string): Promise<void> {
    return this.notImplemented('rename');
  }

  protected async doRm(_path: string): Promise<void> {
    return this.notImplemented('rm');
  }

  protected async doMkdir(_path: string): Promise<void> {
    return this.notImplemented('mkdir');
  }

  public tmppath(): string {
    throw new MethodNotImplemented(`fs onedrive ${this.Name} has no local temp paths, use the fs-temp provider`);
  }

  public resolvePath(_path: string): string {
    throw new MethodNotImplemented(`fs onedrive ${this.Name} has no local paths`);
  }
}
