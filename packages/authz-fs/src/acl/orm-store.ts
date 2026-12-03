import { randomUUID } from 'node:crypto';

import { AuthzConfigError } from '@spinajs/authz';
import type { PrincipalRef } from '@spinajs/authz';
import { DI, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { IdentifierQuoter, Orm, OrmConnectionMissing, RawQuery, SqlExpressions, instantFromDb, modelDriver } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { chunk } from '@spinajs/util';
import { DateTime } from 'luxon';

import { FS_ACL_CONNECTION, FS_ACL_CONNECTION_KEY, FS_ACL_OWNER, fsAclConfig } from '../access-config/acl-config.js';
import { FsAclRecord } from './record.js';
import { FS_ACL_LIMITS, FS_ACL_TABLE, aclExpiry, aclFs, aclOwnerKey, aclPath, aclPathHash, aclRelation, aclSubjectKey, checkMove, fits, isWildcardKey, movedPath, subjectOfKey } from './shared.js';
import { FileAclStore } from './store.js';
import type { FsAclRow } from './store.js';

interface Row {
  readonly id: string;
  readonly fs: string;
  readonly path: string;
  readonly path_hash: string;
  readonly subject_key: string;
  readonly relation: string;
  readonly expires_at: unknown;
  readonly granted_by: string | null;
  readonly created_at: unknown;
}

export interface OrmFileAclStoreOptions {
  /** Must name the connection of FsAclRecord (`db.Aliases['authz-fs-acl']`); default `authz.fsAcl.connection`, else 'default'. */
  readonly connection?: string;
  /** Where Configuration and Orm are resolved; default the DI root. */
  readonly container?: IContainer;
}

const IN_CHUNK = 500;

/**
 * FileAclStore over `fs_acl` (migration AuthzFsAcl_2026_10_17_00_00_00). Rows are written through FsAclRecord, so
 * the ORM write capture sees every change; reads are plain queries on the same connection, which never go to a read
 * replica. Reads are narrowed in SQL by `path_hash` (the indexed key) and decided by an exact comparison of `path`
 * in code, and rows change by id, so a table created with a case-insensitive collation never merges two paths. Tree
 * reads (`deleteTree`, `moveTree`) go by `(fs, path)`, the index of AuthzFsAclPathIndex_2026_10_21_00_00_00.
 */
@Injectable(FileAclStore)
export class OrmFileAclStore extends FileAclStore {
  constructor(private readonly opts: OrmFileAclStoreOptions = {}) {
    super();
  }

  async holds(fs: string, paths: readonly string[], subjectKeys: readonly string[], relation: string, at: Date): Promise<boolean> {
    const f = aclFs(fs);
    const r = aclRelation(relation);
    const wanted = [...new Set(paths.map(aclPath))];
    const keys = [...new Set(subjectKeys)];
    if (wanted.length === 0 || keys.length === 0) return false;
    const hashes = wanted.map(aclPathHash);
    const driver = await this.driver();
    // spinajs-orm-ignore ORM102: deliberate batching, one query per IN_CHUNK subject keys
    for (const part of chunk(keys, IN_CHUNK)) {
      const rows = ((await driver.select().from(FS_ACL_TABLE).where({ fs: f, relation: r }).whereIn('path_hash', hashes).whereIn('subject_key', part)) ?? []) as Row[];
      if (rows.some((row) => row.fs === f && row.relation === r && wanted.includes(row.path) && part.includes(row.subject_key) && live(row, at))) return true;
    }
    return false;
  }

  async list(fs: string, path: string): Promise<readonly FsAclRow[]> {
    const f = aclFs(fs);
    const p = aclPath(path);
    return (await exactRows(await this.driver(), f, p)).map(rowOf);
  }

  async grant(row: FsAclRow): Promise<void> {
    const key = { fs: aclFs(row.fs), path: aclPath(row.path), subject_key: aclSubjectKey(row.subject), relation: aclRelation(row.relation) };
    const expires = aclExpiry(row.expiresAt);
    const values = { expires_at: expires ? utc(expires) : null, granted_by: row.grantedBy === undefined ? null : fits(row.grantedBy, 'granted_by') };
    const driver = await this.driver();
    await driver.transaction(async (tx) => {
      const found = (await exactRows(tx, key.fs, key.path)).find((r) => r.subject_key === key.subject_key && r.relation === key.relation);
      if (found) await FsAclRecord.update(values).where('id', found.id);
      else await FsAclRecord.insert({ id: randomUUID(), ...key, path_hash: aclPathHash(key.path), ...values, created_at: utc(new Date()) });
    });
  }

  async revoke(fs: string, path: string, subjectKey: string, relation: string): Promise<void> {
    const f = aclFs(fs);
    const p = aclPath(path);
    const r = aclRelation(relation);
    const driver = await this.driver();
    await driver.transaction(async (tx) => deleteIds((await exactRows(tx, f, p)).filter((row) => row.subject_key === subjectKey && row.relation === r).map((row) => row.id)));
  }

  async ownerOf(fs: string, path: string): Promise<PrincipalRef | null> {
    const f = aclFs(fs);
    const p = aclPath(path);
    const rows = (await exactRows(await this.driver(), f, p)).filter((r) => r.relation === FS_ACL_OWNER && !isWildcardKey(r.subject_key));
    for (const row of oldestFirst(rows)) {
      const subject = subjectOfKey(row.subject_key, `${FS_ACL_TABLE} row ${row.id}`);
      if (!('set' in subject)) return { type: subject.type, id: subject.id };
    }
    return null;
  }

  async setOwnerIfAbsent(fs: string, path: string, owner: PrincipalRef): Promise<void> {
    const key = { fs: aclFs(fs), path: aclPath(path), subject_key: aclOwnerKey(owner), relation: FS_ACL_OWNER };
    const driver = await this.driver();
    await driver.transaction(async (tx) => {
      if ((await exactRows(tx, key.fs, key.path)).some((r) => r.relation === FS_ACL_OWNER)) return;
      await FsAclRecord.insert({ id: randomUUID(), ...key, path_hash: aclPathHash(key.path), expires_at: null, granted_by: null, created_at: utc(new Date()) });
    });
  }

  async deleteTree(fs: string, path: string): Promise<void> {
    const f = aclFs(fs);
    const p = aclPath(path);
    const driver = await this.driver();
    await driver.transaction(async (tx) => deleteIds((await tree(tx, f, p)).map((r) => r.id)));
  }

  async deletePath(fs: string, path: string): Promise<void> {
    const f = aclFs(fs);
    const p = aclPath(path);
    const driver = await this.driver();
    await driver.transaction(async (tx) => deleteIds((await exactRows(tx, f, p)).map((r) => r.id)));
  }

  async moveTree(fromFs: string, from: string, toFs: string, to: string): Promise<void> {
    const src = { fs: aclFs(fromFs), path: aclPath(from) };
    const dst = { fs: aclFs(toFs), path: aclPath(to) };
    if (src.fs === dst.fs && src.path === dst.path) return;
    checkMove(src.fs, src.path, dst.fs, dst.path);
    const driver = await this.driver();
    await driver.transaction(async (tx) => {
      const rows = await tree(tx, src.fs, src.path);
      const landing = rows.map((row) => ({ row, path: movedPath(src.path, dst.path, row.path) }));
      // A row too long for the path column goes: what it named falls under the moved parents' rows.
      const moves = landing.filter((m) => m.path.length <= FS_ACL_LIMITS.path);
      // Only a move onto an ancestor can land one moved row on another; no provider moves a directory there.
      const sources = new Set(rows.map((r) => r.path));
      if (src.fs === dst.fs && moves.some((m) => sources.has(m.path))) throw new InvalidArgument(`cannot move ${src.fs}:${src.path} onto ${dst.path}, which holds it`, 'to');
      const taken = new Set(moves.map((m) => rowKey(m.path, m.row)));
      const replaced = (await tree(tx, dst.fs, dst.path)).filter((r) => taken.has(rowKey(r.path, r))).map((r) => r.id);
      const dropped = landing.filter((m) => !moves.includes(m)).map((m) => m.row.id);
      await deleteIds([...replaced, ...dropped]);
      for (const m of moves) await FsAclRecord.update({ fs: dst.fs, path: m.path, path_hash: aclPathHash(m.path) }).where('id', m.row.id);
    });
  }

  async movePath(fromFs: string, from: string, toFs: string, to: string): Promise<void> {
    const src = { fs: aclFs(fromFs), path: aclPath(from) };
    const dst = { fs: aclFs(toFs), path: aclPath(to) };
    if (src.fs === dst.fs && src.path === dst.path) return;
    const driver = await this.driver();
    await driver.transaction(async (tx) => {
      // The destination's equal rows go first, else the UPDATE would break the unique key.
      const rows = await exactRows(tx, src.fs, src.path);
      const moving = new Set(rows.map((r) => rowKey(dst.path, r)));
      await deleteIds((await exactRows(tx, dst.fs, dst.path)).filter((r) => moving.has(rowKey(r.path, r))).map((r) => r.id));
      // One statement, so a row committed meanwhile moves too and one that left is not taken. `fs = ?` seeks the index;
      // equalsExactly decides, since `=` ignores case or trailing spaces under some collations (MySQL, MSSQL).
      await FsAclRecord.update({ fs: dst.fs, path: dst.path, path_hash: aclPathHash(dst.path) }).where({ fs: src.fs, path_hash: aclPathHash(src.path), path: src.path }).where(exactly(tx, 'fs', src.fs));
    });
  }

  /** The connection of FsAclRecord. The configured one must be that connection: the rows are written through the model. */
  private async driver(): Promise<OrmDriver> {
    const container = this.opts.container ?? DI.RootContainer;
    const name = this.opts.connection ?? fsAclConfig(container).connection;
    const orm = (await container.resolve(Orm)) as Orm;
    const asked = orm.Connections.get(name);
    if (!asked) throw new AuthzConfigError(`OrmFileAclStore: ${FS_ACL_CONNECTION_KEY} names connection ${JSON.stringify(name)}, which the ORM does not have (connections: ${[...orm.Connections.keys()].join(', ') || 'none'})`);
    const own = recordDriver();
    if (own !== asked) {
      throw new AuthzConfigError(`OrmFileAclStore: ${FS_ACL_CONNECTION_KEY} names connection ${JSON.stringify(name)}, but ${FsAclRecord.name} writes ${FS_ACL_TABLE} on connection ${JSON.stringify(own.Options.Name)}; remove the app's own db.Aliases['${FS_ACL_CONNECTION}'], which then follows ${FS_ACL_CONNECTION_KEY}, or set it to ${JSON.stringify(name)}`);
    }
    return own;
  }
}

const rowKey = (path: string, r: Row): string => `${path}\0${r.subject_key}\0${r.relation}`;

const utc = (date: Date): DateTime => DateTime.fromJSDate(date, { zone: 'utc' });

function exactly(driver: OrmDriver, column: string, value: string): RawQuery {
  const fragment = driver.Container.resolve(SqlExpressions).equalsExactly(driver.Container.resolve(IdentifierQuoter).quote(column), { sql: '?', bindings: [value] });
  return RawQuery.create(fragment.sql, [...fragment.bindings]);
}

function recordDriver(): OrmDriver {
  try {
    return modelDriver(FsAclRecord);
  } catch (err) {
    if (err instanceof OrmConnectionMissing) throw new AuthzConfigError(`${FsAclRecord.name}: no ORM connection answers to "${FS_ACL_CONNECTION}"; set db.Aliases['${FS_ACL_CONNECTION}']`, { cause: err });
    throw err;
  }
}

// Rows are read without a model, so no column converter runs: SQLite hands back ISO text, the others a Date.
function toDate(value: unknown, column: string): Date | null {
  if (value === null || value === undefined) return null;
  const instant = instantFromDb(value);
  if (!instant) throw new AuthzConfigError(`${FS_ACL_TABLE}.${column} holds an unreadable datetime ${JSON.stringify(value)}`);
  return instant.toJSDate();
}

function live(row: Row, at: Date): boolean {
  const until = toDate(row.expires_at, 'expires_at');
  return until === null || until.getTime() > at.getTime();
}

const oldestFirst = (rows: readonly Row[]): Row[] => [...rows].sort((a, b) => (toDate(a.created_at, 'created_at')?.getTime() ?? 0) - (toDate(b.created_at, 'created_at')?.getTime() ?? 0));

function rowOf(row: Row): FsAclRow {
  const expiresAt = toDate(row.expires_at, 'expires_at');
  return Object.freeze({
    fs: row.fs,
    path: row.path,
    subject: subjectOfKey(row.subject_key, `${FS_ACL_TABLE} row ${row.id}`),
    relation: row.relation,
    ...(expiresAt ? { expiresAt } : {}),
    ...(row.granted_by ? { grantedBy: row.granted_by } : {}),
  });
}

async function exactRows(driver: OrmDriver, fs: string, path: string): Promise<Row[]> {
  const rows = ((await driver.select().from(FS_ACL_TABLE).where({ fs, path_hash: aclPathHash(path), path })) ?? []) as Row[];
  return rows.filter((r) => r.fs === fs && r.path === path);
}

/**
 * The rows at `path` and under it ('' = every row of the filesystem). `whereStartsWith` only narrows the read (it may
 * ignore case under the column's collation); the exact test in code decides.
 */
async function tree(driver: OrmDriver, fs: string, path: string): Promise<Row[]> {
  if (path === '') return (((await driver.select().from(FS_ACL_TABLE).where({ fs })) ?? []) as Row[]).filter((r) => r.fs === fs);
  const below = ((await driver.select().from(FS_ACL_TABLE).where({ fs }).whereStartsWith('path', `${path}/`)) ?? []) as Row[];
  return [...(await exactRows(driver, fs, path)), ...below.filter((r) => r.fs === fs && r.path.startsWith(`${path}/`))];
}

async function deleteIds(ids: readonly string[]): Promise<void> {
  for (const part of chunk(ids, IN_CHUNK)) await FsAclRecord.destroy().whereIn('id', part);
}
