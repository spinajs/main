import 'mocha';
import { expect } from 'chai';
import { CacheService } from '@spinajs/cache';
import { Injectable } from '@spinajs/di';
import { Connection, Model, ModelBase, Primary, RawQuery, Uuid, ValueConverter, extractDecoratorPropertyDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, IValueConverterDescriptor } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Cacheable } from '../src/index.js';
import { bootCacheApp, mainDriver, statements } from './support/app.js';

const STATUSES = ['open', 'void'];
const BLIND = ['any:ticket', 'bulk:ticket'];

/** 1 and 2 in the database, 'open' and 'void' on the model. */
@Injectable()
class TicketStatusConverter extends ValueConverter {
  public toDB(value: unknown): unknown {
    return typeof value === 'string' ? STATUSES.indexOf(value) + 1 : value;
  }

  public fromDB(value: unknown): unknown {
    return STATUSES[Number(value) - 1] ?? null;
  }
}

function Converted(Class: IValueConverterDescriptor['Class']): PropertyDecorator {
  const decorator: PropertyDecorator = extractDecoratorPropertyDescriptor((model: IModelDescriptor, _target: unknown, column: string) => {
    model.Converters.set(column, { Class });
  });
  return decorator;
}

@Connection('main')
@Model('ticket')
@Cacheable({ partitionBy: ['Status'] })
class Ticket extends ModelBase<Ticket> {
  @Primary()
  public Id!: number;

  @Converted(TicketStatusConverter)
  public Status!: string;
}

@Connection('main')
@Model('booking')
@Cacheable({ partitionBy: ['CustomerId'] })
class Booking extends ModelBase<Booking> {
  @Primary()
  @Uuid()
  public Id!: string;

  @Uuid()
  public CustomerId!: string;
}

describe('tags of columns with a converter', function () {
  this.timeout(30_000);

  let app: TestApp;
  let seen: string[][];
  let stop: () => void;

  async function boot(orm: Record<string, unknown> = {}): Promise<void> {
    app = await bootCacheApp({ cache: { orm } });
    seen = [];
    stop = (await app.resolve(CacheService)).bus.subscribe((bumps) => seen.push(bumps.map((bump) => bump.tag)));
  }

  afterEach(async () => {
    stop();
    await app.dispose();
  });

  const withStatus = (status: string) => Ticket.where('Status', status).cache({ ttl: '1m' });

  it('shows an inserted row in the cached list of its partition', async () => {
    await boot();
    await withStatus('open');
    await Ticket.insert({ Status: 'open' });
    const open: Ticket[] = await withStatus('open');

    expect(open.map((ticket) => ticket.Id)).to.deep.eq([1]);
    expect(seen).to.deep.eq([['row:ticket:1', 'part:ticket:Status=open', 'any:ticket']]);
  });

  it('names the row and the partition of an insert by their uuids, and keeps the list of another partition', async () => {
    const [id, ann, bob] = ['0c5b1f0e-6a51-4c0e-9d57-3f0f3a9d2b11', '7a1d2c3b-1111-4222-8333-444455556666', '7a1d2c3b-9999-4222-8333-444455556666'];
    await boot();
    const byKey = () => Booking.where('Id', id).cache({ ttl: '1m' });
    const ofCustomer = (customer: string) => Booking.where('CustomerId', customer).cache({ ttl: '1m' });
    await byKey();
    await ofCustomer(ann);
    await ofCustomer(bob);
    await Booking.insert({ Id: id, CustomerId: ann });
    const sql = statements();
    const kept: Booking[] = await ofCustomer(bob);

    expect(sql.selects('booking')).to.have.length(0);
    sql.restore();
    const [found, booked]: Booking[][] = [await byKey(), await ofCustomer(ann)];
    expect([kept, found, booked].map((rows) => rows.map((row) => row.Id))).to.deep.eq([[], [id], [id]]);
    expect(seen).to.deep.eq([[`row:booking:${id}`, `part:booking:CustomerId=${ann}`, 'any:booking']]);
  });

  it('names the old and the new partition of the rows a captured bulk update changed', async () => {
    await boot({ bulkWrites: 'capture' });
    await Ticket.insert({ Status: 'open' });
    await withStatus('void');
    seen.length = 0;
    await Ticket.update({ Status: 'void' }).where('Status', 'open');
    const voided: Ticket[] = await withStatus('void');

    expect(voided.map((ticket) => ticket.Id)).to.deep.eq([1]);
    expect(seen).to.deep.eq([['row:ticket:1', 'part:ticket:Status=open', 'part:ticket:Status=void', 'any:ticket']]);
  });

  it('bumps the whole table for a value the converter cannot read and for an expression', async () => {
    await boot();
    await mainDriver().insert().into('ticket').values({ Id: 1, Status: 7 });
    await mainDriver().insert().into('ticket').values({ Id: 2, Status: RawQuery.create('1 + 1') });

    expect(seen).to.deep.eq([BLIND, BLIND]);
  });
});
