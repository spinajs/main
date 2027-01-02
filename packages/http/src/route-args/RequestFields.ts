import { RouteArgs } from './RouteArgs.js';
import { IRouteParameter, IRouteCall, IRoute, HttpAcceptHeaders } from '../interfaces.js';
import * as express from 'express';
import { Injectable } from '@spinajs/di';

@Injectable()
export class BodyFieldRouteArgs extends RouteArgs {
  public async extract(callData: IRouteCall,_args : unknown [],  param: IRouteParameter, req: express.Request, _res: express.Response, route: IRoute) {
    return {
      CallData: callData,
      Args: await this.bodyOf(req, param, route),
    };
  }

  private async bodyOf(req: express.Request, param: IRouteParameter, route: IRoute): Promise<unknown> {
    const body = req.body as unknown;
    if (body !== undefined && body !== null) {
      return this.wholePart(await this.filterInput(body, param, route), param, route);
    }
    return (param.Options as { required?: boolean } | undefined)?.required === true ? this.tryHydrateParam(body, param, route) : body;
  }
}

const ACCEPT_TYPES: [string[], HttpAcceptHeaders][] = [
  [['application/json'], HttpAcceptHeaders.JSON],
  [['text/html'], HttpAcceptHeaders.HTML],
  [['application/xml', 'text/xml'], HttpAcceptHeaders.XML],
  [['text/plain'], HttpAcceptHeaders.TEXT],
  [['image/png', 'image/jpeg'], HttpAcceptHeaders.IMAGE],
  [['application/pdf'], HttpAcceptHeaders.PDF],
];

/**
 * `HttpAcceptHeaders` flags of every type the `Accept` header allows. Lists, wildcards
 * and q-values are honoured, a missing header allows every type, and a header that
 * allows none of them gives `OTHER`.
 */
@Injectable()
export class RequestTypeRouteArgs extends RouteArgs {
  public async extract(callData: IRouteCall,_args : unknown [],  _param: IRouteParameter, req: express.Request, _res: express.Response, _route: IRoute) {
    let acceptHeader = 0;

    for (const [types, flag] of ACCEPT_TYPES) {
      if (req.accepts(types)) {
        acceptHeader |= flag;
      }
    }

    return {
      CallData: callData,
      Args: acceptHeader === 0 ? HttpAcceptHeaders.OTHER : acceptHeader,
    };
  }
}

@Injectable()
export class QueryFieldRouteArgs extends RouteArgs {
  public async extract(callData: IRouteCall, _args : unknown [], param: IRouteParameter, req: express.Request, _res: express.Response, route: IRoute) {
    return {
      CallData: callData,
      Args: await this.wholePart(req.query, param, route),
    };
  }
}

@Injectable()
export class HeadersFieldRouteArgs extends RouteArgs {
  public async extract(callData: IRouteCall,_args : unknown [],  param: IRouteParameter, req: express.Request, _res: express.Response, route: IRoute) {
    return {
      CallData: callData,
      Args: await this.wholePart(req.headers, param, route),
    };
  }
}

@Injectable()
export class ParamFieldRouteArgs extends RouteArgs {
  public async extract(callData: IRouteCall, _args : unknown [],  param: IRouteParameter, req: express.Request, _res: express.Response, route: IRoute) {
    return {
      CallData: callData,
      Args: await this.wholePart(req.params, param, route),
    };
  }
}
