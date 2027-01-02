import { NewInstance } from '@spinajs/di';
import type { JobOptions } from './hooks.js';

export interface IEventOption {
  /**
   * Should event survive consumer restart ?
   */
  durable?: boolean;
}

/**
 *
 * Mark class as job
 *
 * @param opts - `runAs` selects whose authority the handler runs with; a `QueueMessageHook` interprets it
 */
export function Job(opts?: JobOptions) {
  if (opts?.access === 'none' && !opts.reason?.trim()) {
    throw new TypeError("@Job access 'none' needs a reason");
  }
  if (accessOf(opts?.access)?.length === 0) {
    throw new TypeError('@Job access needs a permission or a non-empty list of permissions');
  }

  return (target: any) => {
    // Own metadata only: a subclass must not inherit its parent's runAs.
    if (!Reflect.hasOwnMetadata('queue:options', target)) {
      Reflect.defineMetadata(
        'queue:options',
        {
          ...opts,
          type: 'job',
        },
        target,
      );
    }

    // consume() builds every delivery with DI.resolve(); a singleton would carry one message's fields into the next.
    NewInstance()(target);
  };
}

/**
 * The `@Job` options of a message's class. A `runAs` other than the two known values is dropped:
 * the job then runs with no authority; so is a `tenancy` other than the three known values.
 */
export function jobOptions(message: object): JobOptions {
  const options: { runAs?: unknown; access?: unknown; resource?: unknown; tenancy?: unknown } | undefined = Reflect.getOwnMetadata('queue:options', message.constructor);
  const access = accessOf(options?.access);
  return {
    ...(options?.runAs === 'initiator' || options?.runAs === 'system' ? { runAs: options.runAs } : {}),
    // a malformed list stays declared and empty, so the job is denied rather than left unchecked
    ...(access ? { access } : {}),
    ...(typeof options?.resource === 'function' ? { resource: options.resource as JobOptions['resource'] } : {}),
    ...(options?.tenancy === 'carry' || options?.tenancy === 'required' || options?.tenancy === 'none' ? { tenancy: options.tenancy } : {}),
  };
}

/** 'none' reads like no access at all, so a system job with it still needs its `@SystemTask(reason)`. */
function accessOf(access: unknown): string[] | undefined {
  if (access === undefined || access === 'none') return undefined;
  const list = typeof access === 'string' ? [access] : Array.isArray(access) ? access : [];
  return list.every((p) => typeof p === 'string' && p !== '') ? (list as string[]) : [];
}

/**
 * Mark class as event
 *
 * @param connection - event connection name for use, if not set default connection is used
 */
export function Event(options?: IEventOption) {
  return (target: any) => {
    if (!Reflect.hasOwnMetadata('queue:options', target)) {
      Reflect.defineMetadata(
        'queue:options',
        {
          ...options,
          type: 'event',
        },
        target,
      );
    }

    NewInstance()(target);
  };
}
