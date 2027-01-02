import type { IQueueMessage, QueueMessageType } from './interfaces.js';

/** What the `when` of a `QueueMessageHook` registration is asked about: `@Injectable(QueueMessageHook, { when: (t: IQueueMessageTarget) => ... })`. */
export interface IQueueMessageTarget {
  /** The message class name, as `message.Name`. */
  readonly name: string;
  readonly type: QueueMessageType;
  /** `emit`: the hooks run `beforeEmit`; `handle`: they run `aroundHandle`; `relay`: the outbox relay asks `beforeRelay`. */
  readonly phase: 'emit' | 'handle' | 'relay';
}

/** Runs on every emit and around every handler of the messages its registration's `when` accepts (all when unset, see `IQueueMessageTarget`). */
export abstract class QueueMessageHook {
  /**
   * Place in the chain: a lower order is further out in `aroundHandle` and runs later in `beforeEmit`, so the outermost hook
   * writes last. Among hooks of one order, the first registered is further out.
   */
  public readonly order: number = 0;

  abstract beforeEmit(message: IQueueMessage): void | Promise<void>; // in QueueService.emit
  abstract aroundHandle<T>(message: IQueueMessage, next: () => Promise<T>): Promise<T>; // in the consumer, around ev.execute

  /**
   * In the outbox relay, before a stored message is published: false drops its row instead. A rejection counts as a
   * failed publish, retried after the backoff.
   */
  public beforeRelay(_message: IQueueMessage): Promise<boolean> {
    return Promise.resolve(true);
  }
}

// @Job(opts?)
export interface JobOptions {
  runAs?: 'initiator' | 'system';
  /**
   * Permissions the principal the job runs as must hold, any one of them, before `execute`; a `QueueMessageHook` ( authz-queue ) checks them.
   * 'none': nothing is checked before the job, and `reason` says why that is safe.
   */
  access?: string | readonly string[];
  /** Why the job needs no permission; required with `access: 'none'`. */
  reason?: string;
  /** The resource `access` is checked on; default: the type-level resource of each permission ( `invoice:send` checks `{ type: 'invoice' }` ). */
  resource?: (message: any) => { type: string; id?: string };
  /**
   * The tenant scope the handler runs in; a `QueueMessageHook` ( `@spinajs/tenancy/queue` ) applies it. 'carry' ( default ): the scope the
   * emitter had, if any. 'required': a message that names no single tenant is not handled ( dead-lettered, reason 'tenant_required' ).
   * 'none': the handler always runs with no scope.
   */
  tenancy?: 'carry' | 'required' | 'none';
}

// Symbol.for: transports may load another copy of @spinajs/queue, whose class `instanceof` would not match.
const PERMANENT = Symbol.for('spinajs:queue:permanent-failure');

/**
 * A failure a retry cannot fix, such as a denied `@Job({ access })`: the consumer marks the job dead on its first failure
 * and a transport dead-letters it without a retry. `reason` leads the error message and so the dead letter's reason.
 */
export class PermanentJobFailure extends Error {
  constructor(
    public readonly reason: string,
    message: string,
  ) {
    super(`${reason}: ${message}`);
    this.name = new.target.name;
    Object.defineProperty(this, PERMANENT, { value: true });
  }
}

export const isPermanentJobFailure = (err: unknown): err is PermanentJobFailure => typeof err === 'object' && err !== null && (err as Record<symbol, unknown>)[PERMANENT] === true;
