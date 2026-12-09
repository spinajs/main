import 'mocha';
import { expect } from 'chai';
import type { AddressInfo } from 'node:net';
import { DateTime } from 'luxon';
import type { Class } from '@spinajs/di';
import { BadRequest } from '@spinajs/exceptions';
import { Intl } from '@spinajs/intl';
import type { TestApp } from '@spinajs/testing';

import { httpApp, req, TestConfiguration } from './common.js';
import { ArgHydrator, BaseController, BasePath, Body, Hydrator, Type, Controllers, DateTimeHydrator, FormField, Get, Header, HttpServer, Ok, Param, ParameterType, Post, Query } from '../src/index.js';
import type { IRouteParameter } from '../src/index.js';

const AT: IRouteParameter = { Index: 0, Type: ParameterType.FromQuery, RuntimeType: DateTime, Name: 'at' };
const NOT_A_DATE = "Argument 'at' is not a valid date";

async function refusal(input: unknown): Promise<unknown> {
  try {
    await new DateTimeHydrator().hydrate(input, AT);
  } catch (err) {
    return err;
  }
  return undefined;
}

/** The hydrated value of an argument no manifest describes, which is never undefined. */
async function hydrated(input: unknown): Promise<DateTime> {
  const at = await new DateTimeHydrator().hydrate(input, AT);
  if (at === undefined) throw new Error('expected a DateTime');
  return at;
}

describe('DateTimeHydrator', () => {
  describe('a present value that is not a date', () => {
    const cases: [string, unknown][] = [
      ['garbage text', 'garbage'],
      ['an ISO-looking text that does not parse', '2026-13-45T25:61:00Z'],
      ['an SQL date, which is not ISO 8601', '2026-01-01 10:00:00'],
      ['an HTTP date without the Date: prefix', 'Wed, 21 Oct 2015 07:28:00 GMT'],
      ['a Date: header form that does not parse', 'Date: garbage'],
      ['seconds out of range as text', '1e20'],
      ['seconds out of range as a JSON number', 1e20],
      ['Infinity as text', 'Infinity'],
      ['-Infinity as a number', -Infinity],
      ['NaN as text', 'NaN'],
      ['NaN as a number', NaN],
      ['a repeated query parameter', ['2022-06-28T20:59:55Z', 'x']],
      ['an object', { a: 1 }],
      ['an empty object', {}],
      ['true', true],
      ['false', false],
      ['an empty array', []],
      ['a one-element array of seconds', ['1656367511']],
    ];

    for (const [name, input] of cases) {
      it(`refuses ${name} with BadRequest naming the argument`, async () => {
        const err = await refusal(input);

        expect(err).to.be.instanceOf(BadRequest).and.to.have.property('message', NOT_A_DATE);
      });
    }
  });

  describe('a valid value', () => {
    it('reads ISO 8601 as the same instant in the local zone', async () => {
      const at = await hydrated('2022-06-28T22:59:55+02:00');

      expect(at.toMillis()).to.eq(Date.UTC(2022, 5, 28, 20, 59, 55));
      expect(at.zoneName).to.eq(DateTime.local().zoneName);
    });

    it('reads a number, as text or JSON, as Unix seconds in the local zone', async () => {
      for (const input of ['1656367511', 1656367511]) {
        const at = await hydrated(input);

        expect(at.toMillis()).to.eq(1656367511000);
        expect(at.zoneName).to.eq(DateTime.local().zoneName);
      }
    });

    it('reads the Date: header form as an HTTP date', async () => {
      const at = await hydrated('Date: Wed, 21 Oct 2015 07:28:00 GMT');

      expect(at.toMillis()).to.eq(Date.UTC(2015, 9, 21, 7, 28, 0));
    });
  });

  describe('an absent value', () => {
    it('hands undefined, null, an empty and a blank text on as absent, without a refusal', async () => {
      for (const input of [undefined, null, '', '  ']) {
        const at = await hydrated(input);

        expect(at.isValid, String(input)).to.eq(false);
        expect(at.invalidReason).to.eq('no iso or unix timestamp');
      }
    });

    it('reads 0 as the epoch', async () => {
      for (const input of [0, '0']) {
        const at = await hydrated(input);

        expect(at.toMillis()).to.eq(0);
      }
    });
  });
});

class StampHydrator extends ArgHydrator {
  public static override readonly ReadsValue = true;

  // RouteArgs hands the hydrator of a list's element type the whole list.
  public async hydrate(input: unknown): Promise<Stamp | Stamp[]> {
    return Array.isArray(input) ? input.map((raw) => new Stamp(String(raw))) : new Stamp(String(input));
  }
}

@Hydrator(StampHydrator)
class Stamp {
  constructor(public readonly raw: string) {}
}

@BasePath('datetime-hydrator')
class DateTimeArgsController extends BaseController {
  @Get('query')
  public query(@Query() at: DateTime) {
    return new Ok({ valid: at.isValid, millis: at.isValid ? at.toMillis() : null });
  }

  @Get('param/:at')
  public param(@Param() at: DateTime) {
    return new Ok({ millis: at.toMillis() });
  }

  @Get('header')
  public header(@Header('x-at') at: DateTime) {
    return new Ok({ millis: at.toMillis() });
  }

  @Post('body')
  public body(@Body() at: DateTime, @Body() note: string) {
    return new Ok({ millis: at.toMillis(), note });
  }

  @Post('only-body')
  public onlyBody(@Body() at: DateTime) {
    return new Ok({ millis: at.toMillis() });
  }

  @Post('only-body-list')
  public onlyBodyList(@Body() @Type(Array.ofType(Stamp)) stamps: Stamp[] | null) {
    return new Ok({ raws: stamps ? stamps.map((s) => s.raw) : null });
  }

  @Post('only-body-required')
  public onlyBodyRequired(@Body({ required: true }) at: DateTime) {
    return new Ok({ millis: at.toMillis() });
  }

  @Post('form')
  public form(@FormField() at: DateTime) {
    return new Ok({ valid: at.isValid, millis: at.isValid ? at.toMillis() : null });
  }
}

class DateTimeArgsConfiguration extends TestConfiguration {}

const CONTROLLERS: Class<BaseController>[] = [DateTimeArgsController];

describe('DateTimeHydrator through a route', function () {
  this.timeout(30000);

  let app: TestApp;
  let server: HttpServer;

  before(async () => {
    app = await httpApp({
      configuration: DateTimeArgsConfiguration,
      register: (c) => {
        for (const type of CONTROLLERS) c.register(type).as(BaseController);
      },
      resolve: [Intl, Controllers],
    });
    server = await app.resolve(HttpServer);
    // start() binds every interface; the routes answer their own errors, so listening on loopback is enough.
    await new Promise<void>((resolve) => server.Server.listen(0, '127.0.0.1', resolve));
    expect((server.Server.address() as AddressInfo).address, 'the test server binds loopback only').to.eq('127.0.0.1');
  });

  after(async () => {
    server.Server.closeAllConnections();
    await new Promise<void>((resolve) => server.Server.close(() => resolve()));
    await app.dispose();
  });

  it('answers 400 for a date that does not parse, in every request part', async () => {
    const refused = [
      req().get('datetime-hydrator/query?at=garbage'),
      req().get('datetime-hydrator/query?at=1e20'),
      req().get('datetime-hydrator/param/garbage'),
      req().get('datetime-hydrator/header').set('x-at', 'Date: garbage'),
      req().post('datetime-hydrator/body').send({ at: 1e20, note: 'n' }),
      req().post('datetime-hydrator/only-body').send({ at: 'garbage' }),
    ];

    for (const pending of refused) {
      const res = await pending.set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(400);
      expect(res.body).to.have.property('detail', NOT_A_DATE);
    }
  });

  it('hands valid and absent dates to the action as before', async () => {
    const iso = await req().get('datetime-hydrator/query?at=2022-06-28T20:59:55Z').set('Accept', 'application/json');
    expect(iso.status, iso.text).to.eq(200);
    expect(iso.body).to.deep.eq({ valid: true, millis: Date.UTC(2022, 5, 28, 20, 59, 55) });

    const header = await req().get('datetime-hydrator/header').set('x-at', 'Date: Wed, 21 Oct 2015 07:28:00 GMT').set('Accept', 'application/json');
    expect(header.status, header.text).to.eq(200);
    expect(header.body).to.deep.eq({ millis: Date.UTC(2015, 9, 21, 7, 28, 0) });

    const body = await req().post('datetime-hydrator/body').send({ at: 1656367511, note: 'n' }).set('Accept', 'application/json');
    expect(body.status, body.text).to.eq(200);
    expect(body.body).to.deep.eq({ millis: 1656367511000, note: 'n' });

    const onlyBody = await req().post('datetime-hydrator/only-body').send({ at: 1656367511 }).set('Accept', 'application/json');
    expect(onlyBody.status, onlyBody.text).to.eq(200);
    expect(onlyBody.body).to.deep.eq({ millis: 1656367511000 });

    const absent = await req().get('datetime-hydrator/query').set('Accept', 'application/json');
    expect(absent.status, absent.text).to.eq(200);
    expect(absent.body).to.deep.eq({ valid: false, millis: null });
  });

  it('reads the only @Body() DateTime from its key: a body without it is an absent date, not a whole body', async () => {
    for (const sent of [{}, { other: 1656367511 }]) {
      const res = await req().post('datetime-hydrator/only-body').send(sent).set('Accept', 'application/json');

      // No manifest here, so an absent date is the invalid DateTime of a required argument.
      expect(res.status, `${JSON.stringify(sent)}: ${res.text}`).to.eq(200);
      expect(res.body).to.deep.eq({ millis: null });
    }
  });

  it('reads the only @Body() DateTime from its key also under a replacement hydrator that does not declare ReadsValue', async () => {
    class WholeBodyRefused extends ArgHydrator {
      public async hydrate(input: unknown): Promise<DateTime> {
        if (typeof input === 'object' && input !== null) throw new BadRequest('received the whole body');
        return input === null || input === undefined ? DateTime.invalid('absent') : DateTime.fromSeconds(Number(input));
      }
    }
    // What HttpBootstrapper does for the last hydrator registered as DateTimeHydrator.
    const attached: unknown = Reflect.getMetadata('custom:arg_hydrator', DateTime);
    Reflect.defineMetadata('custom:arg_hydrator', { hydrator: WholeBodyRefused, options: null }, DateTime);
    try {
      const res = await req().post('datetime-hydrator/only-body').send({ other: 1 }).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect(res.body).to.deep.eq({ millis: null });
    } finally {
      Reflect.defineMetadata('custom:arg_hydrator', attached, DateTime);
    }
  });

  it('hands the only @Body() list of a value-hydrated type the whole array: a list is never one value', async () => {
    const res = await req().post('datetime-hydrator/only-body-list').send(['a', 'b']).set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(200);
    expect(res.body).to.deep.eq({ raws: ['a', 'b'] });
  });

  it('refuses the only @Body({ required: true }) DateTime when the body lacks its key', async () => {
    const res = await req().post('datetime-hydrator/only-body-required').send({ other: 1656367511 }).set('Accept', 'application/json');
    expect(res.status, res.text).to.eq(400);
    expect(res.text).to.contain("Parameter 'at' is required");

    const sent = await req().post('datetime-hydrator/only-body-required').send({ at: 1656367511 }).set('Accept', 'application/json');
    expect(sent.status, sent.text).to.eq(200);
    expect(sent.body).to.deep.eq({ millis: 1656367511000 });
  });

  it('answers 400 for a boolean, an array or an object, through the query, a body field and a form field', async () => {
    const refused = [
      req().get('datetime-hydrator/query?at=1656367511&at=1656367511'),
      req().post('datetime-hydrator/body').send({ at: true, note: 'n' }),
      req().post('datetime-hydrator/body').send({ at: false, note: 'n' }),
      req().post('datetime-hydrator/body').send({ at: [], note: 'n' }),
      req().post('datetime-hydrator/body').send({ at: ['1656367511'], note: 'n' }),
      req().post('datetime-hydrator/body').send({ at: {}, note: 'n' }),
      req().post('datetime-hydrator/form').field('at', '1656367511').field('at', '1656367511'),
    ];

    for (const pending of refused) {
      const res = await pending.set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(400);
      expect(res.body).to.have.property('detail', NOT_A_DATE);
    }
  });

  it('hands an empty, a blank or a null value on as absent, not as the epoch', async () => {
    for (const query of ['at=', 'at', 'at=%20%20']) {
      const res = await req().get(`datetime-hydrator/query?${query}`).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect(res.body, query).to.deep.eq({ valid: false, millis: null });
    }

    for (const body of [{ at: '', note: 'n' }, { at: ' ', note: 'n' }, { at: null, note: 'n' }, { note: 'n' }]) {
      const res = await req().post('datetime-hydrator/body').send(body).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect(res.body, JSON.stringify(body)).to.deep.eq({ millis: null, note: 'n' });
    }

    for (const value of ['', '  ']) {
      const res = await req().post('datetime-hydrator/form').field('at', value).set('Accept', 'application/json');
      expect(res.status, res.text).to.eq(200);
      expect(res.body, JSON.stringify(value)).to.deep.eq({ valid: false, millis: null });
    }

    const form = await req().post('datetime-hydrator/form').field('at', '1656367511').set('Accept', 'application/json');
    expect(form.status, form.text).to.eq(200);
    expect(form.body).to.deep.eq({ valid: true, millis: 1656367511000 });
  });
});
