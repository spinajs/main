import { RouteArgs } from './RouteArgs.js';
import { IRouteParameter, IRouteCall } from '../interfaces.js';
import { Injectable } from '@spinajs/di';
import * as express from 'express';

@Injectable()
export class ArgAsRequest extends RouteArgs {
  public async extract(callData: IRouteCall, _args: unknown[], _param: IRouteParameter, req: express.Request) {
    return { CallData: callData, Args: req };
  }
}
