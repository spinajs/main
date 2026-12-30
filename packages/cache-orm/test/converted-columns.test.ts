import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CACHE_METRICS } from '@spinajs/cache';
import { Injectable } from '@spinajs/di';
import { Perf } from '@spinajs/log-common';
import { Connection, Model, ModelBase, Primary, RawQuery, ValueConverter, extractDecoratorPropertyDescriptor } from '@spinajs/orm';
import type { IModelDescriptor, IValueConverterDescriptor } from '@spinajs/orm';
import type { TestApp } from '@spinajs/testing';
import { Cacheable } from '../src/index.js';
import { bootCacheApp, heard, mainDriver } from './support/app.js';

const STATUSES = ['open', 'void'];
const BLIND = ['any:ticket', 'bulk:ticket'];

/** 1 and 2 in the database, 'open' and 'void' on the model; a status of 13 cannot be read at all. */
@Injectable()
class TicketStatusConverter extends ValueConverter {
  public toDB(value: unknown): unknown {
    return typeof value === 'string' ? STATUSES.indexOf(value) + 1 : value;
  }

  public fromDB(value: unknown): unknown {
    if (Number(value) === 13) throw new Error('unreadable status');
    return STATUSES[Number(value) - 1] ?? null;
  }
}

/** 1 in the database, 't-1' on the model. */
@Injectable()
class TicketNumberConverter extends ValueConverter {
  public toDB(value: unknown): unknown {
    return typeof value === 'string' ? Number(value.slice(2)) : value;
  }

  public fromDB(value: unknown): unknown {
    return `t-${String(value)}`;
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
  @Converted(TicketNumberConverter)
  public Id!: string;

  @Converted(TicketStatusConverter)
  public Status!: string;
}

/** The same table, with the status as it is stored. */
@Connection('main')
@Model('ticket')
class StoredTicket extends ModelBase<StoredTicket> {
  @Primary()
  @Converted(TicketNumberConverter)
  public Id!: string;

  public Status!: number;
}

@Connection('main')
@Model('ticket_note')
@Cacheable()
class TicketNote extends ModelBase<TicketNote> {
  @Primary()
  @Converted(TicketNumberConverter)
  public Id!: string;

  public Body!: string;
}

describe('tags of columns with a converter', function () {
  this.timeout(30_000);

  let app: TestApp;
  let seen: string[][];

  async function boot(orm: Record<string, unknown> = {}): Promise<void> {
    app = await bootCacheApp({ cache: { orm } });
    seen = await heard(app);
  }

  afterEach(async () => {
    sinon.restore();
    await app.dispose();
  });

  const withStatus = (status: string) => Ticket.where('Status', status).cache({ ttl: '1m' });

  it('shows an inserted row in the cached list of its partition', async () => {
    await boot();
    await withStatus('open');
    await Ticket.insert({ Status: 'open' });
    const open: Ticket[] = await withStatus('open');

    expect(open.map((ticket) => ticket.Id)).to.deep.eq(['t-1']);
    expect(seen).to.deep.eq([['row:ticket:t-1', 'part:ticket:Status=open', 'any:ticket']]);
  });

  it('shows an inserted row to a cached lookup that did not find its key', async () => {
    await boot();
    const byKey = () => Ticket.where('Id', 't-7').cache({ ttl: '1m' });
    await byKey();
    await Ticket.insert({ Id: 't-7', Status: 'open' });
    const found: Ticket[] = await byKey();

    expect(found.map((ticket) => ticket.Status)).to.deep.eq(['open']);
  });

  it('names the old and the new partition of the rows a captured bulk update changed', async () => {
    await boot({ bulkWrites: 'capture' });
    await Ticket.insert({ Status: 'open' });
    await withStatus('void');
    seen.length = 0;
    await Ticket.update({ Status: 'void' }).where('Status', 'open');
    const voided: Ticket[] = await withStatus('void');

    expect(voided.map((ticket) => ticket.Id)).to.deep.eq(['t-1']);
    expect(seen).to.deep.eq([['row:ticket:t-1', 'part:ticket:Status=open', 'part:ticket:Status=void', 'any:ticket']]);
  });

  it('bumps the whole table for a value the converter cannot read and for an expression', async () => {
    await boot();
    await mainDriver().insert().into('ticket').values({ Id: 1, Status: 7 });
    await mainDriver().insert().into('ticket').values({ Id: 2, Status: RawQuery.create('1 + 1') });

    expect(seen).to.deep.eq([BLIND, BLIND]);
  });

  it('bumps the whole table and counts it when the tags of a write cannot be worked out, and the write stands', async () => {
    await boot({ bulkWrites: 'capture' });
    const count = sinon.spy(Perf, 'count');
    const failures = (): number => count.getCalls().filter((call) => call.calledWith(CACHE_METRICS.error, 1, { layer: 'orm', op: 'publish' })).length;
    await mainDriver().insert().into('ticket').values({ Id: 1, Status: 13 });
    expect(failures()).to.eq(1);
    await Ticket.update({ Status: 'void' }).where('Id', 't-1');
    const tickets: Ticket[] = await Ticket.where('Id', 't-1');

    expect(failures()).to.eq(2);
    expect(seen).to.deep.eq([BLIND, BLIND]);
    expect(tickets.map((ticket) => ticket.Status)).to.deep.eq(['void']);
  });

  it('drops a cached list that a select without a model read by the stored value', async () => {
    await boot();
    const list = () => mainDriver().select<unknown[]>().from('ticket').where('Status', 1).cache({ ttl: '1m' });
    await list();
    await Ticket.insert({ Status: 'open' });
    const found: unknown[] = await list();

    expect(found).to.have.length(1);
  });

  it('drops a cached list read through another model of the table that has no converter', async () => {
    await boot();
    const list = () => StoredTicket.where('Status', 1).cache({ ttl: '1m' });
    await list();
    await Ticket.insert({ Status: 'open' });
    const found: StoredTicket[] = await list();

    expect(found.map((ticket) => ticket.Status)).to.deep.eq([1]);
  });

  it('drops a cached row that a write without a model names by the stored key', async () => {
    await boot();
    await TicketNote.insert({ Id: 't-7', Body: 'x' });
    const byKey = () => TicketNote.where('Id', 't-7').cache({ ttl: '1m' });
    await byKey();
    await mainDriver().del().from('ticket_note').where('Id', 7);
    const found: TicketNote[] = await byKey();

    expect(found).to.have.length(0);
  });
});
