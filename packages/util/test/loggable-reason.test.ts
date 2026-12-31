import 'mocha';
import { expect } from 'chai';

import { loggableReason } from '../src/index.js';

const ENDPOINT = 'http://pl4nteduser:p%40ss%3Apl4ntedpct@127.0.0.1:4318/ingest/0f8c2a4be1d94c3e9a7b5d6e8f901234/v1/traces?token=planted-token&weird=PLWEIRD&PLQBARE#PLFRAG';
const SAFE = 'http://127.0.0.1:4318/ingest/***/v1/traces';
const PLANTED = ['pl4nteduser', 'p%40ss', 'p@ss', 'pl4ntedpct', 'planted-token', 'PLWEIRD', 'PLQBARE', 'PLFRAG', '0f8c2a4be1d94c3e9a7b5d6e8f901234'];

function expectNonePlanted(reason: string): void {
  for (const planted of PLANTED) expect(reason).to.not.contain(planted);
}

describe('loggableReason', () => {
  it('is the error class and message', () => {
    expect(loggableReason(new URIError('URI malformed'), ENDPOINT)).to.eq('URIError: URI malformed');
  });

  it('names the code of an error without a message', () => {
    const refused = Object.assign(new AggregateError([new Error('connect ECONNREFUSED ::1:4318')]), { code: 'ECONNREFUSED' });
    expect(loggableReason(refused, ENDPOINT)).to.eq('AggregateError: ECONNREFUSED');
    expect(loggableReason(refused, '')).to.eq('AggregateError: ECONNREFUSED');
  });

  it('prints the endpoint the message repeats in its redacted form', () => {
    const reason = loggableReason(new Error(`Could not parse user-provided export URL: '${ENDPOINT}'`), ENDPOINT);
    expect(reason).to.eq(`Error: Could not parse user-provided export URL: '${SAFE}'`);
  });

  it('redacts the endpoint the message repeats normalized, percent-encoded or cut short', () => {
    const upper = ENDPOINT.replace('http://', 'HTTP://');
    const echoes: Array<[endpoint: string, echo: string]> = [
      [upper, new URL(upper).href],
      [ENDPOINT, encodeURIComponent(ENDPOINT)],
      [ENDPOINT, encodeURI(ENDPOINT)],
      [ENDPOINT, `${ENDPOINT.slice(0, 50)}...`],
      [ENDPOINT, ENDPOINT.slice(0, 20)],
    ];
    for (const [endpoint, echo] of echoes) {
      const reason = loggableReason(new Error(`refused ${echo} now`), endpoint);
      expectNonePlanted(reason);
      expect(reason).to.match(/^Error: refused .* now$/);
    }
  });

  it('masks a part of the endpoint the message names on its own', () => {
    for (const part of ['p@ss:pl4ntedpct', 'pl4nteduser', 'token=planted-token', 'PLWEIRD', 'PLQBARE', '#PLFRAG', '0f8c2a4be1d94c3e9a7b5d6e8f901234']) {
      const reason = loggableReason(new Error(`collector said ${part}`), ENDPOINT);
      expectNonePlanted(reason);
      expect(reason).to.contain('***');
    }
  });

  it('redacts an endpoint that does not parse, whole or cut short', () => {
    const endpoint = 'http://user:planted-secret@127.0.0.1:99999/v1/traces?token=planted-token';
    expect(loggableReason(new Error(`bad '${endpoint}'`), endpoint)).to.eq("Error: bad '<not a URL>'");
    expect(loggableReason(new Error(`bad '${endpoint.slice(0, 40)}'`), endpoint)).to.eq("Error: bad '<not a URL>'");
  });

  it('names a thrown value that is not an Error by its text, redacted', () => {
    expect(loggableReason(`down: ${ENDPOINT}`, ENDPOINT)).to.eq(`down: ${SAFE}`);
  });
});

describe('loggableReason - the userinfo of any URL the message quotes', () => {
  const reason = (text: string): string => loggableReason(new Error(text), ENDPOINT);

  const masked: Array<[form: string, text: string, expected: string]> = [
    ['a foreign https URL', 'fetch https://svc-user:svc-secret@auth.example.invalid/token failed', 'fetch https://***@auth.example.invalid/token failed'],
    ['userinfo without a password', 'GET https://svc-user@auth.example.invalid/x', 'GET https://***@auth.example.invalid/x'],
    ['percent-encoded userinfo', 'GET https://svc%40user:s%2Fecret@auth.example.invalid/x', 'GET https://***@auth.example.invalid/x'],
    ['two URLs in one message', 'from https://a-user:a-pass@one.example.invalid to wss://b-user:b-pass@two.example.invalid', 'from https://***@one.example.invalid to wss://***@two.example.invalid'],
    ['a URL inside JSON quotes', '{"url":"https://j-user:j-pass@json.example.invalid/p"}', '{"url":"https://***@json.example.invalid/p"}'],
    ['an amqps URL', 'amqps://x-user:x-pass@broker.example.invalid', 'amqps://***@broker.example.invalid'],
    ['a stomp URL', 'stomp://x-user:x-pass@broker.example.invalid', 'stomp://***@broker.example.invalid'],
    ['a wss URL', 'wss://x-user:x-pass@socket.example.invalid', 'wss://***@socket.example.invalid'],
    ['an smtp URL', 'smtp://x-user:x-pass@mail.example.invalid', 'smtp://***@mail.example.invalid'],
    ['a mongodb+srv URL', 'mongodb+srv://x-user:x-pass@cluster.example.invalid/db', 'mongodb+srv://***@cluster.example.invalid/db'],
    ['a redis URL with a password only', 'redis://:x-pass@cache.example.invalid:6379', 'redis://***@cache.example.invalid:6379'],
    ['an IPv6 host', 'connect amqp://v6-user:v6-pass@[::1]:5672 failed', 'connect amqp://***@[::1]:5672 failed'],
    ['an unencoded @ in the password', 'amqp://x-user:x@pass@broker.example.invalid', 'amqp://***@broker.example.invalid'],
    ['a URL glued to digits', 'id=42https://x-user:x-pass@auth.example.invalid', 'id=42https://***@auth.example.invalid'],
    ['an @ in a query (no userinfo; the query value is masked)', 'GET https://api.example.invalid/x?mail=a@b.example.invalid failed', 'GET https://api.example.invalid/x?mail=*** failed'],
  ];

  for (const [form, text, expected] of masked) {
    it(`masks the userinfo of ${form}`, () => {
      expect(reason(text)).to.eq(`Error: ${expected}`);
    });
  }

  const unchanged: Array<[form: string, text: string]> = [
    ['an email address', 'mail to ops-team@example.invalid failed'],
    ['a mailto: address', 'mailto:ops-team@example.invalid'],
    ['an @ in a path', 'GET https://cdn.example.invalid/@scope/pkg failed'],
  ];

  for (const [form, text] of unchanged) {
    it(`leaves ${form} as it is`, () => {
      expect(reason(text)).to.eq(`Error: ${text}`);
    });
  }

  it('still prints the configured endpoint redacted as before', () => {
    expect(reason(`refused ${ENDPOINT} now`)).to.eq(`Error: refused ${SAFE} now`);
  });

  it('scans a long run of letters in linear time', () => {
    const started = Date.now();
    reason(`${'a'.repeat(100_000)} https://x-user:x-pass@auth.example.invalid`);
    expect(Date.now() - started).to.be.lessThan(1000);
  });
});

describe('loggableReason - the query and fragment of any URL the message quotes', () => {
  const reason = (text: string): string => loggableReason(new Error(text), ENDPOINT);

  const masked: Array<[form: string, text: string, expected: string]> = [
    ['a token in the query', 'POST https://idp/token?access_token=abc&x=1 failed', 'POST https://idp/token?access_token=***&x=*** failed'],
    ['a parameter without a value', 'GET https://idp.example.invalid/x?pl4ntedbare failed', 'GET https://idp.example.invalid/x?*** failed'],
    ['a parameter with an empty value', 'GET https://idp.example.invalid/x?c2VjcmV0a2V5MTIzNA= failed', 'GET https://idp.example.invalid/x?*** failed'],
    ['empty parameters between others','GET https://idp.example.invalid/x?a=1&&b=2', 'GET https://idp.example.invalid/x?a=***&&b=***'],
    ['a token in the fragment', 'redirect to https://app.example.invalid/cb#access_token=abc failed', 'redirect to https://app.example.invalid/cb#*** failed'],
    ['a query and a fragment', 'GET https://idp.example.invalid/cb?code=abc#state=xyz', 'GET https://idp.example.invalid/cb?code=***#***'],
    ['a URL with userinfo and a query', 'GET https://u-user:u-pass@idp.example.invalid/t?code=abc', 'GET https://***@idp.example.invalid/t?code=***'],
    ['a URL inside JSON quotes', '{"url":"https://idp.example.invalid/t?code=abc"}', '{"url":"https://idp.example.invalid/t?code=***"}'],
    ['a URL followed by punctuation', '(see https://idp.example.invalid/t?code=abc).', '(see https://idp.example.invalid/t?code=***).'],
    ['two URLs in one message', 'from https://one.example.invalid/?k=v1 to wss://two.example.invalid/s?k=v2', 'from https://one.example.invalid/?k=*** to wss://two.example.invalid/s?k=***'],
  ];

  for (const [form, text, expected] of masked) {
    it(`masks ${form}`, () => {
      expect(reason(text)).to.eq(`Error: ${expected}`);
    });
  }

  it('leaves a question mark that follows no URL as it is', () => {
    expect(reason('is the collector up? retry later')).to.eq('Error: is the collector up? retry later');
  });

  it('scans a run of URL starts in linear time', () => {
    const started = Date.now();
    reason(`${'a://'.repeat(50_000)}?code=abc`);
    reason(`https://idp.example.invalid/?${'.'.repeat(100_000)}x`);
    expect(Date.now() - started).to.be.lessThan(1000);
  });
});
