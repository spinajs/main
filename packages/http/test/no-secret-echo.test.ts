import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Intl } from '@spinajs/intl';
import { Log, MemoryTarget, Perf, PerfSink } from '@spinajs/log';
import type { IPerfRollup } from '@spinajs/log';

import { httpApp, req } from './common.js';
import { Controllers, HttpServer } from '../src/index.js';
import type { TestApp } from '@spinajs/testing';

const MEMORY = 'NoSecretEchoMemory';

class RecordingSink extends PerfSink {
  public rollups: IPerfRollup[] = [];

  public collect(): void {}

  public onScopeEnd(rollup: IPerfRollup): void {
    this.rollups.push(rollup);
  }
}

function records() {
  return (DI.get(MemoryTarget) as MemoryTarget | undefined)?.getRecords() ?? [];
}

function logLines(): string[] {
  return records().map((r) => JSON.stringify(r));
}

function expectNowhere(res: { status: number; text: string }, secrets: string[]): void {
  const lines = logLines();
  expect(lines, 'the error handler logged nothing').to.not.be.empty;
  for (const secret of secrets) {
    expect(res.text.includes(secret), `response holds ${secret}: ${res.text}`).to.eq(false);
    for (const line of lines) {
      expect(line.includes(secret), `log holds ${secret}: ${line}`).to.eq(false);
    }
  }
}

describe('http: no request value in 400 bodies or logs', function () {
  this.timeout(30000);

  let app: TestApp;

  before(async () => {
    app = await httpApp({
      resolve: [Intl, Controllers],
    });
    await (await app.resolve(HttpServer)).start();

    // Loggers are cached by name for the whole process, so a target in this suite's config would miss
    // the ones earlier suites built: attach the memory target to every live logger instead.
    for (const logger of Log.Loggers.values()) {
      logger.addTarget({ name: MEMORY, type: 'MemoryTarget', limit: 100000 } as any);
    }
  });

  beforeEach(() => {
    (DI.get(MemoryTarget) as MemoryTarget | undefined)?.clear();
  });

  after(async () => {
    for (const logger of Log.Loggers.values()) {
      await logger.removeTarget(MEMORY);
    }
    await app.dispose();
  });

  describe('a body failing schema validation', () => {
    it('400 without the secrets when a non-secret field fails', async () => {
      const secrets = { reauthPassword: 'Zq7reauthKx2Wm', password: 'Zq7passwdLp4Rt', newPassword: 'Zq7newpassVb8Hn' };
      const email = 'not-an-email-Zq7mailQs3';

      const res = await req()
        .post('secret-echo/account')
        .set('Accept', 'application/json')
        .send({ ...secrets, email });

      expect(res.status, res.text).to.eq(400);
      expect(res.body.errors.map((d: { instancePath: string }) => d.instancePath)).to.include('/email');
      expectNowhere(res, [...Object.values(secrets), email]);
    });

    it('400 without the secrets when a secret field fails', async () => {
      const reauthPassword = 'Zq7reauthYt5Gd';
      const password = 'Zq7Hw9x';
      const newPassword = 'Zq7newpassMc6Fj!';

      const cases: [object, string[]][] = [
        [{ reauthPassword, password }, [reauthPassword, password]],
        [{ reauthPassword, newPassword }, [reauthPassword, newPassword]],
        [{ reauthPassword: { nested: 'Zq7reauthObj' }, password: 'Zq7passwdUe2Ka' }, ['Zq7reauthObj', 'Zq7passwdUe2Ka']],
      ];

      for (const [body, sent] of cases) {
        const res = await req().post('secret-echo/account').set('Accept', 'application/json').send(body);

        expect(res.status, res.text).to.eq(400);
        expect(res.body.errors, res.text).to.be.an('array').that.is.not.empty;
        expectNowhere(res, sent);
      }
    });

    it('400 without the password when a $data confirmation fails', async () => {
      const password = 'Zq7confirmPwHt6Rv';
      const confirm = 'Zq7confirmTypoBn2';

      const res = await req().post('secret-echo/confirm').set('Accept', 'application/json').send({ password, confirm });

      expect(res.status, res.text).to.eq(400);
      expect(res.body.errors.map((d: { instancePath: string }) => d.instancePath)).to.include('/confirm');
      expectNowhere(res, [password, confirm]);
    });
  });

  describe('a request body that is not valid JSON', () => {
    for (const [name, raw, secret] of [
      ['a truncated login body', '{"login":"a","password":"Zq7truncKr4Ws', 'Zq7truncKr4Ws'],
      ['an unquoted password', '{"login":"a","password":Zq7bareP}', 'Zq7bareP'],
    ]) {
      it(`answers 400 for ${name}, echoing nothing`, async () => {
        const res = await req().post('secret-echo/account').set('Accept', 'application/json').set('Content-Type', 'application/json').send(raw);

        expect(res.status, res.text).to.eq(400);
        expect(res.body.detail).to.eq('request body is not valid JSON');
        expectNowhere(res, [secret]);
      });
    }
  });

  describe('an express.json verify failure, which carries the body-parser body', () => {
    it('answers 400 with a fixed message when the hook throws a plain Error', async () => {
      const res = await req()
        .post('secret-echo/account?token=Zq7verifyQsMf5Ra')
        .set('Accept', 'application/json')
        .set('x-test-refuse-body', '1')
        .send({ reauthPassword: 'Zq7verifyNb3Lw' });

      expect(res.status, res.text).to.eq(400);
      expect(res.body.detail, res.text).to.eq('request body was refused');
      expect(res.body.type).to.eq('about:blank');
      expect(res.body).to.not.have.property('body');
      expect(res.body).to.not.have.property('stack');
      expectNowhere(res, ['Zq7verifyNb3Lw', 'Zq7verifyQsMf5Ra', 'request body refused']);

      const lines = logLines().filter((line) => line.includes('entity.verify.failed'));
      expect(lines, logLines().join('\n')).to.have.length(1);
      expect(lines[0]).to.include('POST').and.to.include('/secret-echo/account?token=[redacted]');
    });

    it('keeps the mapped answer of an app exception, without the body', async () => {
      const res = await req()
        .post('secret-echo/account')
        .set('Accept', 'application/json')
        .set('x-test-forbid-body', '1')
        .send({ reauthPassword: 'Zq7forbidVc2Jt' });

      expect(res.status, res.text).to.eq(403);
      expect(res.body).to.not.have.property('body');
      expectNowhere(res, ['Zq7forbidVc2Jt']);
    });
  });

  describe('secrets in the query string', () => {
    const secrets = ['Zq7qsTokenBd4Lc', 'Zq7qsPasswdMx8Qe', 'Zq7qsCodeTw2Hy', 'Zq7qsBareJn5Sv'];
    const query = `token=${secrets[0]}&password=${secrets[1]}&code=${secrets[2]}&${secrets[3]}`;

    function expectKeysLogged() {
      const lines = logLines();
      for (const key of ['token=[redacted]', 'password=[redacted]', 'code=[redacted]']) {
        expect(lines.some((line) => line.includes(key)), `no log line names ${key}`).to.eq(true);
      }
    }

    it('reach no log line of a failing route', async () => {
      const res = await req().post(`secret-echo/account?${query}`).set('Accept', 'application/json').send({ reauthPassword: 'short' });

      expect(res.status, res.text).to.eq(400);
      expectNowhere(res, secrets);
      expectKeysLogged();
    });

    it('reach neither the 404 nor its log line', async () => {
      const res = await req().get(`secret-echo/no-such-route?${query}`).set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(404);
      expectNowhere(res, secrets);
      expectKeysLogged();
    });

    it('reach neither the 404 of an action returning nothing nor its log line', async () => {
      const res = await req().get(`secret-echo/nothing?${query}`).set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(404);
      expectNowhere(res, secrets);
      expectKeysLogged();
      const marker = 'Resource not found GET:/secret-echo/nothing?token=[redacted]';
      expect(logLines().some((line) => line.includes(marker)), `no log line holds ${marker}`).to.eq(true);
    });
  });

  describe('a secret in a path segment', () => {
    const token = 'Zq7pathTokenRx4Dw';
    const problemOf = (res: { body: unknown }) => res.body as { instance?: string; detail?: string };

    // `http.access` is created on the first request: a request first, then the memory target on it too.
    before(async () => {
      await req().get('secret-echo/nothing');
      for (const logger of Log.Loggers.values()) {
        logger.addTarget({ name: MEMORY, type: 'MemoryTarget', limit: 100000 } as any);
      }
    });

    // The access log line is written on `finish`, which can come after the client read the reply.
    async function accessLine(path: string): Promise<string | undefined> {
      for (let i = 0; i < 50; i++) {
        const line = logLines().find((l) => l.includes(`"path":"${path}`));
        if (line) return line;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return undefined;
    }

    it('is replaced by the route pattern in the problem instance and every log line', async () => {
      const res = await req().get(`secret-echo/reset/${token}?code=Zq7pathQsCodeLm2`).set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(403);
      expect(problemOf(res).instance).to.eq('/secret-echo/reset/:token');
      expect(await accessLine('/secret-echo/reset/:token?code=[redacted]'), logLines().join('\n')).to.be.a('string');
      expectNowhere(res, [token, 'Zq7pathQsCodeLm2']);
      const errorLine = logLines().find((line) => line.includes('Error in controller GET'));
      expect(errorLine, logLines().join('\n')).to.include('"url":"/secret-echo/reset/:token?code=[redacted]"');
    });

    it('is replaced by the route pattern when the body fails before the route runs', async () => {
      const res = await req().post(`secret-echo/reset/${token}`).set('Accept', 'application/json').set('Content-Type', 'application/json').send('{"reauthPassword":');

      expect(res.status, res.text).to.eq(400);
      expect(problemOf(res).detail).to.eq('request body is not valid JSON');
      expect(problemOf(res).instance).to.eq('/secret-echo/reset/:token');
      expectNowhere(res, [token]);
    });

    it('is replaced by the route pattern in the 404 of an action that answered nothing', async () => {
      const res = await req().get(`secret-echo/gone/${token}`).set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(404);
      expect(problemOf(res).detail).to.eq('Resource not found GET:/secret-echo/gone/:token');
      expectNowhere(res, [token]);
    });

    it('leaves the problem without an instance when no route matches', async () => {
      const res = await req().get(`secret-echo/no-such-route/${token}`).set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(404);
      expect(res.body).to.not.have.property('instance');
    });

    it('keeps the path of a route without parameters', async () => {
      const res = await req().get('secret-echo/nothing').set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(404);
      expect(problemOf(res).instance).to.eq('/secret-echo/nothing');
    });

    describe('of a request no route serves', () => {
      const code = 'Zq7pathMissCodeYb5';
      let sink: RecordingSink;

      before(() => {
        DI.register(RecordingSink).as(PerfSink);
        sink = DI.resolve(Array.ofType(PerfSink)).find((s) => s instanceof RecordingSink) as RecordingSink;
        Perf.refreshSinks();
      });

      after(() => Perf.refreshSinks());

      function lineOf(logger: string, marker: string): string | undefined {
        return records()
          .filter((r) => r.Variables.logger === logger)
          .map((r) => JSON.stringify(r))
          .find((line) => line.includes(marker));
      }

      // The rollup is flushed on `finish`, which can come after the client read the reply.
      async function perfRouteOf(method: string): Promise<unknown> {
        for (let i = 0; i < 50; i++) {
          const rollup = sink.rollups.find((r) => r.labels?.method === method);
          if (rollup) return rollup.labels?.route;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return undefined;
      }

      beforeEach(() => {
        sink.rollups = [];
      });

      it('carries the route pattern everywhere when a route serves the path with another method', async () => {
        const res = await req().put(`secret-echo/reset/${token}?code=${code}`).set('Accept', 'application/json');

        expect(res.status, res.text).to.eq(405);
        expect(res.header).to.include({ allow: 'GET, HEAD, POST' });
        expect(problemOf(res).instance).to.eq('/secret-echo/reset/:token');
        expect(problemOf(res).detail).to.eq('Method not allowed');
        expect(await accessLine('/secret-echo/reset/:token?code=[redacted]'), logLines().join('\n')).to.be.a('string');
        expect(lineOf('http.access', 'PUT'), logLines().join('\n')).to.include('405');
        expect(await perfRouteOf('PUT')).to.eq('/secret-echo/reset/:token');
        expectNowhere(res, [token, code]);
        expect(JSON.stringify(sink.rollups)).to.not.contain(token);
      });

      it('carries a placeholder in place of a path no route serves', async () => {
        const res = await req().get(`secret-echo/no-such-route/${token}?code=${code}`).set('Accept', 'application/json');

        expect(res.status, res.text).to.eq(404);
        expect(res.body).to.not.have.property('instance');
        expect(problemOf(res).detail).to.eq('Route not found');
        expect(await accessLine('<unmatched>?code=[redacted]'), logLines().join('\n')).to.be.a('string');
        expect(lineOf('http', 'Error in controller GET'), logLines().join('\n')).to.include('"url":"<unmatched>?code=[redacted]"');
        expect(await perfRouteOf('GET')).to.eq('<unmatched>');
        expectNowhere(res, [token, code, 'no-such-route']);
        expect(JSON.stringify(sink.rollups)).to.not.contain(token);
      });

      it('does not reflect markup sent in the path', async () => {
        const res = await req().get('secret-echo/<script>alert(1)</script>Zq7markupVk9').set('Accept', 'application/json');

        expect(res.status, res.text).to.eq(404);
        expect(res.text).to.not.match(/script|alert|Zq7markupVk9/i);
        expectNowhere(res, ['Zq7markupVk9', 'alert']);
      });
    });
  });

  describe('a JSON route arg that is not valid JSON', () => {
    it('answers 400, echoing nothing', async () => {
      const res = await req().post('secret-echo/credentials').set('Accept', 'application/json').set('x-credentials', '{"password":Zq7hdrPw}').send({});

      expect(res.status, res.text).to.eq(400);
      expectNowhere(res, ['Zq7hdrPw']);
      expect(res.body).to.not.have.property('fieldName');
    });
  });

  describe('a bigint route arg that is not an integer', () => {
    it('answers 400 naming the field, echoing nothing', async () => {
      const res = await req().get('secret-echo/bigint?id=Zq7bigSecretFk6Ub').set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(400);
      expect(res.body, res.text).to.not.have.property('fieldName');
      expect(res.body.detail).to.eq("Argument 'id' is not a valid integer");
      expectNowhere(res, ['Zq7bigSecretFk6Ub']);
    });

    it('still accepts an integer', async () => {
      const res = await req().get('secret-echo/bigint?id=9007199254740993').set('Accept', 'application/json');

      expect(res.status, res.text).to.eq(200);
      expect(res.body.id).to.eq('9007199254740993');
    });
  });

  describe('an XML body that is not valid XML', () => {
    for (const [name, raw, secret] of [
      ['a secret tag name', '<root><Zq7xmlTagGv4Np></root>', 'Zq7xmlTagGv4Np'],
      ['a secret attribute', '<root Zq7xmlAttrWc8Ky></root>', 'Zq7xmlAttrWc8Ky'],
      ['an unclosed secret tag', '<root><Zq7xmlOpenHs2Df>', 'Zq7xmlOpenHs2Df'],
    ]) {
      it(`answers 400 for ${name}, echoing nothing`, async () => {
        const res = await req().post('secret-echo/xml').set('Accept', 'application/json').set('Content-Type', 'application/xml').send(raw);

        expect(res.status, res.text).to.eq(400);
        expect(res.body.detail).to.eq('request body is not valid XML');
        expectNowhere(res, [secret]);
      });
    }
  });
});
