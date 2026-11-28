import { DateTime } from 'luxon';
import { BaseController, BasePath, Get, Header, Ok, Query } from '../../../src/index.js';

function received(at: DateTime | undefined): { at: number | string } {
  if (at === undefined) return { at: 'undefined' };
  return { at: at.isValid ? at.toMillis() : 'invalid' };
}

@BasePath('datetime-optional')
export class OptionalDateTimeController extends BaseController {
  @Get()
  public optional(@Query() at?: DateTime) {
    return new Ok(received(at));
  }

  @Get()
  public header(@Header('x-at') at?: DateTime) {
    return new Ok(received(at));
  }

  @Get()
  public defaulted(@Query() at: DateTime = DateTime.fromSeconds(60)) {
    return new Ok(received(at));
  }

  @Get()
  public required(@Query() at: DateTime) {
    return new Ok(received(at));
  }
}
