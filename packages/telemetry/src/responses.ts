import * as express from 'express';
import { Response } from '@spinajs/http';

import { Metrics } from './metrics.js';

/**
 * Writes prometheus exposition text with the registry's own content type.
 * Bypasses the json/pug response pipeline entirely — a scrape endpoint has
 * exactly one representation.
 */
export class PrometheusResponse extends Response {
  constructor(protected metrics: Metrics) {
    super(null);
  }

  public async execute(_req: express.Request, res: express.Response) {
    const result = await this.metrics.render();

    res.contentType(this.metrics.contentType());
    res.end(result);
  }
}
