import { OptionsSchema } from '@spinajs/configuration';
import { Injectable, PerInstanceCheck } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import type { WriteStream } from 'fs';
import type { PassThrough } from 'stream';
import { FsMiddleware } from './actions.js';
import type { FsActionContext } from './actions.js';
import type { fs, IZipResult } from './interfaces.js';
import { FS_READ_ONLY_OPTIONS_SCHEMA } from './schemas/provider-options.js';
import { fsWrapper } from './wrapper-provider.js';

const refusal = (name: string, action: string): InvalidOperation => new InvalidOperation(`fs ${name} is read-only: ${action} refused`);

/** Reads go to the backend; every write is refused. The backend stays writable under its own name. */
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema(FS_READ_ONLY_OPTIONS_SCHEMA)
export class fsReadOnly extends fsWrapper {
  public override get ReadOnly(): boolean {
    return true;
  }

  private refuse(action: string): never {
    throw refusal(this.Name, action);
  }

  protected override doUpload(): Promise<void> {
    return this.refuse('upload');
  }

  protected override doWrite(): Promise<void> {
    return this.refuse('write');
  }

  protected override doWriteStream(): Promise<WriteStream | PassThrough> {
    return this.refuse('writeStream');
  }

  protected override doAppend(): Promise<void> {
    return this.refuse('append');
  }

  protected override doMkdir(): Promise<void> {
    return this.refuse('mkdir');
  }

  protected override doRm(): Promise<void> {
    return this.refuse('rm');
  }

  protected override doRename(): Promise<void> {
    return this.refuse('rename');
  }

  protected override doMove(): Promise<void> {
    return this.refuse('move');
  }

  protected override doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    if (dstFs === undefined || dstFs === this) this.refuse('copy');
    return this.Provider.copy(path, dest, dstFs);
  }

  protected override doZip(path: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    if (dstFs === this) this.refuse('zip');
    return this.Provider.zip(path, dstFs, dstFile);
  }

  protected override doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    if (dstFs === this) this.refuse('unzip');
    return this.Provider.unzip(srcPath, destPath, dstFs);
  }
}

/**
 * Refuses a write to a ReadOnly provider before any IO. The hooks of fsReadOnly refuse too, but another provider's
 * zip and unzip write to their destination through resolvePath(), past every hook.
 */
@Injectable(FsMiddleware)
export class ReadOnlyFsGuard extends FsMiddleware {
  public override order = -900;

  public override isEnabled(provider: fs): boolean {
    return provider.ReadOnly;
  }

  public before(ctx: FsActionContext): Promise<void> {
    const hit = ctx.targets.find((target) => target.fs.ReadOnly && target.access.some((access) => access === 'write' || access === 'delete'));
    return hit === undefined ? Promise.resolve() : Promise.reject(refusal(hit.fs.Name, ctx.action));
  }
}
