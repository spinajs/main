import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { extractModelDescriptor } from '@spinajs/orm';
import type { ICompilerOutput, IWhereBuilder } from '@spinajs/orm';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowOrder } from './uowFixture.js';

function sql(query: { toDB(): ICompilerOutput | ICompilerOutput[] }): string {
  const out = query.toDB();
  return String((Array.isArray(out) ? out[0] : out).expression);
}

/** `Total` compiles as an aggregate (HAVING) column while `test` runs. */
function withAggregateTotal(test: () => void): void {
  const column = extractModelDescriptor(UowOrder)!.Columns.find((c) => c.Name === 'Total')!;
  column.Aggregate = true;
  try {
    test();
  } finally {
    column.Aggregate = false;
  }
}

describe('WHERE and HAVING conditions', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => DI.clearCache());

  it('an aggregate condition inside a group throws instead of being dropped', () => {
    withAggregateTotal(() => {
      const query = UowOrder.where(function () {
        this.where('Total', '>', 10);
      });

      expect(() => query.toDB()).to.throw(InvalidArgument, 'a where group cannot hold an aggregate column condition');
    });
  });

  it('an OR written between a WHERE and a HAVING neighbour throws at the call', () => {
    withAggregateTotal(() => {
      expect(() => UowOrder.where('Id', 1).orWhere('Total', 10)).to.throw(InvalidArgument, 'an OR between a WHERE condition and an aggregate (HAVING) condition');
      expect(() => UowOrder.where('Total', 10).orWhere('Id', 1)).to.throw(InvalidArgument, 'an OR between a WHERE condition and an aggregate (HAVING) condition');
    });
  });

  it('the refused call adds nothing, so the builder can still be used', () => {
    withAggregateTotal(() => {
      const query = UowOrder.where('Id', 1);
      expect(() => query.orWhere('Total', 10)).to.throw(InvalidArgument);

      expect(sql(query)).to.match(/ WHERE `Id` = \?$/);
    });
  });

  it('an aggregate condition next to plain ones in a group throws', () => {
    withAggregateTotal(() => {
      const query = UowOrder.where('Id', 1).orWhere({ client_id: 1, Total: 10 });

      expect(() => query.toDB()).to.throw(InvalidArgument, 'a where group cannot hold an aggregate column condition');
    });
  });

  it('an OR between a whereExist() and an aggregate condition throws at the call', () => {
    withAggregateTotal(() => {
      const query = UowOrder.query().whereExist('Items', function () {
        this.where('Qty', 1);
      });

      expect(() => query.orWhere('Total', 10)).to.throw(InvalidArgument, 'an OR between a WHERE condition and an aggregate (HAVING) condition');
    });
  });

  it('whereIn() on an aggregate column compiles into HAVING', () => {
    withAggregateTotal(() => {
      expect(sql(UowOrder.query().whereIn('Total', [10]))).to.match(/ HAVING `Total` IN \(\?\)$/).and.not.match(/ WHERE /);
      expect(sql(UowOrder.where('Id', 1).whereNotIn('Total', [10]))).to.match(/ WHERE `Id` = \? HAVING `Total` NOT IN \(\?\)$/);
      // an aggregate is a select alias, never a column of the aliased table
      expect(sql(UowOrder.query().setAlias('o').whereIn('Total', [10]))).to.match(/ HAVING `Total` IN \(\?\)$/);
    });
  });

  it('whereIn() of a sub-select on an aggregate column compiles into HAVING', () => {
    withAggregateTotal(() => {
      expect(sql(UowOrder.query().whereIn('Total', UowClient.query().select('Id')))).to.match(/ HAVING `Total` IN \( SELECT /).and.not.match(/ WHERE /);
      expect(sql(UowOrder.query().setAlias('o').whereIn('Total', UowClient.query().select('Id')))).to.match(/ HAVING `Total` IN \( SELECT /);
    });
  });

  it('an OR between a WHERE condition and an aggregate in condition throws at the call', () => {
    withAggregateTotal(() => {
      expect(() => UowOrder.where('Id', 1).orWhere('Total', 'in', [10])).to.throw(InvalidArgument, 'an OR between a WHERE condition and an aggregate (HAVING) condition');
    });
  });

  it('an aggregate in condition inside a group throws instead of being dropped', () => {
    withAggregateTotal(() => {
      const query = UowOrder.where(function () {
        this.whereIn('Total', [10]);
      });

      expect(() => query.toDB()).to.throw(InvalidArgument, 'a where group cannot hold an aggregate column condition');
    });
  });

  it('an update or a delete refuses an aggregate condition instead of dropping it', () => {
    withAggregateTotal(() => {
      expect(() => UowOrder.destroy().whereIn('Total', [10]).toDB()).to.throw(InvalidArgument, 'cannot take an aggregate column condition');
      expect(() => UowOrder.destroy().where('Total', 10).toDB()).to.throw(InvalidArgument, 'cannot take an aggregate column condition');
      expect(() => UowOrder.update({ Total: 1 }).where('Id', 1).whereIn('Total', [10]).toDB()).to.throw(InvalidArgument, 'cannot take an aggregate column condition');
    });
  });

  it('an empty whereIn() on an aggregate column compiles into HAVING', () => {
    withAggregateTotal(() => {
      expect(sql(UowOrder.where('Total', 10).orWhere('Total', 'in', []))).to.match(/ HAVING `Total` = \? OR 1 = 0$/);
    });
  });

  it('whereIn() on a plain column stays in WHERE', () => {
    withAggregateTotal(() => {
      expect(sql(UowOrder.query().whereIn('Id', [1]))).to.match(/ WHERE `Id` IN \(\?\)$/);
    });
  });

  it('whereBetween(), whereInSet(), whereStartsWith() and whereExactly() on an aggregate column compile into HAVING', () => {
    withAggregateTotal(() => {
      const aliased = () => UowOrder.query().setAlias('o');
      for (const query of [
        aliased().whereBetween('Total', [1, 5]),
        aliased().whereNotBetween('Total', [1, 5]),
        aliased().whereInSet('Total', ['a']),
        aliased().whereStartsWith('Total', '1'),
        aliased().whereExactly('Total', '1'),
      ]) {
        const compiled = sql(query);
        expect(compiled).to.match(/ HAVING .*`Total`/).and.not.match(/ WHERE /);
        expect(compiled).to.not.contain('`o`.`Total`');
      }
    });
  });

  it('a cloned query keeps between, in-set, starts-with and exactly on an aggregate column in HAVING', () => {
    withAggregateTotal(() => {
      const aliased = () => UowOrder.query().setAlias('o');
      for (const query of [aliased().whereBetween('Total', [1, 5]), aliased().whereInSet('Total', ['a']), aliased().whereStartsWith('Total', '1'), aliased().whereExactly('Total', '1')]) {
        const compiled = sql(query.clone());
        expect(compiled).to.match(/ HAVING .*`Total`/).and.not.match(/ WHERE /);
        expect(compiled).to.not.contain('`o`.`Total`');
      }
    });
  });

  it('whereBetween(), whereInSet(), whereStartsWith() and whereExactly() on an aggregate column inside a group throw', () => {
    withAggregateTotal(() => {
      for (const add of [
        (b: IWhereBuilder<unknown>) => b.whereBetween('Total', [1, 5]),
        (b: IWhereBuilder<unknown>) => b.whereInSet('Total', ['a']),
        (b: IWhereBuilder<unknown>) => b.whereStartsWith('Total', '1'),
        (b: IWhereBuilder<unknown>) => b.whereExactly('Total', '1'),
      ]) {
        const query = UowOrder.where(function () {
          add(this);
        });
        expect(() => query.toDB()).to.throw(InvalidArgument, 'a where group cannot hold an aggregate column condition');
      }
    });
  });

  it('a delete refuses a between condition on an aggregate column', () => {
    withAggregateTotal(() => {
      expect(() => UowOrder.destroy().whereBetween('Total', [1, 5]).toDB()).to.throw(InvalidArgument, 'cannot take an aggregate column condition');
    });
  });

  it('whereBetween(), whereInSet(), whereStartsWith() and whereExactly() on a plain column stay in WHERE', () => {
    withAggregateTotal(() => {
      for (const query of [UowOrder.query().whereBetween('Id', [1, 5]), UowOrder.query().whereInSet('Id', ['1']), UowOrder.query().whereStartsWith('Id', '1'), UowOrder.query().whereExactly('Id', '1')]) {
        expect(sql(query)).to.match(/ WHERE .*`Id`/).and.not.match(/ HAVING /);
      }
    });
  });

  it('ORs inside one clause and AND across the clauses still compile', () => {
    withAggregateTotal(() => {
      expect(sql(UowOrder.where('Id', 1).where('Total', 10).orWhere('Total', 20))).to.match(/ WHERE `Id` = \? HAVING `Total` = \? OR `Total` = \?$/);
    });
  });
});
