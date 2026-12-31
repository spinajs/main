import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

// Not under authz.fs: that section is keyed by filesystem name.
export const FS_ACL_CONNECTION_KEY = 'authz.fsAcl.connection';
export const FS_ACL_DEFAULT_CONNECTION = 'default';
/** The ORM connection alias of FsAclRecord; the package maps it to the connection `authz.fsAcl.connection` names. */
export const FS_ACL_CONNECTION = 'authz-fs-acl';
/** The relation of the row owner stamping writes. */
export const FS_ACL_OWNER = 'owner';
export const FS_ACL_DEFAULT_RELATIONS: readonly string[] = Object.freeze([FS_ACL_OWNER, 'editor', 'viewer']);
/** fs_acl.relation holds this many characters. */
export const FS_ACL_RELATION_MAX_LENGTH = 64;

/** `authz.fsAcl` (fs middleware design §2). */
export interface FsAclConfig {
  /** ORM connection of the fs_acl migrations. OrmFileAclStore refuses one that is not the connection of FS_ACL_CONNECTION. */
  readonly connection: string;
  /** The relations an ACL row may name; FsResourceAdapter serves a RelationResolver for each on fs, dir and file. */
  readonly relations: readonly string[];
}

const FS_ACL_DEFAULTS: FsAclConfig = Object.freeze({ connection: FS_ACL_DEFAULT_CONNECTION, relations: FS_ACL_DEFAULT_RELATIONS });

/**
 * `authz.fsAcl` of the Configuration in `container`, as AUTHZ_FS_ACL_CONFIGURATION_SCHEMA checked and defaulted it.
 * `owner` is always among the relations, first: owner stamping writes it whatever the config lists.
 */
export function fsAclConfig(container: IContainer = DI.RootContainer): FsAclConfig {
  const configuration = container.get(Configuration) as Configuration | undefined;
  // The migrations read the connection before any Configuration is resolved.
  const { connection, relations } = configuration ? configuration.get<FsAclConfig>(['authz', 'fsAcl']) : FS_ACL_DEFAULTS;
  return Object.freeze({ connection, relations: Object.freeze([...new Set([FS_ACL_OWNER, ...relations])]) });
}
