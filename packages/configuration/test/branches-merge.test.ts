import 'mocha';
import { expect } from 'chai';
import { ConfigVar, isBranchName } from '@spinajs/configuration-common';

import { branchedValue, flattenBranch, reservedKeyIn, splitValues, stackValues, valuesUnder, type ValueTree } from '../src/branches.js';
import { InvalidConfiguration } from '../src/exception.js';

const copy = (node: unknown): object => (typeof node === 'object' && node !== null ? (Array.isArray(node) ? [...node] : { ...node }) : {});

describe('configuration branch helpers', () => {
  it('accepts lower-case <kind>:<id> branch names only', () => {
    expect(['tenant:acme', 'region:eu-1', 'org:a_b'].every(isBranchName)).to.equal(true);
    expect(['Tenant:acme', 'TENANT:ACME', 'tenant', ':acme', 'tenant:', 'tenant:a.b', `tenant:${'a'.repeat(65)}`, `${'k'.repeat(33)}:a`, 1, undefined].some(isBranchName)).to.equal(false);
    expect(isBranchName(`${'k'.repeat(32)}:${'a'.repeat(64)}`)).to.equal(true);
  });

  it('flattens a branch tree to values by dotted path; an array, a class instance and null are one value', () => {
    class Smtp {
      public port = 25;
    }
    const smtp = new Smtp();
    const flat = flattenBranch({ mail: { from: 'a@b.test', smtp, cc: null }, limits: { hosts: ['x.test'] } });

    expect([...flat]).to.deep.equal([
      ['mail.from', 'a@b.test'],
      ['mail.smtp', smtp],
      ['mail.cc', null],
      ['limits.hosts', ['x.test']],
    ]);
  });

  // CB-D12: a branch file has the shape of a shared file, where a key with a dot is a key, never a path.
  it('keeps an object that holds a key with a dot as one value, and refuses such a key at the root of a branch', () => {
    const flat = flattenBranch({ limits: { __file__: ['x.json'], hosts: { 'acme.test': 5 }, exports: 7 }, mime: { '.png': 'image/png' } });

    expect([...flat]).to.deep.equal([
      ['limits.hosts', { 'acme.test': 5 }],
      ['limits.exports', 7],
      ['mime', { '.png': 'image/png' }],
    ]);
    expect(() => flattenBranch({ 'intl.locale': 'pl' })).to.throw(InvalidConfiguration, 'intl.locale');
    expect(() => flattenBranch('hello@acme.test')).to.throw(InvalidConfiguration);
  });

  // CB-D6b: fs-path:// answers null until the fs service is up, which is after the configuration resolved.
  it('keeps a protocol value that is not ready as the lazy value, which every read resolves', () => {
    let dir: string | null = null;
    const lazy = new ConfigVar(() => dir);
    const flat = flattenBranch({ uploads: { dir: lazy } });
    const split = splitValues(flat);
    const config = { uploads: { dir: '/shared', max: 5 } };

    expect(flat.get('uploads.dir')).to.equal(lazy);
    expect(branchedValue(config, ['uploads', 'dir'], split, copy)).to.deep.equal({ value: null, unready: true });
    expect(branchedValue(config, ['uploads'], split, copy)).to.deep.equal({ value: { dir: null, max: 5 } });

    dir = '/acme';

    expect(branchedValue(config, ['uploads', 'dir'], split, copy)).to.deep.equal({ value: '/acme' });
    expect(branchedValue(config, ['uploads'], split, copy)).to.deep.equal({ value: { dir: '/acme', max: 5 } });
  });

  it('picks the values at or below one root', () => {
    const values = new Map<string, unknown>([['mail.from', 'a@b.test'], ['mailer', 1], ['mail', {}], ['limits.exports', 2]]);

    expect([...valuesUnder(values, 'mail')]).to.deep.equal([['mail.from', 'a@b.test'], ['mail', {}]]);
  });

  it('skips the __file__ tag and reads a ConfigVar once', () => {
    let reads = 0;
    const secret = new ConfigVar(() => {
      reads += 1;
      return 's3cret';
    });

    const flat = flattenBranch({ __file__: ['x.json'], mail: { __file__: ['x.json'], password: secret } });

    expect([...flat]).to.deep.equal([['mail.password', 's3cret']]);
    expect(reads).to.equal(1);
  });

  it('finds a reserved key at any depth, in objects and arrays', () => {
    expect(reservedKeyIn({ a: [{ b: JSON.parse('{"__proto__": {"x": 1}}') as unknown }] })).to.equal('__proto__');
    expect(reservedKeyIn({ a: { constructor: { prototype: 1 } } })).to.equal('constructor');
    expect(reservedKeyIn({ a: { b: [1, 'c'] } })).to.equal(undefined);
  });

  it('stacks layers: a stronger path hides weaker paths at or below it, a weaker parent stays beside a stronger child', () => {
    const weak = new Map<string, unknown>([
      ['mail', { from: 'weak@x.test', retries: 1 }],
      ['limits.hosts', ['weak.test']],
      ['limits.exports', 5],
    ]);
    const strong = new Map<string, unknown>([
      ['mail.from', 'strong@x.test'],
      ['limits', { uploads: 9 }],
    ]);

    expect([...(stackValues([weak, strong]) ?? [])]).to.deep.equal([
      ['mail', { from: 'weak@x.test', retries: 1 }],
      ['mail.from', 'strong@x.test'],
      ['limits', { uploads: 9 }],
    ]);
  });

  it('keeps both of two nested paths of one layer, and answers the one layer itself', () => {
    const one = new Map<string, unknown>([
      ['mail', { from: 'a@x.test' }],
      ['mail.from', 'b@x.test'],
    ]);

    expect(stackValues([new Map(), one])).to.equal(one);
    expect(stackValues([new Map(), new Map()])).to.equal(undefined);
  });

  it('splits the values of a root once: each path by its segments, each node with the values a read of it lays in, the shortest first', () => {
    const lazy = new ConfigVar(() => null);
    const tree = splitValues(
      new Map<string, unknown>([
        ['mail.smtp.host', 'smtp.test'],
        ['mail', { retries: 1 }],
        ['mail.from', lazy],
        ['mail.__proto__.polluted', true],
      ]),
    );
    const mail = tree.children?.get('mail');
    const paths = (node: ValueTree | undefined) => node?.below.map(({ path }) => path.join('.'));

    expect(mail?.own).to.deep.equal({ path: ['mail'], value: { retries: 1 } });
    expect(paths(mail)).to.deep.equal(['mail.from', 'mail.smtp.host']);
    expect(paths(mail?.children?.get('smtp'))).to.deep.equal(['mail.smtp.host']);
    expect(mail?.children?.get('smtp')?.children?.get('host')?.own).to.deep.equal({ path: ['mail', 'smtp', 'host'], value: 'smtp.test' });
    expect(mail?.children?.get('from')?.own?.value).to.equal(lazy);
    expect(mail?.children?.get('__proto__')?.children?.get('polluted')?.own?.value).to.equal(true);
    expect(paths(mail?.children?.get('__proto__'))).to.deep.equal([]);
    expect(paths(tree)).to.deep.equal(['mail', 'mail.from', 'mail.smtp.host']);
  });

  it('answers the most specific value at or above the read and lays values below it into a copy of the path only', () => {
    const smtp = { host: 'smtp.test' };
    const config = { mail: { from: 'shared@x.test', retries: 3, smtp }, limits: { hosts: ['a', 'b', 'c'] } };
    const values = splitValues(
      new Map<string, unknown>([
        ['mail.from', 'acme@x.test'],
        ['limits.hosts.1', 'B'],
      ]),
    );

    expect(branchedValue(config, ['mail', 'from'], values, copy)).to.deep.equal({ value: 'acme@x.test' });
    const mail = branchedValue(config, ['mail'], values, copy)?.value as { from: string; smtp: object };
    expect(mail).to.deep.equal({ from: 'acme@x.test', retries: 3, smtp });
    expect(mail.smtp).to.equal(smtp);
    expect(branchedValue(config, ['limits', 'hosts'], values, copy)).to.deep.equal({ value: ['a', 'B', 'c'] });
    expect(branchedValue(config, ['mail', 'retries'], values, copy)).to.equal(undefined);
    expect(config.mail.from).to.equal('shared@x.test');
    expect(config.limits.hosts).to.deep.equal(['a', 'b', 'c']);
  });
});
