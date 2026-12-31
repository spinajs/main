import { AuthzConfigError } from '@spinajs/authz';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

export * from './schema.js';
export * from './acl-config.js';

export type FsAccessMode = 'off' | 'audit' | 'enforce';

/** `authz.fs.<name>.signedUrl` (D9). */
export interface FsSignedUrlConfig {
  /** Cap on every signed URL's lifetime. */
  readonly maxTtlSeconds?: number;
  /** Lifetime when the caller asks for no `until`; default 900 (the S3 signer's own default). */
  readonly defaultTtlSeconds?: number;
}

/** `authz.fs.<name>` (fs middleware design §2). */
export interface FsAccessConfig {
  readonly mode: FsAccessMode;
  /** Authz domain the checks run in; default 'root'. Another domain must exist: authz-fs never creates one. */
  readonly domain: string;
  /** Record the first writer of a path an action creates as its `owner` ACL row. */
  readonly stampOwner?: boolean;
  readonly list?: 'dir' | 'each';
  readonly signedUrl?: FsSignedUrlConfig;
}

const OFF: FsAccessConfig = Object.freeze({ mode: 'off', domain: 'root' });

/**
 * `authz.fs.<fsName>` of the Configuration resolved in `container`, read on every call, as
 * AUTHZ_FS_CONFIGURATION_SCHEMA checked and defaulted it. A filesystem without an entry is off.
 */
export function fsAccessConfig(fsName: string, container: IContainer = DI.RootContainer): FsAccessConfig {
  const configuration = container.get(Configuration) as Configuration | undefined;
  if (!configuration) throw new AuthzConfigError('authz.fs: Configuration is not resolved; await DI.resolve(Configuration) first');
  const all = configuration.get<Readonly<Record<string, FsAccessConfig>>>(['authz', 'fs']);
  return Object.hasOwn(all, fsName) ? all[fsName] : OFF;
}
