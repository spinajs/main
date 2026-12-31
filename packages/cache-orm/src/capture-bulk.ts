import { isDeepStrictEqual } from 'node:util';
import { CACHE_METRICS, anyTag, rowTag } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { WriteObserver, extractModelDescriptor, findColumn, supportsRowLocks } from '@spinajs/orm';
import type { CaptureInterest, CaptureKind, CapturedWrite, RowChange, WriteStatement } from '@spinajs/orm';
import { unique } from '@spinajs/util';
import { CacheableModels } from './cacheable-models.js';
import type { CacheableEntry } from './cacheable-models.js';
import type { BulkWritesPolicy } from './config.js';
import { WriteTagPublisher } from './publish.js';
import { modelValue, rowTagKey } from './tag-value.js';
import { blindTags } from './tags.js';
import { knownRowTags, partitionTags } from './write-tags.js';

/** What `capturedTags` reads of a `CapturedWrite`. */
export interface CapturedRows {
  readonly kind: CaptureKind;
  readonly rows: readonly RowChange[];
  readonly keylessRows: number;
  readonly unknownKeys: boolean;
}

const moved = (row: RowChange): boolean => row.before === undefined || row.after === undefined || !isDeepStrictEqual(row.before, row.after);

/**
 * WriteCaptureConfinement keeps the statement inside the keys the capture read, so the count only has to fit them: a delete
 * removed exactly the rows gone; an update counted at least the rows whose read values moved (most dialects count matched
 * rows, MySQL without FOUND_ROWS changed ones) and at most every row read.
 */
function countFits(write: CapturedRows, affected: number): boolean {
  if (write.kind === 'delete') return affected === write.rows.filter((row) => row.after === undefined).length;
  return write.rows.filter(moved).length <= affected && affected <= write.rows.length;
}

/** A captured row holds what the database stores; partitions are named by the model's values. */
const modelRow = (entry: CacheableEntry, row: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(row).map(([column, stored]) => [column, modelValue(entry.descriptor, column, stored)]));

/**
 * The tags of an update or delete from the rows the write capture read (`bulkWrites: 'capture'`): every row read, so a row
 * read and left alone costs a miss; undefined when it changed no row. The whole table when a changed row may be missing.
 */
export function capturedTags(entry: CacheableEntry, write: CapturedRows, affected: number | undefined): string[] | undefined {
  if (affected === undefined || write.unknownKeys || write.keylessRows > 0 || !countFits(write, affected)) return blindTags(entry);
  if (affected === 0) return undefined;
  const pk = entry.primaryKey[0];
  const tags: string[] = [];
  for (const row of write.rows) {
    // An update row with no after moved its key, and the new key was never read.
    if (row.before === undefined || (write.kind === 'update' && row.after === undefined)) return blindTags(entry);
    const before = modelRow(entry, row.before);
    const key: unknown = Reflect.get(before, pk);
    const id = rowTagKey(entry.descriptor, key);
    if (id === undefined) return blindTags(entry);
    const parts = partitionTags(entry, row.after === undefined ? { key, before } : { key, before, after: modelRow(entry, row.after) });
    if (parts === undefined) return blindTags(entry);
    tags.push(rowTag(entry.table, id), ...parts);
  }
  return unique([...tags, anyTag(entry.table)]);
}

declare module '@spinajs/orm' {
  interface BuilderContext {
    /** A bulk write CacheWriteObserver took; `handed` once CacheInvalidationMiddleware saw it run, with its count. */
    cacheCapture?: { readonly entry: CacheableEntry; readonly handed: boolean; readonly affected: number | undefined };
  }
}

/**
 * `cache.orm.bulkWrites: 'capture'`: an update or delete whose rows the ORM does not know bumps the rows and partitions
 * the write capture reads instead of the whole table. CacheInvalidationMiddleware leaves each taken statement to it.
 */
@Injectable(WriteObserver)
export class CacheWriteObserver extends WriteObserver {
  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  @Autoinject(WriteTagPublisher)
  protected Publisher: WriteTagPublisher;

  @Config('cache.orm.bulkWrites')
  protected BulkWrites: BulkWritesPolicy;

  @Config('db.WriteCapture.MaxRows')
  protected MaxRows: number;

  @Config('db.WriteCapture.Required')
  protected Required: string[];

  @Logger('cache')
  protected Log: Log;

  /** A failure here never fails the write, which then bumps the whole table. */
  public interest(statement: WriteStatement): CaptureInterest | undefined {
    try {
      return this.wanted(statement);
    } catch (error) {
      this.captureFailed(error);
      return undefined;
    }
  }

  public async observe(write: CapturedWrite): Promise<void> {
    const taken = write.query.Context.cacheCapture;
    if (taken?.handed !== true) {
      write.query.Context.cacheCapture = undefined;
      return;
    }
    const tags = this.tagsOf(taken.entry, write, taken.affected);
    if (tags !== undefined) await this.Publisher.publish(write.driver, tags);
    // Kept until published: when the tag-log append fails and the caller commits anyway, the hand-over's whole-table tags still run.
    write.query.Context.cacheCapture = undefined;
  }

  private wanted(statement: WriteStatement): CaptureInterest | undefined {
    statement.query.Context.cacheCapture = undefined;
    if (statement.kind === 'insert' || !this.Models.Any || this.BulkWrites !== 'capture') return undefined;
    const entry = this.Models.ofWrite(statement.query);
    if (entry === undefined || !this.capturable(statement, entry) || knownRowTags(entry, statement.query) !== undefined) return undefined;
    statement.query.Context.cacheCapture = { entry, handed: false, affected: undefined };
    return { columns: entry.partitionBy, transactional: true };
  }

  /** What the capture can read for this entry without failing the write or lifting a refusal, and read reliably. */
  private capturable(statement: WriteStatement, entry: CacheableEntry): boolean {
    const descriptor = extractModelDescriptor(statement.model);
    if (!descriptor || descriptor.PrimaryKey.length !== 1 || descriptor.PrimaryKey[0] !== entry.primaryKey[0]) return false;
    // A builder pointed at another table with in(): the capture reads the model's own table.
    if (descriptor.TableName.toLowerCase() !== entry.table) return false;
    // A capture above MaxRows fails the write, and the count is known only after the capture's key read.
    if (this.MaxRows > 0) return false;
    // Taking a write the capture refuses unobserved would let it through. The capture matches listed names its own way
    // (any case, the table part of a qualified name) and does not export that rule, so any list keeps this observer out.
    if (this.Required.length > 0) return false;
    // Without row locks another writer can change the rows between the capture's read and the statement.
    if (!supportsRowLocks(statement.query.Driver)) return false;
    // The row under its new key is never reported, so such an update ends whole-table anyway.
    if (statement.kind === 'update' && entry.primaryKey.some((column) => Object.hasOwn(statement.query.Value, column))) return false;
    return entry.partitionBy.every((column) => findColumn(descriptor.Columns, column)?.Name === column);
  }

  private tagsOf(entry: CacheableEntry, write: CapturedWrite, affected: number | undefined): string[] | undefined {
    try {
      return capturedTags(entry, write, affected);
    } catch (error) {
      this.Publisher.failed(error);
      return blindTags(entry);
    }
  }

  private captureFailed(error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'capture' });
    try {
      this.Log.warn({ op: 'capture', error }, 'cache-orm: capture failed; the write bumps the whole table');
    } catch {
      // A logger that cannot write must not fail the write.
    }
  }
}
