import { InvalidArgument } from '@spinajs/exceptions';
import { TimeSpan, TimeSpanLike } from '../../timespan.js';
import { ResilienceContext, ResilienceStrategy, _linkSignal } from '../core.js';
import { TimeoutRejectedException } from '../exceptions.js';

export interface TimeoutStrategyOptions {
  /**
   * Time after which the operation is abandoned.
   */
  Timeout: TimeSpanLike;

  /**
   * Called when the timeout fires.
   */
  OnTimeout?: (args: { Timeout: TimeSpan; Context: ResilienceContext }) => void | Promise<void>;
}

/**
 * Aborts the operation when it does not complete within the configured timeout.
 *
 * Works both ways:
 *  - pessimistic: rejects the awaiter with {@link TimeoutRejectedException} when time elapses,
 *  - optimistic: aborts the {@link ResilienceContext.Signal} so cooperative callbacks can stop early.
 *
 * @throws InvalidArgument when `Timeout` is missing or empty
 */
export function timeoutStrategy<T>(options: TimeoutStrategyOptions | TimeSpanLike): ResilienceStrategy<T> {
  const opts: TimeoutStrategyOptions = isTimeoutOptions(options) ? options : { Timeout: options };
  const timeout = TimeSpan.parse(opts.Timeout);
  if (timeout === null) {
    throw new InvalidArgument('Timeout must be set to a time span', 'Timeout', 'EMPTY_VALUE');
  }

  return (next) => (ctx) => {
    const { controller, dispose } = _linkSignal(ctx.Signal);
    const childCtx: ResilienceContext = { ...ctx, Signal: controller.signal };

    let timer: ReturnType<typeof setTimeout>;

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new TimeoutRejectedException(`Operation timed out after ${timeout.toString()}`);
        controller.abort(error);

        const onTimeout = async () => opts.OnTimeout?.({ Timeout: timeout, Context: ctx });
        onTimeout().then(() => reject(error)).catch(reject);
      }, timeout.totalMilliseconds);
    });

    return Promise.race([next(childCtx), timeoutPromise]).finally(() => {
      clearTimeout(timer);
      dispose();
    });
  };
}

function isTimeoutOptions(value: TimeoutStrategyOptions | TimeSpanLike): value is TimeoutStrategyOptions {
  return typeof value === 'object' && value !== null && 'Timeout' in value;
}
