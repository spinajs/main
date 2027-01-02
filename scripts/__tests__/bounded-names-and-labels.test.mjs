import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/bounded-names-and-labels.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

const grows = (part) => [{ messageId: 'grows', data: { part } }];
const errorText = [{ messageId: 'errorText' }];

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('bounded-names-and-labels', rule, {
  valid: [
    'Perf.flushScope(storage.perf, { labels: { method: req.method, route: req.route?.path, status: res.statusCode } });',
    "Perf.measure('orm.query', run, { labels: { driver }, fields: { sql, bindings } });",
    "Perf.count(hit ? 'authz.cache.l1.hit' : 'authz.cache.miss');",
    "withSpan('invoice.build', { attributes: { 'invoice.id': invoice.id } }, work);",
    'withSpan(`policy ${name}`, {}, work);',
    'counter.inc({ name: run.Schedule, status: info.status });',
    "counter.inc({ caller: user ? 'known' : 'anonymous' });",
    'await User.update().set({ id, email });',
    "span.setStatus({ code: SpanStatusCode.ERROR, message: 'connection closed before the response was sent' });",
    'markSpanErrorType(span, err);',
  ],
  invalid: [
    // PerfRollup.ts as first written (b06cd8386f)
    { code: 'Perf.flushScope(storage.perf, { labels: { method: req.method, route: req.route?.path ?? req.originalUrl } });', errors: grows('req.originalUrl') },
    { code: 'Perf.measure(`invoice.${invoice.id}`, work);', errors: grows('invoice.id') },
    { code: "Perf.count('login.failed', 1, { email: String(body.email) });", errors: grows('body.email') },
    { code: 'withSpan(`load ${userId}`, {}, work);', errors: grows('userId') },
    { code: 'requests.inc({ route: req.path });', errors: grows('req.path') },
    { code: 'size.set({ tenant }, 3);', errors: grows('tenant') },
    { code: 'failures.inc({ reason: err.message });', errors: grows('err.message') },
    { code: 'failures.inc({ reason: errorMessage(err) });', errors: grows('errorMessage(err)') },
    { code: "metrics.defineMetrics('shop', [{ name: `orders_${tenant}`, type: 'counter' }]);", errors: grows('tenant') },
    { code: "const DEF = { name: 'orders_total', labelNames: ['channel', 'user_id'] };", errors: grows('user_id') },
    // longSpanRegistry.ts before #850
    { code: 'span?.recordException(err);', errors: errorText },
    { code: 'span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });', errors: errorText },
    { code: "span.setAttribute('reason', errorMessage(err));", errors: errorText },
  ],
});
