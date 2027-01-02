import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-unchecked-client-address.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-unchecked-client-address', rule, {
  valid: [
    'const origin = requestOrigin(req, requestProxyTrust(req)); const ip = req.storage.realIp;',
    // RateLimit.ts: RealIp may not have run
    "const ip = storage?.realIp ?? req.socket?.remoteAddress ?? 'unknown';",
    'const ip = storage.realIp ?? trustedClientAddress(req.socket?.remoteAddress, undefined, NO_PROXY);',
    // Cors.ts: a header name to refuse, not a value read
    'const PROXY_HEADER = /^(forwarded|x-forwarded-[a-z0-9-]*)$/i;',
    'const name = url.hostname;',
  ],
  invalid: [
    { code: "const f = { peer: socket.remoteAddress, proto: req.get('x-forwarded-proto') };", errors: [{ messageId: 'unchecked' }, { messageId: 'unchecked' }] },
    { code: 'const check = { hostname: req.hostname };', errors: [{ messageId: 'unchecked' }] },
    { code: "class A { @Get() begin(@Header('X-Forwarded-Host', HOST) host?: string) {} }", errors: [{ messageId: 'unchecked' }] },
    { code: "const ip = req.socket.remoteAddress ?? 'unknown';", errors: [{ messageId: 'unchecked' }] },
  ],
});
