import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { Logger, Log } from '@spinajs/log';

import { ServerMiddleware } from '../interfaces.js';
import type { IFinishContext } from '../interfaces.js';
import { loggableUrl } from '../reply-pipeline.js';

/**
 * Logs a warning when a request exceeds a configurable duration threshold, once the response finished. A request
 * the client went away from is not judged.
 *
 * Config:
 *   http.slowRequest.enabled      (default true)
 *   http.slowRequest.thresholdMs  (default 1000); `@SlowThreshold(ms)` replaces it on a route
 */
@Injectable(ServerMiddleware)
export class SlowRequestWarning extends ServerMiddleware {
  @Config('http.slowRequest.enabled')
  protected Enabled!: boolean;

  @Config('http.slowRequest.thresholdMs')
  protected ThresholdMs!: number;

  @Logger('http')
  protected Log!: Log;

  constructor() {
    super();
    this.Order = 2;
  }

  public isEnabled(): boolean {
    return this.Enabled;
  }

  public onFinish({ req, res, storage, path, aborted }: IFinishContext): void {
    if (aborted) {
      return;
    }

    const ms = Date.now() - storage.responseStart.getTime();
    const threshold = storage.slowThresholdMs ?? this.ThresholdMs;
    if (ms < threshold) {
      return;
    }

    this.Log.warn(
      {
        method: req.method,
        path: loggableUrl(req),
        route: path,
        ms,
        threshold,
        status: res.statusCode,
        requestId: storage.requestId,
      },
      'Slow request: ${method} ${path} took ${ms}ms (threshold ${threshold}ms)',
    );
  }
}
