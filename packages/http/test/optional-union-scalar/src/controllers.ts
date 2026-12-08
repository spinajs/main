import { BaseController, BasePath, Get, Header, Ok, Query } from '../../../src/index.js';

const received = (value: unknown) => new Ok({ value: value === undefined ? 'undefined' : value, type: typeof value });

// strictNullChecks records `Object` for every `T | undefined` argument below.
@BasePath('optional-union-scalar')
export class OptionalUnionScalarController extends BaseController {
  @Get()
  public header(@Header('last-event-id', { type: 'string', pattern: '^\\d{1,15}$' }) id: string | undefined) {
    return received(id);
  }

  @Get()
  public text(@Query({ type: 'string' }) q: string | undefined) {
    return received(q);
  }

  @Get()
  public count(@Query({ type: 'integer' }) n: number | undefined) {
    return received(n);
  }

  @Get()
  public flag(@Query({ type: 'boolean' }) on: boolean | undefined) {
    return received(on);
  }

  @Get()
  public derivedText(@Query() q: string | undefined) {
    return received(q);
  }

  @Get()
  public derivedCount(@Query() n: number | undefined) {
    return received(n);
  }

  @Get()
  public raw(@Query() raw: Record<string, unknown> | undefined) {
    return received(raw);
  }
}
