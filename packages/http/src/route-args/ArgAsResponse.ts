import { RouteArgs } from './RouteArgs.js';
import { IRouteParameter, IRouteCall } from '../interfaces.js';
import * as express from 'express';
import { Injectable } from '@spinajs/di';

@Injectable()
export class ArgAsResponse extends RouteArgs {
  public async extract(callData: IRouteCall,_args : unknown [],  _param: IRouteParameter, _req: express.Request, res: express.Response) {
    return { CallData: callData, Args: res };
  }
}
