import { anyTag, rowTag } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import type { Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ORM_CONNECTION, Orm } from '@spinajs/orm';
import type { ModelBase, OrmDriver } from '@spinajs/orm';
import { WriteTagPublisher } from './publish.js';
import { CacheableModels } from './cacheable-models.js';
import type { CacheableEntry } from './cacheable-models.js';
import { blindTags } from './tags.js';
import { rowTagKey } from './tag-value.js';
import { partitionTags } from './write-tags.js';

function declared(model: Constructor<ModelBase>, call: string): CacheableEntry {
  const entry = DI.resolve(CacheableModels).of(model);
  if (entry === undefined) throw new InvalidArgument(`${call}(): ${model.name} is not declared cacheable, so nothing of it is cached`);
  return entry;
}

// The model's writes run on the routed driver, and only that driver knows whether a transaction is open.
const driverOf = (model: Constructor<ModelBase>, entry: CacheableEntry): OrmDriver | undefined =>
  DI.get(Orm) === undefined ? undefined : (DI.resolve(ORM_CONNECTION, [entry.connection, model]) ?? undefined);

/** For a write the ORM cannot see (raw SQL, another application, a trigger): drops every entry that read the table. */
export async function invalidateModel(model: Constructor<ModelBase>): Promise<void> {
  const entry = declared(model, 'invalidateModel');
  await DI.resolve(WriteTagPublisher).publish(driverOf(model, entry), blindTags(entry));
}

/** Drops the entries of one row; a model with partitions is dropped whole unless `partitions` names the row's values. */
export async function invalidateRow(model: Constructor<ModelBase>, key: unknown, partitions?: Readonly<Record<string, unknown>>): Promise<void> {
  const entry = declared(model, 'invalidateRow');
  const id = rowTagKey(entry.descriptor, key);
  const parts = id === undefined ? undefined : partitionTags(entry, { key, before: partitions ?? {} });
  const tags = id === undefined || parts === undefined ? blindTags(entry) : [rowTag(entry.table, id), ...parts, anyTag(entry.table)];
  await DI.resolve(WriteTagPublisher).publish(driverOf(model, entry), tags);
}
