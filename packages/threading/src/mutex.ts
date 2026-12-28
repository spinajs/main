import { DI } from '@spinajs/di';
import { DateTime } from 'luxon';

/**
 * Mutex data
 */
export interface MutexLock {
  /**
   * Name of mutex
   */
  Name: string;

  /**
   * Who is currently locked
   */
  Holder: string;

  /**
   * Mutex state
   */
  Locked: boolean;

  /**
   * Epoch ms after which another holder may take the lock. null or missing = never expires.
   */
  LockedUntil?: number | null;

  /**
   * Creation time
   */
  Created_at: DateTime;

  /**
   * Update time ( lock changed)
   */
  Updated_at: DateTime;
}

export interface MutexLockOptions {
  /**
   * Mutex name
   */
  Name: string;

  /**
   * Lock holder. Defaults to config `threading.mutex.holder`, or to the identity of the
   * current process (see `processIdentity()`) when that is empty.
   */
  Holder?: string;

  /**
   * Lock lifetime in ms, counted from acquire or the last renew. 0 = never expires.
   * Defaults to config `threading.mutex.ttl`.
   */
  ttl?: number;
}

/**
 * Mutext lock result
 */
export interface LockResult {
  /**
   * True if lock is granted
   * False otherwise
   */
  Locked: boolean;

  /**
   * Mutext data
   */
  Mutex: MutexLock;
}

export abstract class Mutex {
  /**
   * Acquire mutex. If not exists, creates it
   * @param options
   */
  public abstract acquire(options: MutexLockOptions): Promise<LockResult>;

  /**
   * Extends a lock held by `options.Holder` to now + ttl. Never takes a lock.
   * @returns false when the lock is not held by this holder any more
   */
  public abstract renew(options: MutexLockOptions): Promise<boolean>;

  /**
   *
   * Release mutex lock
   *
   * @param name
   * @param deleteOnClose
   */
  public abstract release(options: MutexLockOptions, deleteOnClose?: boolean): Promise<boolean>;

  /**
   * Create mutex. It will not lock it
   * @param options
   */
  public abstract create(options: MutexLockOptions): Promise<MutexLock>;

  /**
   * Deletes mutex if its not locked
   * @param name
   * @returns true if deleted
   */
  public abstract delete(options: MutexLockOptions): Promise<boolean>;

  /**
   * Retrieve mutex information if exists
   * @param name
   */
  public abstract get(name: string): Promise<MutexLock | null>;

  /**
   *
   * Waits for mutex until released. I timeout is provided returns false after timeout
   * By default  waits until is released
   *
   * @param name
   * @param timeout in ms, if set to 0 will wait forever
   */
  public abstract wait(name: string, timeout?: number): Promise<boolean>;
}

// `has` also covers an object bound with `asValue('Mutex')`, which `resolve(Mutex, true)` refuses.
const backend = () => DI.resolve(Mutex, !DI.has(Mutex));

/**
 * Create mutex. It will not lock it
 * @param options
 */
export function mutex_create(options: MutexLockOptions): Promise<MutexLock> {
  return backend().create(options);
}

/**
 * Retrieve mutex information if exists
 * @param name
 */
export function mutex_get(name: string): Promise<MutexLock | null> {
  return backend().get(name);
}

/**
 *
 * Waits for mutex until released. I timeout is provided returns false after timeout
 * By default  waits until is released
 *
 * @param name
 * @param timeout in ms, if set to 0 will wait forever
 */
export function mutex_wait(name: string, timeout?: number): Promise<boolean> {
  return backend().wait(name, timeout);
}

/**
 * Deletes mutex if its not locked
 * @param name
 * @returns true if deleted
 */
export function mutex_delete(options: MutexLockOptions): Promise<boolean> {
  return backend().delete(options);
}

/**
 * Acquire mutex. If not exists, creates it
 * @param options
 */
export function mutex_acquire(options: MutexLockOptions): Promise<LockResult> {
  return backend().acquire(options);
}

/**
 *
 * Release mutex lock
 *
 * @param name
 * @param deleteOnClose
 */
export function mutex_release(options : MutexLockOptions, deleteOnClose?: boolean): Promise<boolean> {
  return backend().release(options, deleteOnClose);
}

/**
 * Extends a held lock. See {@link Mutex.renew}
 */
export function mutex_renew(options: MutexLockOptions): Promise<boolean> {
  return backend().renew(options);
}
