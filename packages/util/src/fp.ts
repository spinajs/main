export type Constructor<T> = new (...args: any[]) => T;

/**
 * Value that may be wrapped in a promise.
 */
export type MaybePromise<T> = T | Promise<T>;

/**
 * Maps every element of the input array with at most `concurrency` callbacks
 * running at the same time. Order of results is preserved regardless of
 * completion order.
 *
 * @example
 * ```ts
 * // at most 2 requests in flight at any moment
 * const res = await _concurrent(async (id: number) => fetchUser(id), 2)([1, 2, 3, 4, 5]);
 * ```
 */
export function _concurrent<T, R>(callback: (val: T) => MaybePromise<R>, concurrency: number) {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new Error(`_concurrent concurrency must be a positive integer, got ${concurrency}`);
  }

  return (val: T[]): Promise<R[]> => {
    if (!Array.isArray(val)) {
      throw new Error(`_concurrent expects an array, got ${typeof val}`);
    }

    const result: R[] = new Array<R>(val.length);
    let next = 0;

    const worker = async () => {
      while (next < val.length) {
        const i = next++;
        result[i] = await callback(val[i]);
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, val.length) }, () => worker());
    return Promise.all(workers).then(() => result);
  };
}
