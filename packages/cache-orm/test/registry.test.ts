import 'mocha';
import { expect } from 'chai';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import { CACHE_ORM_DEFAULTS, Cacheable, blindTags, cacheOrmSettings, cacheableOf, cacheableTable, readTags, registerCacheable, unregisterCacheable } from '../src/index.js';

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

describe('the cacheable registry', () => {
  afterEach(() => {
    unregisterCacheable(RegPlain);
    unregisterCacheable(RegOther);
  });

  it('finds a declared model by its class, by a subclass and by its table in any case', () => {
    const entry = cacheableOf(RegOrder);

    expect(entry).to.include({ table: 'reg_order', connection: 'reg', ttl: '5m', cache: 'reg' });
    expect(entry?.partitionBy).to.deep.eq(['shop_id']);
    expect(entry?.primaryKey).to.deep.eq(['Id']);
    expect(cacheableOf(RegSpecialOrder)).to.eq(entry);
    expect(cacheableTable('REG_ORDER')).to.eq(entry);
    expect(cacheableOf(RegPlain)).to.eq(undefined);
  });

  it('declares a model without options: tracked, its lookups not cached', () => {
    registerCacheable(RegPlain);

    expect(cacheableOf(RegPlain)).to.include({ table: 'reg_plain', connection: 'reg', ttl: undefined, cache: undefined });
    expect(cacheableOf(RegPlain)?.partitionBy).to.deep.eq([]);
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
  });

  it('refuses a second declaration with other options and accepts the same one again', () => {
    registerCacheable(RegOther, { partitionBy: ['a'] });
    registerCacheable(RegOther, { partitionBy: ['a'] });

    expect(() => registerCacheable(RegOther, { partitionBy: ['b'] })).to.throw(InvalidArgument, 'RegOther is already declared cacheable with other options');
  });

  it('reads cache.orm over its defaults, and the defaults without a configuration', async () => {
    expect(cacheOrmSettings()).to.deep.eq(CACHE_ORM_DEFAULTS);

    DI.register(CacheOrmConfiguration).as(Configuration);
    try {
      await DI.resolve(Configuration);

      expect(cacheOrmSettings()).to.deep.eq({ ...CACHE_ORM_DEFAULTS, replicaGuardMs: 10, onOpaque: 'skip', tagLog: { ...CACHE_ORM_DEFAULTS.tagLog, batch: 7, connection: 'logs' } });
    } finally {
      DI.unregister(Configuration, CacheOrmConfiguration);
      DI.clearCache();
    }
  });
});

describe('readTags', () => {
  it('names the rows, the partitions or the whole table of a tracked table', () => {
    expect(readTags([{ table: 'Reg_Order', kind: 'row', keys: ['1', '2'] }])).to.deep.eq({ tags: ['row:reg_order:1', 'row:reg_order:2', 'bulk:reg_order'], tables: ['reg_order'], untracked: [] });
    expect(readTags([{ table: 'reg_order', kind: 'part', column: 'shop_id', values: ['5', '6'] }]).tags).to.deep.eq(['part:reg_order:shop_id=5', 'part:reg_order:shop_id=6', 'bulk:reg_order']);
    expect(readTags([{ table: 'reg_order', kind: 'any' }]).tags).to.deep.eq(['any:reg_order']);
  });

  it('names the whole table for a write that knows none of its rows', () => {
    const entry = cacheableOf(RegOrder);
    if (entry === undefined) throw new Error('RegOrder is not declared');
    expect(blindTags(entry)).to.deep.eq(['any:reg_order', 'bulk:reg_order']);
  });

  it('lists the tables no cacheable model declares', () => {
    expect(readTags([{ table: 'reg_order', kind: 'any' }, { table: 'audit_event', kind: 'any' }])).to.deep.eq({ tags: ['any:reg_order'], tables: ['reg_order'], untracked: ['audit_event'] });
  });
});
