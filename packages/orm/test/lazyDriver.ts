import { NewInstance } from '@spinajs/di';
import type { Builder } from '../src/builders.js';
import type { OrmDriver } from '../src/driver.js';
import type { IDriverOptions } from '../src/interfaces.js';
import { FakeSqliteDriver } from './misc.js';

/**
 * A fake whose statements go through `withSessionSettings`, as every SQL driver's do, and which records its pool.
 * `@NewInstance()` as every real driver: one object per connection.
 */
@NewInstance()
export class LazyDriver extends FakeSqliteDriver {
  public events: string[] = [];

  public failConnect = false;

  public connectedWith: IDriverOptions | undefined;

  public connect(): Promise<OrmDriver> {
    this.events.push('connect');
    if (this.failConnect) return Promise.reject(new Error('down'));
    this.connectedWith = this.Options;
    return Promise.resolve(this);
  }

  public disconnect(): Promise<OrmDriver> {
    this.events.push('disconnect');
    return Promise.resolve(this);
  }

  public execute(builder: Builder<unknown>): Promise<unknown> {
    return this.Transactions.withSessionSettings(() => super.execute(builder));
  }

  public statement<R>(run: () => Promise<R>): Promise<R> {
    return this.Transactions.withSessionSettings(run);
  }

  public reconnecting<R>(run: () => Promise<R>): Promise<R> {
    return this.Lifecycle.withReconnect(run);
  }
}
