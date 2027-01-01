import type * as express from 'express';
import { Config } from '@spinajs/configuration';
import { Autoinject, Injectable } from '@spinajs/di';
import { TabularRenderer } from '@spinajs/templates';
import { Parameter, Route } from '../decorators.js';
import type { HttpAcceptHeaders, IRouteCall, IRouteParameter } from '../interfaces.js';
import { offeredReplyTypes } from '../offered-reply-types.js';
import { RouteArgs } from './RouteArgs.js';

export interface IExportRequestOptions {
  /** Media types the route exports; default every registered `TabularRenderer`. */
  types?: string[];
  /** Overrides `http.export.maxRows` for this route. */
  maxRows?: number;
}

/** The export the request negotiated: the handler sends every matching row, and refuses more than `maxRows`. */
export interface IExportRequest {
  renderer: TabularRenderer;
  maxRows: number;
}

/** Route arg of `@ExportRequest()`. */
@Injectable()
export class ExportRequestArg extends RouteArgs {
  @Config('http.export.maxRows')
  protected MaxRows!: number;

  @Config('http.AcceptHeaders')
  protected AcceptHeaders!: HttpAcceptHeaders;

  @Autoinject(TabularRenderer, { mapFunc: (r: TabularRenderer) => r.MediaType })
  protected Renderers!: Map<string, TabularRenderer>;

  public async extract(callData: IRouteCall, _args: unknown[], param: IRouteParameter, req: express.Request, res: express.Response) {
    const { types, maxRows = this.MaxRows } = (param.Options ?? {}) as IExportRequestOptions;
    const exported = [...this.Renderers.keys()].filter((type) => types?.includes(type) ?? true);

    // here, not only on the list reply: a cache must not hand any other reply of the route to a client that asked for a file
    res.vary('Accept');

    // The types httpResponse answers come first, so a wildcard or absent Accept never exports.
    const best = req.accepts([...offeredReplyTypes(this.AcceptHeaders), 'text/plain', ...exported]);
    const renderer = typeof best === 'string' ? this.Renderers.get(best) : undefined;
    const answer: IExportRequest | undefined = renderer && { renderer, maxRows };
    return { CallData: callData, Args: answer };
  }
}

/** The export the `Accept` header asks for as `IExportRequest`, or undefined when the client wants the plain reply. */
export function ExportRequest(options: IExportRequestOptions = {}): ParameterDecorator {
  return Route(Parameter('ExportRequestArg', null, options));
}
