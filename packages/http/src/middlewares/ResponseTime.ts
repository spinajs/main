import { Injectable } from '@spinajs/di';

import { ServerMiddleware } from '../interfaces.js';
import type { IReplyContext } from '../interfaces.js';

/**
 * `x-response-time`: the milliseconds from `req.storage.responseStart` until the reply is ready to be sent (onAfter).
 * Also writes `req.storage.responseEnd` and `responseTime`. Static files and replies an action writes to `res` itself
 * get no header: onAfter does not run for them.
 */
@Injectable(ServerMiddleware)
export class ResponseTime extends ServerMiddleware {
  constructor() {
    super();
    this.Order = 2;
  }

  public onAfter({ res, storage }: IReplyContext): void {
    const end = new Date();
    storage.responseEnd = end;
    storage.responseTime = end.getTime() - storage.responseStart.getTime();
    res.setHeader('x-response-time', String(storage.responseTime));
  }
}
