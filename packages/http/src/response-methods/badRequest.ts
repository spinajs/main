import { HTTP_STATUS_CODE, Response } from '../interfaces.js';
import { InvalidArgument, BadRequest, JsonValidationFailed } from '@spinajs/exceptions';
import { HandleException } from '../decorators.js';
import { Injectable } from '@spinajs/di';

@HandleException([InvalidArgument, BadRequest, JsonValidationFailed])
@Injectable(Response)
export class BadRequestResponse<T = any> extends Response<T> {
  protected _errorCode = HTTP_STATUS_CODE.BAD_REQUEST;
  protected _template = 'badRequest.pug';
}
