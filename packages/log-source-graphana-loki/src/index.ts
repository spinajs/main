/* eslint-disable promise/always-return */
/* eslint-disable security/detect-object-injection */
import { format } from "@spinajs/configuration-common";
import { IInstanceCheck, Injectable, PerInstanceCheck } from "@spinajs/di";
import { Log, ILogEntry, LogTarget, ICommonTargetOptions, Logger, BatchQueue } from "@spinajs/log";


import axios, { AxiosInstance } from "axios";
import _ from "lodash";
import { ResiliencePipeline, httpPushRetry, isRetryableHttpStatus, loggableEndpoint, loggableHttpError } from "@spinajs/util";

export * from "./schemas/log-source-graphana-loki.configuration.js";

export interface IGraphanaOptions extends ICommonTargetOptions {

  interval: number;
  bufferSize: number;
  /**
   * Hard cap on the number of entries retained for retry. When a flush fails and the
   * retained + newly buffered entries exceed this, the oldest are dropped.
   */
  maxBufferSize: number;
  timeout: number;
  host: string;
  auth: {
    username: string;
    password: string;
  };
  labels?: {
    app: string;
  };
}

interface Stream {
  stream: {
    app?: string;
    level: string;
    logger: string;
  };
  values: unknown[];
}

const LOKI_TARGET_LOGGER = "LogLokiTarget";

// we mark per instance check becouse we can have multiple file targes
// for different files/paths/logs but we dont want to create every time writer for same.
@PerInstanceCheck()
@Injectable("GraphanaLogTarget")
export class GraphanaLokiLogTarget extends LogTarget<IGraphanaOptions> implements IInstanceCheck {
  @Logger(LOKI_TARGET_LOGGER)
  protected Log: Log;

  /**
   * The single buffered-batch queue that owns accumulation, the flush timer and
   * the maxQueue cap. The actual Loki push happens in `send`, wired as its
   * `onFlush`.
   */
  protected Queue: BatchQueue<ILogEntry>;

  /**
   * Set true when the queue overflows maxBufferSize, so the drop warning is
   * emitted ONCE per overflow episode and reset when a flush succeeds.
   */
  protected Overflowed = false;

  /**
   * Set by dispose(): the queue is stopped, so a failed final push must go to
   * OnDropped instead of being requeued.
   */
  protected Disposed = false;

  protected AxiosInstance: AxiosInstance;

  /**
   * Reusable resilience pipeline guarding the Loki push with exponential
   * backoff + jitter, honoring `Retry-After` and only retrying transient errors.
   */
  protected RetryPipeline: ResiliencePipeline<void>;

  constructor(options: IGraphanaOptions) {
    super(options);

    // Config-driven targets ( resolved through the logger config ) nest their
    // settings under an `options` sub-object ( like FileTarget ), while direct
    // construction passes them flat. Hoist any nested options onto this.Options
    // at highest precedence so both forms resolve the same flat reads below.
    const nested = ((options as any)?.options ?? {}) as Partial<IGraphanaOptions>;
    this.Options = Object.assign(
      {
        interval: 3000,
        bufferSize: 10,
        maxBufferSize: 1000,
        timeout: 1000,
      },
      this.Options,
      nested
    );
  }

  __checkInstance__(creationOptions: IGraphanaOptions[]): boolean {
    return this.Options.name === creationOptions[0].name;
  }

  public resolve(): void {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    // A Loki endpoint may be unauthenticated: only attach the Basic auth header
    // when credentials are actually configured, so a config without `auth`
    // doesn't throw on `auth.username`.
    if (this.Options.auth?.username) {
      headers.Authorization = `Basic ${Buffer.from(`${this.Options.auth.username}:${this.Options.auth.password}`).toString("base64")}`;
    }

    this.AxiosInstance = axios.create({
      baseURL: this.Options.host,
      headers,
      timeout: this.Options.timeout,
    });

    this.RetryPipeline = httpPushRetry();

    // one BatchQueue owns accumulation, the periodic flush timer and the
    // maxQueue cap ( dropping the oldest ). The actual push happens in send().
    this.Queue = new BatchQueue<ILogEntry>({
      maxBatch: this.Options.bufferSize,
      maxQueue: this.Options.maxBufferSize,
      flushIntervalMs: this.Options.interval,
      onFlush: (batch) => this.send(batch),
      onOverflow: (droppedItems) => {
        // emit the drop warning ONCE per overflow episode; reset on the next
        // successful send() so a later episode warns again.
        if (!this.Overflowed) {
          this.Overflowed = true;
          this.Log.warn({ maxBufferSize: this.Options.maxBufferSize, dropped: droppedItems.length }, "Graphana loki buffer exceeded ${maxBufferSize} entries, dropped ${dropped} oldest entries.");
        }

        // spill each dropped entry to the fallback ( if a wrapper wired one ) so
        // a durable target catches exactly what overflow discarded.
        for (const entry of droppedItems) {
          this.OnDropped?.(entry);
        }
      },
    });

    super.resolve();
  }

  public write(data: ILogEntry): void {
    if (!this.Options.enabled) {
      return;
    }

    // the target's own diagnostics would feed back into it: every push logs a
    // trace line, which is pushed on the next tick, forever
    if (data.Variables?.logger === LOKI_TARGET_LOGGER) {
      return;
    }

    // the entry object is shared with other targets, so stamp a copy
    const entry: ILogEntry = { ...data, Variables: { ...data.Variables, n_timestamp: new Date().getTime() * 1000000 } };

    // fire-and-forget: Loki did not await the buffer write before either. A
    // size-triggered flush ( when the batch fills ) runs in the background.
    void this.Queue.enqueue(entry);
  }

  public forceFlush(): Promise<void> {
    return this.Queue ? this.Queue.forceFlush() : Promise.resolve();
  }

  public async dispose() {
    this.Disposed = true;
    // stop the flush timer and perform a final best-effort flush.
    await this.Queue?.shutdown();
  }

  /**
   * Push a single batch to Loki. Wired as the queue's `onFlush`.
   *
   * MUST resolve ( never reject ) so shutdown()/forceFlush() cannot reject: on a
   * retryable-exhausted failure the batch is requeued at the front ( or, after
   * dispose(), dropped ), on a non-retryable error it is dropped and surfaced
   * via HasError/Error.
   */
  protected async send(batch: ILogEntry[]): Promise<void> {
    const streams: Map<string, Stream> = new Map<string, Stream>();
    const keyFor = (x: ILogEntry) => {
      return [this.Options.labels?.app, x.Variables.logger, x.Variables.level, ...Object.values(this.Options.labels ?? {})].join("-");
    };
    const valFor = (x: ILogEntry) => [(x.Variables["n_timestamp"] as any).toString(), format(x.Variables, this.Options.layout)];

    batch.forEach((x) => {
      const key = keyFor(x);
      const stream = streams.get(key);

      if (!stream) {
        streams.set(key, {
          stream: {
            ...this.Options.labels,
            logger: x.Variables.logger,
            level: x.Variables.level,
          },
          values: [valFor(x)],
        });

        return;
      }

      stream.values.push(valFor(x));
    });

    // wrap ONLY the push in the resilience pipeline: transient failures are
    // retried inline with backoff; we reach the catch only after retries are
    // exhausted or immediately on a non-retryable error.
    try {
      await this.RetryPipeline.execute(() => this.AxiosInstance.post("/loki/api/v1/push", { streams: [...streams.values()] }).then(() => undefined));

      // successful write -> clear any previous error state
      this.HasError = false;
      this.Error = null;
      // drained successfully - allow the next overflow episode to warn again
      this.Overflowed = false;

      this.Log.trace({ host: loggableEndpoint(this.Options.host), messages: batch.length }, "Wrote buffered messages to graphana target at url ${host}, ${messages} messages.");
    } catch (err) {
      // reached only after retries are exhausted ( transient ) or immediately
      // for a non-retryable error.
      const error = loggableHttpError(err, this.Options.host ?? "");
      this.HasError = true;
      this.Error = Object.assign(new Error(error.message), error);

      if (isRetryableHttpStatus(error.status) && !this.Disposed) {
        // retryable but exhausted: put the batch back at the front so the next
        // flush retries it. The queue enforces the maxQueue cap ( dropping the
        // oldest + onOverflow ) so the retry buffer never grows without bound.
        this.Log.error({ error }, `Cannot write log messages to graphana target - retries exhausted, retaining entries for next flush.`);
        this.Queue.requeueFront(batch);
        return;
      }

      // permanent error ( eg. 400 malformed, 401 bad auth ) or a failed final
      // flush during dispose(): requeueing would only hide a config problem or
      // lose the entries. Drop the batch and surface it, but first spill each
      // undelivered entry to the fallback ( if a wrapper wired one ) so a
      // durable target catches exactly what was not delivered.
      for (const entry of batch) {
        this.OnDropped?.(entry);
      }

      this.Log.error({ error, entries: batch.length }, "Cannot write log messages to graphana target - dropping ${entries} entries because the error is non-retryable or the target is disposed.");
    }
  }
}
