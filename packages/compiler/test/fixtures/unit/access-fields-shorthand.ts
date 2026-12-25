declare function Get(p?: string): MethodDecorator;
import { Access } from '@spinajs/authz-http';
declare class BaseController {}

const fields = 'none';

export class ShorthandNoneController extends BaseController {
  @Get('shorthandNone') @Access('doc:read', { fields }) public shorthandNone(): void {}
}
