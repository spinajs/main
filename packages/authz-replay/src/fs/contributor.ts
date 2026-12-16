import { GLOBAL_OBJECT, GLOBAL_TYPE, StoreUnreadable, TupleSourceGap } from '@spinajs/authz-ir';
import type { CurrentItem, HistoryEdge, ObjectRef, RelationDef, RelationName, ReplayChange, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';
import { FS_ACL_LIMITS, FS_ACL_TABLE, FS_ANCESTRY, FS_RESOURCE_TYPES, FsAclRecord, aclPathChain, aclPathHash, fsAclConfig, fsAncestors, parseFsRef, subjectOfKey } from '@spinajs/authz-fs';
import { roleRelation } from '@spinajs/authz-rbac';
import type { AssignmentSubject } from '@spinajs/authz-rbac';
import { Injectable, Singleton } from '@spinajs/di';
import { historyOf } from '@spinajs/orm-history';
import { ReplayBudgetExceeded, replayLimits } from '@spinajs/replay';

import { AUTHZ_REPLAY_DOMAIN, RowContributors, oneEntity } from '../index.js';
import type { KindLayout } from '../index.js';

type RowImage = Readonly<Record<string, unknown>>;

interface AclRow {
  readonly fs: string;
  readonly path: string;
  readonly relation: string;
  readonly subject: TupleSubjectRef;
  readonly expiresAt: number | null;
}

// The subject of a current row whose image does not decode; nothing reads it, subjectAt makes the key a gap first.
const UNREADABLE: TupleSubjectRef = { type: '', id: '' };

const isRecord = (v: unknown): v is RowImage => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';

/** null: no expiry; undefined: not an instant. Images hold the trail's ISO text. */
function expiryOf(v: unknown): number | null | undefined {
  if (v === null) return null;
  const ms = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isNaN(ms) ? undefined : ms;
}

function subjectRef(s: AssignmentSubject): TupleSubjectRef {
  if (!('set' in s)) return { type: s.type, id: s.id };
  const { role, scope } = s.set;
  const id = scope.id ?? (scope.type === GLOBAL_TYPE ? GLOBAL_OBJECT.id : undefined);
  if (id === undefined) throw new StoreUnreadable(`the set ${scope.type}#${role} names no object`);
  return { type: scope.type, id, relation: roleRelation(role) };
}

/** The row an `fs_acl` image holds, its subject as the IR names it; undefined when it holds none. */
function aclRowOf(image: unknown): AclRow | undefined {
  if (!isRecord(image)) return undefined;
  const { fs, path, relation, subject_key, expires_at } = image;
  if (!isText(fs) || !isText(path) || !isText(relation) || !isText(subject_key) || !('expires_at' in image)) return undefined;
  const expiresAt = expiryOf(expires_at);
  if (expiresAt === undefined) return undefined;
  try {
    return { fs, path, relation, subject: subjectRef(subjectOfKey(subject_key, FS_ACL_TABLE)), expiresAt };
  } catch {
    return undefined;
  }
}

function requireRow(image: unknown, what: string): AclRow {
  const row = aclRowOf(image);
  if (row === undefined) throw new StoreUnreadable(`${what} holds no file ACL row`);
  return row;
}

/** The row's path as a ref; `covers` compares the filesystem and the path, never the type. */
const pathRef = (fs: string, path: string): ObjectRef => (path === '' ? { type: 'fs', id: fs } : { type: 'dir', id: `${fs}:${path}` });

const placedOn = (row: AclRow, object: ObjectRef, relation: RelationName): boolean => {
  const read = parseFsRef(object);
  return read !== undefined && row.fs === read.fs && row.relation === relation && aclPathChain(read.path).includes(row.path);
};

const isFsType = (type: TypeName): boolean => FS_RESOURCE_TYPES.some((t) => t === type);

/**
 * Rebuilds the file ACL relations (`FsAclRelation`, kind `acl`) at a decision's instant from the row history of
 * `fs_acl`. A row on a path holds on the path, everything under it and nothing else, as `FsAclRelation` reads it: a read
 * of a ref takes the rows of its path chain, and a change reaches the reads of every ref under the row's paths. The
 * `parent` of a file or a directory (`ancestor` via `fs`) is derived from its path, with no history.
 */
@Singleton()
@Injectable(RowContributors)
export class FsAclRowContributor extends RowContributors {
  readonly kind = 'acl' as const;
  /** `expires_at` is a `dateTime` column: milliseconds on every dialect. */
  readonly precisionMs = 1;
  readonly layout: KindLayout = oneEntity('acl', FS_ACL_TABLE);

  serves(source: RelationDef['source']): boolean {
    if (source.kind === 'ancestor') return source.via === FS_ANCESTRY;
    return source.kind === 'resolver' && isFsType(source.type) && fsAclConfig().relations.includes(source.relation);
  }

  coverageType(): undefined {
    return undefined;
  }

  async current(object: ObjectRef, relation: RelationName): Promise<CurrentItem<TupleSubjectRef>[]> {
    const parsed = parseFsRef(object);
    if (parsed === undefined || parsed.fs.length > FS_ACL_LIMITS.fs) return [];
    const { maxKeys } = replayLimits(AUTHZ_REPLAY_DOMAIN);
    const out: CurrentItem<TupleSubjectRef>[] = [];
    for (const path of aclPathChain(parsed.path).filter((p) => p.length <= FS_ACL_LIMITS.path)) {
      const rows = await historyOf(FsAclRecord).currentWhere({ fs: parsed.fs, path_hash: aclPathHash(path), relation }, maxKeys + 1);
      for (const [key, image] of rows) if (image.path === path) out.push({ key, image, subject: aclRowOf(image)?.subject ?? UNREADABLE });
      if (out.length > maxKeys) throw new ReplayBudgetExceeded('maxKeys', out.length);
    }
    return out;
  }

  currentReverse(subject: TupleSubjectRef, relation: RelationName, objectType: TypeName, source?: RelationDef['source']): Promise<CurrentItem<ObjectRef>[]> {
    const key = `${objectType}#${relation}@${subject.type}:${subject.id}`;
    const reason = source?.kind === 'ancestor' ? 'the paths under a directory are not listed' : 'a file ACL row holds on the paths under it, which no row lists';
    return Promise.reject(new TupleSourceGap([], [{ kind: 'acl', key, origin: 'gap', reason }]));
  }

  /** A move touches the reads of both its paths; `subjectAt` with the read tells which one the row held on at T. */
  edges(change: ReplayChange): HistoryEdge[] {
    const out: HistoryEdge[] = [];
    for (const image of [change.payload, change.before]) {
      if (image === null || image === undefined) continue;
      // Every image the change carries must decode: one that does not could hide where the row was.
      const row = aclRowOf(image);
      if (row === undefined) throw new StoreUnreadable(`acl change seq ${change.seq} holds an image that is no file ACL row`);
      const object = pathRef(row.fs, row.path);
      if (!out.some((e) => e.object.type === object.type && e.object.id === object.id && e.relation === row.relation)) out.push({ key: change.key, object, relation: row.relation, subject: row.subject });
    }
    if (out.length === 0) throw new StoreUnreadable(`acl change seq ${change.seq} holds an image that is no file ACL row`);
    return out;
  }

  covers(edge: HistoryEdge, object: ObjectRef): boolean {
    const read = parseFsRef(object);
    const row = parseFsRef(edge.object);
    return read !== undefined && row !== undefined && read.fs === row.fs && aclPathChain(read.path).includes(row.path);
  }

  derived(object: ObjectRef, _relation: RelationName, source: RelationDef['source']): TupleSubjectRef[] | undefined {
    if (source.kind !== 'ancestor') return undefined;
    // A filesystem's parent is $global, which the IR reads without asking a contributor.
    const parent = object.type === 'fs' ? undefined : fsAncestors(object)?.[1];
    if (parent === undefined || typeof parent.id !== 'string') throw new StoreUnreadable(`${object.type}:${object.id} is not a file or directory ref`);
    return [{ type: parent.type, id: parent.id }];
  }

  subjectAt(image: unknown, at: Date, read?: { readonly object: ObjectRef; readonly relation: RelationName }): TupleSubjectRef | undefined {
    const row = requireRow(image, 'the image');
    if (read !== undefined && !placedOn(row, read.object, read.relation)) return undefined;
    return row.expiresAt === null || row.expiresAt > at.getTime() ? row.subject : undefined;
  }
}
