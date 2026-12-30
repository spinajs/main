import { anyTag, rowTag } from '@spinajs/cache';
import { Autoinject, Container, Injectable, Singleton } from '@spinajs/di';
import type { Constructor, IContainer } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { ORM_CONNECTION, Orm } from '@spinajs/orm';
import type { ModelBase, OrmDriver } from '@spinajs/orm';
import { WriteTagPublisher } from './publish.js';
import { CacheableModels } from './cacheable-models.js';
import type { CacheableEntry } from './cacheable-models.js';
import { blindTags } from './tags.js';
import { rowTagKey } from './tag-value.js';
import { partitionTags } from './write-tags.js';

/** For a write the ORM cannot see: raw SQL, another application, a trigger. Inside a transaction it applies after the commit. */
@Singleton()
@Injectable()
export class CachedModelInvalidator {
  @Autoinject(Container)
  protected Container: IContainer;

  @Autoinject(CacheableModels)
  protected Models: CacheableModels;

  @Autoinject(WriteTagPublisher)
  protected Publisher: WriteTagPublisher;

  /** Drops every entry that read the model's table. */
  public async model(model: Constructor<ModelBase>): Promise<void> {
    const entry = this.declared(model);
    await this.Publisher.publish(this.driverOf(model, entry), blindTags(entry));
  }

  /** Drops the entries of one row; a model with partitions is dropped whole unless `partitions` names the row's values. */
  public async row(model: Constructor<ModelBase>, key: unknown, partitions?: Readonly<Record<string, unknown>>): Promise<void> {
    const entry = this.declared(model);
    const id = rowTagKey(entry.descriptor, key);
    const parts = id === undefined ? undefined : partitionTags(entry, { key, before: partitions ?? {} });
    const tags = id === undefined || parts === undefined ? blindTags(entry) : [rowTag(entry.table, id), ...parts, anyTag(entry.table)];
    await this.Publisher.publish(this.driverOf(model, entry), tags);
  }

  private declared(model: Constructor<ModelBase>): CacheableEntry {
    const entry = this.Models.of(model);
    if (entry === undefined) throw new InvalidArgument(`CachedModelInvalidator: ${model.name} is not declared cacheable, so nothing of it is cached`);
    return entry;
  }

  // The model's writes run on the routed driver, and only that driver knows whether a transaction is open.
  private driverOf(model: Constructor<ModelBase>, entry: CacheableEntry): OrmDriver | undefined {
    if (!this.Container.get(Orm)) return undefined;
    return this.Container.resolve(ORM_CONNECTION, [entry.connection, model]) ?? undefined;
  }
}
