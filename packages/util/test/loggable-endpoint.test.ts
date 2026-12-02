import 'mocha';
import { expect } from 'chai';

import { hasBrokenUserinfo, isHostName, loggableEndpoint, loggableHost, redactSecrets } from '../src/index.js';

describe('loggableEndpoint', () => {
  it('keeps the scheme, the host, the port and the path', () => {
    expect(loggableEndpoint('https://otel.highlight.io:4318/v1/traces')).to.eq('https://otel.highlight.io:4318/v1/traces');
    expect(loggableEndpoint('http://collector/otlp/v1/metrics')).to.eq('http://collector/otlp/v1/metrics');
  });

  it('leaves out the userinfo', () => {
    expect(loggableEndpoint('https://user:planted-secret@collector:4318/v1/traces')).to.eq('https://collector:4318/v1/traces');
    expect(loggableEndpoint('https://planted-secret@collector/v1/traces')).to.eq('https://collector/v1/traces');
  });

  it('leaves out the query and the fragment', () => {
    expect(loggableEndpoint('https://collector/v1/traces?token=planted-token&api_key=planted-key#planted-fragment')).to.eq('https://collector/v1/traces');
  });

  it('prints a placeholder, never the text, for a value that does not parse', () => {
    expect(loggableEndpoint('http://user:planted-secret@collector:99999/v1/traces')).to.eq('<not a URL>');
    expect(loggableEndpoint('planted-secret')).to.eq('<not a URL>');
    expect(loggableEndpoint('')).to.eq('<not a URL>');
  });

  it('keeps an IPv6 host in brackets', () => {
    expect(loggableEndpoint('http://user:planted-secret@[::1]:4318/v1/traces?token=planted-token')).to.eq('http://[::1]:4318/v1/traces');
  });

  it('masks a path segment that may be a token', () => {
    expect(loggableEndpoint('https://collector/ingest/0f8c2a4be1d94c3e9a7b5d6e8f901234/v1/traces')).to.eq('https://collector/ingest/***/v1/traces');
    expect(loggableEndpoint('https://collector/sk_live_plantedsecretvalue/v1/traces')).to.eq('https://collector/***/v1/traces');
    expect(loggableEndpoint('https://collector/key%3Dplanted/v1/traces')).to.eq('https://collector/***/v1/traces');
  });

  it('prints a Loki host without the credential in it', () => {
    expect(loggableEndpoint('http://loki-writer:planted-secret@loki:3100')).to.eq('http://loki:3100/');
    expect(loggableEndpoint('https://123456:glc_plantedGrafanaCloudKey0123456789@logs-prod-012.grafana.net')).to.eq('https://logs-prod-012.grafana.net/');
  });

  it('masks the opaque part of a URL that has no host', () => {
    expect(loggableEndpoint('mailto:planted-secret@collector')).to.eq('mailto://***');
    expect(loggableEndpoint('apikey:PLSHORT')).to.eq('apikey://***');
    expect(loggableEndpoint('data:PLDATASHORT')).to.eq('data://***');
  });
});

describe('hasBrokenUserinfo', () => {
  it('is false for a URL whose userinfo is percent-encoded', () => {
    expect(hasBrokenUserinfo(new URL('smtp://user:p%2Fa%3Fs%23s%40@smtp.example.invalid:587'))).to.eq(false);
    expect(hasBrokenUserinfo(new URL('amqp://broker.example.invalid/vhost?heartbeat=10'))).to.eq(false);
  });

  it('is true for a password with an unencoded / ? or #, which leaves an @ after the host', () => {
    // `new URL()` takes `user:1234` for host and port here; a password that does not read as a port throws instead
    for (const url of ['smtp://user:1234/pass@smtp.example.invalid', 'amqp://user:1234?pass@broker.example.invalid', 'amqp://user:1234#pass@broker.example.invalid']) {
      expect(hasBrokenUserinfo(new URL(url)), url).to.eq(true);
    }
  });

  it('is true for an unencoded @ in the query, which cannot be told apart from it', () => {
    expect(hasBrokenUserinfo(new URL('smtp://smtp.example.invalid/?name=client@example.invalid'))).to.eq(true);
  });
});

describe('isHostName', () => {
  it('accepts a name, localhost, a trailing dot, an internationalised name and IP literals', () => {
    for (const host of ['smtp.example.invalid', 'localhost', 'smtp.example.invalid.', 'żółw.example.invalid', '127.0.0.1', '::1', 'fe80::1%eth0', '2001:db8::1']) {
      expect(isHostName(host), host).to.eq(true);
    }
  });

  it('refuses userinfo, a scheme, a port, brackets, a path, a query, a fragment, whitespace and the empty string', () => {
    for (const host of ['user:password@smtp.example.invalid', 'user@smtp.example.invalid', 'smtp://smtp.example.invalid', 'smtp.example.invalid:587', '[::1]', 'smtp.example.invalid/x', 'host\\x', 'smtp.example.invalid?x', 'smtp.example.invalid#x', 'smtp example', ' smtp.example.invalid', '']) {
      expect(isHostName(host), host).to.eq(false);
    }
  });
});

describe('loggableHost', () => {
  it('prints the scheme, the host as written and the port', () => {
    expect(loggableHost('smtp', 'smtp.example.invalid', 587)).to.eq('smtp://smtp.example.invalid:587');
    expect(loggableHost('smtps', 'żółw.example.invalid')).to.eq('smtps://żółw.example.invalid');
    expect(loggableHost('amqp', '127.0.0.1', 5672)).to.eq('amqp://127.0.0.1:5672');
  });

  it('puts an IPv6 host in brackets', () => {
    expect(loggableHost('smtp', '::1', 25)).to.eq('smtp://[::1]:25');
  });

  it('never prints a host that is not a host name', () => {
    expect(loggableHost('smtp', 'user:planted-secret@smtp.example.invalid', 25)).to.eq('<not a host name>');
  });
});

describe('redactSecrets', () => {
  it('masks every secret as written and percent-encoded', () => {
    expect(redactSecrets('login planted-user, password p@ss/word or p%40ss%2Fword', ['planted-user', 'p@ss/word'])).to.eq('login ***, password *** or ***');
  });

  it('masks the longest secret first, so a login inside the password leaves nothing readable', () => {
    expect(redactSecrets('said admin-secret', ['admin', 'admin-secret'])).to.eq('said ***');
  });

  it('leaves a secret shorter than 4 characters, an empty one and an absent one alone', () => {
    expect(redactSecrets('user abc said', ['abc', '', undefined])).to.eq('user abc said');
  });

  it('uses the mask it is given', () => {
    expect(redactSecrets('token planted-token', ['planted-token'], '[redacted]')).to.eq('token [redacted]');
  });
});
