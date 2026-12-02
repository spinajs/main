import { BaseController, BasePath, Post, Query } from '@spinajs/http';
import { Filter } from './param-kinds.js';

/** An application's own decorator that happens to be named like the http one. */
function Type(_type: unknown): ParameterDecorator {
  return () => undefined;
}

@BasePath('lookalike')
export class LookalikeController extends BaseController {
  @Post()
  public async put(@Query() @Type(Filter) local: string): Promise<void> {
    void local;
  }
}
