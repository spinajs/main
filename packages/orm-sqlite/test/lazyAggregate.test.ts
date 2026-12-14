import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { extractModelDescriptor } from '@spinajs/orm';
import type { IWhereBuilder } from '@spinajs/orm';
import { Lazy } from '@spinajs/util';
import { expect } from 'chai';
import 'mocha';
import { bootUow, registerUowConnection, UowOrder } from './uowFixture.js';

describe('a Lazy where callback and aggregate columns', function () {
  this.timeout(30000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => DI.clearCache());

  it('a Lazy callback that adds an aggregate condition throws', () => {
    const column = extractModelDescriptor(UowOrder)!.Columns.find((c) => c.Name === 'Total')!;
    column.Aggregate = true;
    try {
      const query = UowOrder.query().where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.where('Total', 10);
        }),
      );

      expect(() => query.toDB()).to.throw(InvalidArgument, 'a Lazy where callback cannot add an aggregate column condition');

      const second = UowOrder.query().where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.where('Id', 1).where('Total', 10);
        }),
      );
      expect(() => second.toDB()).to.throw(InvalidArgument, 'a Lazy where callback cannot add an aggregate column condition');
    } finally {
      column.Aggregate = false;
    }
  });

  it('a Lazy callback that adds an aggregate in condition throws, on a select and on a delete', () => {
    const column = extractModelDescriptor(UowOrder)!.Columns.find((c) => c.Name === 'Total')!;
    column.Aggregate = true;
    try {
      const select = UowOrder.query().where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.whereIn('Total', [10]);
        }),
      );
      expect(() => select.toDB()).to.throw(InvalidArgument, 'a Lazy where callback cannot add an aggregate column condition');

      const del = UowOrder.destroy().where(
        new Lazy(function (this: IWhereBuilder<unknown>) {
          this.where('Id', 1).whereIn('Total', [10]);
        }),
      );
      expect(() => del.toDB()).to.throw(InvalidArgument, 'a Lazy where callback of an update or a delete cannot add an aggregate column condition');
    } finally {
      column.Aggregate = false;
    }
  });
});
