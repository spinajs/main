import assert from 'node:assert/strict';
import 'mocha';
import { SpanStatusCode } from '@opentelemetry/api';
import { fakeSeedPort } from '@spinajs/authn-testing';
import { DI } from '@spinajs/di';
import { Perf, PerfSink } from '@spinajs/log-common';
import type { IPerfMetric } from '@spinajs/log-common';
import { useInMemorySpans } from '@spinajs/tracing/testing';
import type { InMemorySpans } from '@spinajs/tracing/testing';

import type { AuthenticationResult, Credentials, IdentityRef } from '../../src/index.js';
import { buildCore } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const AUTHENTICATE = 'authn.authenticate';
const THROTTLE = 'authn.throttle.db';
const TOKEN: Credentials = { kind: 'bearer', token: 'spt_good' };
const WRONG_TOKEN: Credentials = { kind: 'bearer', token: 'spt_bad' };
const PASSWORD: Credentials = { kind: 'password', login: 'owner', password: 'correct horse' };

class RecordingSink extends PerfSink {
  readonly metrics: IPerfMetric[] = [];

  collect(metric: IPerfMetric): void {
    this.metrics.push(metric);
  }

  named(name: string): IPerfMetric[] {
    return this.metrics.filter((m) => m.name === name);
  }
}

describe('DefaultAuthnService: what authenticate() measures', function () {
  this.timeout(30000);

  let parts: CoreParts;
  let owner: IdentityRef;

  beforeEach(async () => {
    parts = await buildCore();
    owner = await fakeSeedPort(parts.identities, parts.passwords).user({ login: 'owner', password: 'correct horse' });
    parts.tokens.set('spt_good', owner);
  });

  afterEach(() => parts.dispose());

  const authenticate = (c: Credentials): Promise<AuthenticationResult> => parts.service.authenticate(c, { now: new Date(), ip: '192.0.2.77', purpose: 'request' });

  describe('perf metrics', () => {
    let sink: RecordingSink;

    before(() => {
      DI.register(RecordingSink).as(PerfSink);
      sink = DI.resolve(RecordingSink);
      Perf.refreshSinks();
    });

    beforeEach(() => {
      sink.metrics.length = 0;
    });

    afterEach(() => {
      Perf.Enabled = true;
    });

    after(() => {
      DI.uncache(RecordingSink);
      DI.unregister(PerfSink, RecordingSink);
      Perf.refreshSinks();
    });

    for (const [credentials, strategy] of [
      [TOKEN, 'token'],
      [PASSWORD, 'local'],
    ] as const) {
      it(`emits one span labelled with the strategy and one throttle timing for a ${credentials.kind} success`, async () => {
        assert.strictEqual((await authenticate(credentials)).status, 'success');

        const spans = sink.named(AUTHENTICATE);
        assert.deepStrictEqual(spans.map((m) => [m.kind, m.labels, typeof m.durationMs]), [['span', { strategy }, 'number']]);

        const timings = sink.named(THROTTLE);
        assert.deepStrictEqual(timings.map((m) => m.kind), ['value']);
        assert.ok(timings[0].value! >= 0);
      });
    }

    it('still emits the span for a refused credential', async () => {
      assert.strictEqual((await authenticate(WRONG_TOKEN)).status, 'failure');
      assert.deepStrictEqual(sink.named(AUTHENTICATE).map((m) => m.labels), [{ strategy: 'token' }]);
    });

    it('labels a call no strategy takes with none, and times no throttle', async () => {
      assert.strictEqual((await authenticate({ kind: 'unheard-of' })).status, 'failure');
      assert.deepStrictEqual(sink.named(AUTHENTICATE).map((m) => m.labels), [{ strategy: 'none' }]);
      assert.deepStrictEqual(sink.named(THROTTLE), []);
    });

    it('emits nothing when Perf is disabled', async () => {
      Perf.Enabled = false;
      assert.strictEqual((await authenticate(TOKEN)).status, 'success');
      assert.deepStrictEqual(sink.metrics, []);
    });
  });

  describe('trace spans', () => {
    let spans: InMemorySpans;

    beforeEach(() => {
      spans = useInMemorySpans();
    });

    afterEach(() => spans.detach());

    it('records one span with the strategy, the status and the principal id', async () => {
      assert.strictEqual((await authenticate(TOKEN)).status, 'success');

      const found = spans.byName(AUTHENTICATE);
      assert.deepStrictEqual(
        found.map(({ attributes: a }) => [a['spina.authn.strategy'], a['spina.authn.status'], a['spina.principal.id']]),
        [['token', 'success', `user:${owner.id}`]],
      );
    });

    it('records a refused credential with its reason and no ERROR status', async () => {
      assert.strictEqual((await authenticate(WRONG_TOKEN)).status, 'failure');

      const [span] = spans.byName(AUTHENTICATE);
      assert.strictEqual(span.attributes['spina.authn.status'], 'failure');
      assert.strictEqual(span.attributes['spina.authn.reason'], 'invalid_credentials');
      assert.strictEqual(span.attributes['spina.principal.id'], undefined);
      assert.strictEqual(span.status.code, SpanStatusCode.UNSET);
    });
  });
});
