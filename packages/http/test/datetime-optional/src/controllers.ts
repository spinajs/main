import { DateTime } from 'luxon';
import { BaseController, BasePath, Body, FormField, Get, Header, Ok, Post, Query } from '../../../src/index.js';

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
  public union(@Query() at: DateTime | undefined) {
    return new Ok(received(at));
  }

  @Get()
  public raw(@Query() at: Record<string, unknown> | undefined) {
    return new Ok({ at: at ?? 'undefined' });
  }

  @Get()
  public jsDate(@Query() at: Date | undefined) {
    return new Ok({ at: typeof at });
  }

  @Post()
  public nullable(@Body() at: DateTime | null, @Body() note: string) {
    return new Ok({ at: at === null ? 'null' : received(at).at, note });
  }

  @Post()
  public nullableOptional(@Body() at: DateTime | null | undefined, @Body() note: string) {
    return new Ok({ at: at === null ? 'null' : received(at).at, note });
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

  @Post()
  public bodyField(@Body() at?: DateTime, @Body() note?: string) {
    return new Ok({ ...received(at), note: note ?? null });
  }

  @Post()
  public onlyBody(@Body() at?: DateTime) {
    return new Ok(received(at));
  }

  @Post()
  public form(@FormField() at?: DateTime) {
    return new Ok(received(at));
  }
}
