import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import shipped from '../src/config/cache-orm.js';
import { Cacheable, CacheableModels, blindTags, cacheOrmSettings, registerCacheable } from '../src/index.js';

class CacheOrmConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return { cache: { orm: { replicaGuardMs: 10, onOpaque: 'skip', tagLog: { batch: 7, connection: 'logs' } } } };
  }
}

@Connection('reg')
@Model('Reg_Order')
@Cacheable({ ttl: '5m', partitionBy: ['shop_id', 'shop_id'], cache: 'reg' })
class RegOrder extends ModelBase<RegOrder> {
  @Primary()
  public Id!: number;

  public shop_id!: number;
}

class RegSpecialOrder extends RegOrder {}

@Connection('reg')
@Model('reg_order_archive')
class RegOrderArchive extends RegOrder {}

@Connection('reg')
@Model('reg_plain')
class RegPlain extends ModelBase<RegPlain> {
  @Primary()
  public Id!: number;
}

@Connection('reg')
@Model('reg_other')
class RegOther extends ModelBase<RegOther> {
  @Primary()
  public Id!: number;
}

class RegUnmapped extends ModelBase<RegUnmapped> {}

const models = (): CacheableModels => DI.resolve(CacheableModels);

describe('cacheable models', () => {
  it('finds a declared model by its class, by a subclass and by its table in any case', () => {
    const entry = models().of(RegOrder);

    expect(entry).to.include({ model: RegOrder, table: 'reg_order', connection: 'reg', ttl: '5m', cache: 'reg' });
    expect(entry?.partitionBy).to.deep.eq(['shop_id']);
    expect(entry?.primaryKey).to.deep.eq(['Id']);
    expect(models().of(RegSpecialOrder)).to.deep.eq(entry);
    expect(models().ofTable('REG_ORDER')).to.deep.eq(entry);
    expect(models().of(RegUnmapped)).to.eq(undefined);
    expect(models().of(undefined)).to.eq(undefined);
    expect(models().Any).to.eq(true);
  });

  it('tracks a subclass with its own @Model on its own table, with the options of its base', () => {
    const entry = models().of(RegOrderArchive);

    expect(entry).to.include({ model: RegOrderArchive, table: 'reg_order_archive', connection: 'reg', ttl: '5m', cache: 'reg' });
    expect(models().ofTable('reg_order_archive')?.model).to.eq(RegOrderArchive);
    expect(models().ofTable('reg_order')?.model).to.eq(RegOrder);
  });

  it('declares a model without options: tracked, its lookups not cached', () => {
    registerCacheable(RegPlain);

    expect(models().of(RegPlain)).to.include({ table: 'reg_plain', connection: 'reg', ttl: undefined, cache: undefined });
    expect(models().of(RegPlain)?.partitionBy).to.deep.eq([]);
    expect(models().all().map((entry) => entry.table)).to.include.members(['reg_order', 'reg_order_archive', 'reg_plain']);
  });

  it('refuses options it cannot honour', () => {
    const bad: Array<[unknown, string]> = [
      [{ ttl: 0 }, 'RegOther: registerCacheable(): ttl must be above 0, got 0'],
      [{ ttl: true }, "RegOther: registerCacheable(): ttl must be milliseconds or a duration such as '5m', got true"],
      [{ ttl: 'soon' }, 'cannot parse duration'],
      [{ partitionBy: 'shop_id' }, 'RegOther: registerCacheable(): partitionBy must be a list of column names, got "shop_id"'],
      [{ partitionBy: [''] }, 'partitionBy must be a list of column names'],
      [{ cache: '' }, 'RegOther: registerCacheable(): cache must be a cache name, got ""'],
      [{ ttl: '1m', size: 3 }, "RegOther: registerCacheable(): unknown option 'size'"],
      ['5m', 'RegOther: registerCacheable(): options must be an object'],
    ];

    for (const [options, message] of bad) {
      expect(() => {
        Reflect.apply(registerCacheable, undefined, [RegOther, options]);
      }, JSON.stringify(options)).to.throw(InvalidArgument, message);
    }
    expect(() => {
      Reflect.apply(registerCacheable, undefined, [{}]);
    }).to.throw(InvalidArgument, 'registerCacheable(): the model must be a class');
    expect(models().of(RegOther)).to.eq(undefined);
  });

  it('refuses a second declaration with other options and accepts the same one again', () => {
    registerCacheable(RegOther, { partitionBy: ['a'] });
    registerCacheable(RegOther, { partitionBy: ['a'] });

    expect(() => registerCacheable(RegOther, { partitionBy: ['b'] })).to.throw(InvalidArgument, 'RegOther is already declared cacheable with other options');
  });

  it('reads cache.orm over its defaults, and the defaults without a configuration', async () => {
    const defaults = shipped.cache.orm;
    expect(cacheOrmSettings()).to.deep.eq(defaults);

    DI.register(CacheOrmConfiguration).as(Configuration);
    try {
      await DI.resolve(Configuration);

      expect(cacheOrmSettings()).to.deep.eq({ ...defaults, replicaGuardMs: 10, onOpaque: 'skip', tagLog: { ...defaults.tagLog, batch: 7, connection: 'logs' } });
    } finally {
      DI.unregister(Configuration, CacheOrmConfiguration);
      DI.clearCache();
    }
  });
});

describe('CacheableModels.readTags', () => {
  it('names the rows, the partitions or the whole table of a tracked table', () => {
    expect(models().readTags([{ table: 'Reg_Order', kind: 'row', keys: ['1', '2'] }])).to.deep.eq({ tags: ['row:reg_order:1', 'row:reg_order:2', 'bulk:reg_order'], tables: ['reg_order'], untracked: [] });
    expect(models().readTags([{ table: 'reg_order', kind: 'part', column: 'shop_id', values: ['5', '6'] }]).tags).to.deep.eq(['part:reg_order:shop_id=5', 'part:reg_order:shop_id=6', 'bulk:reg_order']);
    expect(models().readTags([{ table: 'reg_order', kind: 'any' }]).tags).to.deep.eq(['any:reg_order']);
  });

  it('names the whole table for a write that knows none of its rows', () => {
    const entry = models().of(RegOrder);
    if (entry === undefined) throw new Error('RegOrder is not declared');
    expect(blindTags(entry)).to.deep.eq(['any:reg_order', 'bulk:reg_order']);
  });

  it('lists the tables no cacheable model maps', () => {
    expect(models().readTags([{ table: 'reg_order', kind: 'any' }, { table: 'audit_event', kind: 'any' }])).to.deep.eq({ tags: ['any:reg_order'], tables: ['reg_order'], untracked: ['audit_event'] });
  });
});
