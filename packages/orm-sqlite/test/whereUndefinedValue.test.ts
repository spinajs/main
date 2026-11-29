import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { BelongsTo, Connection, ICompilerOutput, Model, ModelBase, Orm, Primary, SingleRelation, Wrapper } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import { SqliteOrmDriver } from '../src/index.js';
import { ConnectionConf, db } from './common.js';

@Connection('sqlite')
@Model('wu_owner')
class WuOwner extends ModelBase<WuOwner> {
  @Primary()
  public Id: number;

  public Sign: string;
}

@Connection('sqlite')
@Model('wu_item')
class WuItem extends ModelBase<WuItem> {
  @Primary()
  public Id: number;

  public Sign: string;

  public N: number;

  @BelongsTo(WuOwner, 'owner_id', 'Id')
  public Owner: SingleRelation<WuOwner>;
}

const ACCEPTED = ['=', '!=', '<>', '<', '<=', '>', '>=', '<=>', 'like', 'rlike', 'regexp', 'in', 'not in', 'IN', 'between', 'not between', 'is null', 'is not null'];

function driver(): SqliteOrmDriver {
  return db().Connections.get('sqlite') as SqliteOrmDriver;
}

function items() {
  return driver().select().select('Sign').from('wu_item').orderBy('Id');
}

function compiled(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): [string | null, unknown[] | null] {
  const out = query.toDB() as ICompilerOutput;
  return [out.expression, out.bindings];
}

async function signs(query: PromiseLike<unknown> = items()): Promise<string[]> {
  return ((await query) as { Sign: string }[]).map((r) => r.Sign);
}

function refusal(operator: string, column: string): string {
  return `operator ${operator} cannot be used with undefined value for column ${column}`;
}

describe('sqlite where() with an undefined value', function () {
  this.timeout(30000);

  before(() => {
    DI.register(ConnectionConf).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');
  });

  beforeEach(async () => {
    await DI.resolve(Orm);
    await driver()
      .schema()
      .createTable('wu_owner', (table) => {
        table.int('Id').primaryKey();
        table.text('Sign');
      });
    await driver()
      .schema()
      .createTable('wu_item', (table) => {
        table.int('Id').primaryKey();
        table.text('Sign');
        table.int('N');
        table.int('owner_id');
      });
    await db().reloadTableInfo();
    await driver()
      .insert()
      .into('wu_owner')
      .values([
        { Id: 1, Sign: '<' },
        { Id: 2, Sign: 'a' },
      ]);
    await driver()
      .insert()
      .into('wu_item')
      .values([
        { Id: 1, Sign: '<', N: 0, owner_id: 1 },
        { Id: 2, Sign: 'a', N: 1, owner_id: 2 },
        { Id: 3, Sign: '!=', N: 2, owner_id: 2 },
        { Id: 4, Sign: '', N: 3, owner_id: 1 },
      ]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  describe('three arguments with an undefined value', () => {
    it('throws for every accepted operator, naming the operator and the column', () => {
      for (const op of ACCEPTED) {
        expect(() => items().where('Sign', op, undefined), op).to.throw(InvalidArgument, refusal(op, 'Sign'));
      }
    });

    it('names the column of a wrapped column', () => {
      expect(() => items().where(Wrapper.Text('Sign'), '<', undefined)).to.throw(InvalidArgument, refusal('<', 'Sign'));
    });

    it('throws for an invalid operator instead of comparing with it, naming the column and not the middle argument', () => {
      expect(() => items().where('Sign', 'bogus', undefined)).to.throw(InvalidArgument, 'where() on column Sign got three arguments with an undefined value and no operator; for column = value pass two arguments');

      const secret = `sk_live_${'x'.repeat(10_000)}`;
      expect(() => items().where('Sign', secret, undefined))
        .to.throw(InvalidArgument)
        .with.property('message')
        .that.does.not.contain('sk_live_');
    });

    it('keeps the invalid operator message when a value is given', () => {
      expect(() => items().where('Sign', 'bogus', 'x')).to.throw(InvalidArgument, 'operator bogus is invalid');
    });

    it('throws through orWhere() and andWhere()', () => {
      expect(() => items().where('Sign', 'a').orWhere('Sign', '<', undefined)).to.throw(InvalidArgument, refusal('<', 'Sign'));
      expect(() => items().where('Sign', 'a').andWhere('Sign', '!=', undefined)).to.throw(InvalidArgument, refusal('!=', 'Sign'));
    });

    it('throws through whereNot()', () => {
      expect(() => items().whereNot('Sign', undefined)).to.throw(InvalidArgument, refusal('!=', 'Sign'));
    });

    it('throws on an update builder', () => {
      expect(() => driver().update().in('wu_item').update({ Sign: 'X' }).where('Sign', '<', undefined)).to.throw(InvalidArgument, refusal('<', 'Sign'));
    });

    it('throws on a delete builder and removes no row', async () => {
      let error: unknown;
      try {
        await driver().del().from('wu_item').where('Sign', '<', undefined);
      } catch (e) {
        error = e;
      }

      expect(await signs()).to.deep.eq(['<', 'a', '!=', '']);
      expect(error).to.be.instanceOf(InvalidArgument);
    });

    it('throws through the static Model.where() and a model query', () => {
      expect(() => WuItem.where('Sign', '<', undefined)).to.throw(InvalidArgument, refusal('<', 'Sign'));
      expect(() => WuItem.query().where('Sign', '>', undefined)).to.throw(InvalidArgument, refusal('>', 'Sign'));
    });

    it('throws for a relation column and a column of a relation', () => {
      expect(() => WuItem.where('Owner', '=', undefined)).to.throw(InvalidArgument, refusal('=', 'owner_id'));
      expect(() => WuItem.query().where('Owner.Sign', '<', undefined)).to.throw(InvalidArgument, refusal('<', 'Sign'));
    });
  });

  describe('every other form as before', () => {
    it('reads two arguments as an equality, also when the value is an operator', async () => {
      expect(compiled(items().where('Sign', '<'))).to.deep.eq(['SELECT `Sign` FROM `wu_item` WHERE `Sign` = ? ORDER BY `Id` ASC', ['<']]);
      expect(await signs(items().where('Sign', '<'))).to.deep.eq(['<']);
      expect(await signs(items().where('Sign', 'a').orWhere('Sign', '!='))).to.deep.eq(['a', '!=']);
    });

    it('refuses an undefined value in two arguments with the old message', () => {
      expect(() => items().where('Sign', undefined)).to.throw(InvalidArgument, 'value cannot be undefined');
    });

    it('reads two arguments of the static Model.where() as an equality', async () => {
      expect(compiled(WuItem.where('Sign', 'a'))).to.deep.eq(['SELECT * FROM `wu_item` WHERE `Sign` = ?', ['a']]);
      expect(compiled(WuItem.where('Sign', '<'))).to.deep.eq(['SELECT * FROM `wu_item` WHERE `Sign` = ?', ['<']]);
      expect((await WuItem.where('Sign', '<')).map((r) => r.Id)).to.deep.eq([1]);
    });

    it('reads two arguments of a relation column as an equality on its key', () => {
      expect(compiled(WuItem.where('Owner', 2))).to.deep.eq(['SELECT * FROM `wu_item` WHERE `owner_id` = ?', [2]]);
      expect(compiled(WuItem.where('Owner', '=', 2))).to.deep.eq(compiled(WuItem.where('Owner', 2)));
    });

    it('reads two arguments of a column of a relation as an equality', async () => {
      expect(compiled(WuItem.query().where('Owner.Sign', '<'))).to.deep.eq(compiled(WuItem.query().where('Owner.Sign', '=', '<')));
      expect((await WuItem.query().where('Owner.Sign', '<')).map((r) => r.Id)).to.deep.eq([1, 4]);
    });

    it('compiles a falsy value with an operator', async () => {
      expect(compiled(items().where('N', '=', 0))).to.deep.eq(['SELECT `Sign` FROM `wu_item` WHERE `N` = ? ORDER BY `Id` ASC', [0]]);
      expect(await signs(items().where('N', '=', 0))).to.deep.eq(['<']);
      expect(await signs(items().where('Sign', '=', ''))).to.deep.eq(['']);
      expect(await signs(items().where('N', '=', false))).to.deep.eq(['<']);
      expect(await signs(items().where('N', '<', 0))).to.deep.eq([]);
    });

    it('keeps whereNot() with a value', () => {
      expect(compiled(items().whereNot('Sign', 'a'))).to.deep.eq(['SELECT `Sign` FROM `wu_item` WHERE `Sign` != ? ORDER BY `Id` ASC', ['a']]);
    });

    it('keeps the null message and the IS NULL forms', () => {
      expect(() => items().where('Sign', '<', null)).to.throw(InvalidArgument, 'operator < cannot be used with null value');
      expect(compiled(items().where('Sign', '=', null))[0]).to.eq('SELECT `Sign` FROM `wu_item` WHERE `Sign` IS NULL ORDER BY `Id` ASC');
      expect(compiled(items().where('Sign', null))[0]).to.eq('SELECT `Sign` FROM `wu_item` WHERE `Sign` IS NULL ORDER BY `Id` ASC');
    });

    it('keeps the in operator routed to whereIn()', () => {
      expect(compiled(items().where('Id', 'in', [1, 2]))).to.deep.eq(compiled(items().whereIn('Id', [1, 2])));
    });
  });
});
