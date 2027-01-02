import 'mocha';
import { expect } from 'chai';
import { DI, Injectable } from '@spinajs/di';
import { InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';
import type { PasswordPolicyContext } from '@spinajs/authn/contracts';
import { disposeTestApps } from '@spinajs/testing';

import { codePointLength, isLoginLength, LocalPasswordPolicy, PASSWORD_HARD_CAP, PasswordBlocklist } from '../src/policy.js';
import { rejection } from './support/fakes.js';
import { localApp } from './support/local-app.js';

const DIGIT_RULE = { type: 'string', pattern: '[0-9]' };

/** The policy finds a blocklist by its class name, so the list is set on the class. */
@Injectable(PasswordBlocklist)
class ListBlocklist extends PasswordBlocklist {
  public static list: readonly string[] = [];
  public static calls = 0;
  public async isBlocked(password: string): Promise<boolean> {
    ListBlocklist.calls++;
    return ListBlocklist.list.includes(password);
  }
}

/** The policy of an app with these settings under `authn.local.policy` and `authn.local.generator`. */
async function policy({ generator, ...settings }: Record<string, unknown> = {}): Promise<LocalPasswordPolicy> {
  const { app } = await localApp({ policy: settings, ...(generator ? { generator } : {}) });
  return app.resolve(LocalPasswordPolicy);
}

function policyWithList(list: readonly string[], settings: Record<string, unknown> = {}): Promise<LocalPasswordPolicy> {
  ListBlocklist.list = list;
  ListBlocklist.calls = 0;
  return policy({ ...settings, blocklist: ListBlocklist.name });
}

/** Counts the runs of the length and rule check, and shows the compiled rule. */
class WatchedPolicy extends LocalPasswordPolicy {
  public checks = 0;
  public get rule() {
    return this.settings.rule;
  }
  protected checkSync(password: string) {
    this.checks++;
    return super.checkSync(password);
  }
}

describe('LocalPasswordPolicy', function () {
  this.timeout(30_000);
  afterEach(disposeTestApps);
  after(() => DI.unregister(ListBlocklist));

  describe('length (A04, SR-14)', () => {
    it('7 is too short, 8 and 128 pass, 129 is too long', async () => {
      const p = await policy();
      expect(await p.check('a'.repeat(7))).to.deep.equal(['too_short']);
      expect(await p.check('a'.repeat(8))).to.deep.equal([]);
      expect(await p.check('a'.repeat(128))).to.deep.equal([]);
      expect(await p.check('a'.repeat(129))).to.deep.equal(['too_long']);
    });

    it('counts code points: a 4-byte emoji counts as 1', async () => {
      const p = await policy();
      const emoji = '\u{1F600}';
      expect(emoji.length).to.equal(2);
      expect(codePointLength(emoji.repeat(8))).to.equal(8);
      expect(await p.check(emoji.repeat(7))).to.deep.equal(['too_short']);
      expect(await p.check(emoji.repeat(8))).to.deep.equal([]);
      expect(await p.check(emoji.repeat(128))).to.deep.equal([]);
      expect(await p.check(emoji.repeat(129))).to.deep.equal(['too_long']);
    });

    it('never trims: leading and trailing spaces count', async () => {
      const p = await policy({ minLength: 12, maxLength: 12 });
      expect(await p.check('  Abcdefg1  ')).to.deep.equal([]);
      expect(await p.check('Abcdefg1')).to.deep.equal(['too_short']);
      expect(await p.check('   Abcdefg1  ')).to.deep.equal(['too_long']);
    });

    it('never normalises: composed and decomposed forms are counted as given', async () => {
      const p = await policy({ minLength: 8, maxLength: 8 });
      expect(await p.check('é'.repeat(8))).to.deep.equal([]);
      expect(await p.check('é'.repeat(8))).to.deep.equal(['too_long']);
    });

    it('honours configured bounds inside 8–128', async () => {
      const p = await policy({ minLength: 10, maxLength: 20 });
      expect(await p.check('a'.repeat(9))).to.deep.equal(['too_short']);
      expect(await p.check('a'.repeat(10))).to.deep.equal([]);
      expect(await p.check('a'.repeat(21))).to.deep.equal(['too_long']);
    });
  });

  describe('login length (D5)', () => {
    it('is the fixed 8–128 in code points', () => {
      expect(isLoginLength('a'.repeat(7))).to.equal(false);
      expect(isLoginLength('a'.repeat(8))).to.equal(true);
      expect(isLoginLength('a'.repeat(128))).to.equal(true);
      expect(isLoginLength('a'.repeat(129))).to.equal(false);
      expect(isLoginLength('\u{1F600}'.repeat(128))).to.equal(true);
      expect(isLoginLength('  abcd  ')).to.equal(true);
    });
  });

  describe('rule', () => {
    it('refuses a password without a digit under { type: string, pattern: [0-9] }', async () => {
      const p = await policy({ rule: DIGIT_RULE });
      expect(await p.check('abcdefgh')).to.deep.equal(['rule']);
      expect(await p.check('abcdefg1')).to.deep.equal([]);
    });

    it('a rule that does not compile fails when the policy is resolved', async () => {
      for (const rule of [{ type: 'string', pattern: '(' }, { type: 'no-such-type' }]) {
        const error = await rejection(policy({ rule }));
        expect(error).to.be.instanceOf(InvalidOption);
        expect(error.message).to.contain('authn.local.policy.rule does not compile');
      }
    });

    it('compiles the rule once', async () => {
      const p = await (await localApp({ policy: { rule: DIGIT_RULE } })).app.resolve(WatchedPolicy);
      const compiled = p.rule;
      expect(compiled).to.be.a('function');
      await p.check('abcdefgh');
      await p.check('abcdefg1');
      expect(p.rule).to.equal(compiled);
    });
  });

  describe('policy()', () => {
    it('exposes minLength, maxLength, pattern and description', async () => {
      const p = await policy({ minLength: 10, maxLength: 64, rule: DIGIT_RULE, description: 'At least one digit' });
      expect(p.policy()).to.deep.equal({ minLength: 10, maxLength: 64, pattern: '[0-9]', description: 'At least one digit' });
    });

    it('leaves out pattern and description when there are none', async () => {
      expect((await policy()).policy()).to.deep.equal({ minLength: 8, maxLength: 128 });
      expect((await policy({ rule: { type: 'string', minLength: 3 } })).policy()).to.deep.equal({ minLength: 8, maxLength: 128 });
    });

    it('leaves out a blank description', async () => {
      expect((await policy({ description: '   ' })).policy()).to.deep.equal({ minLength: 8, maxLength: 128 });
    });
  });

  describe('blocklist', () => {
    it('refuses exactly its listed strings', async () => {
      const p = await policyWithList(['Password1', 'Qwerty123']);
      expect(await p.check('Password1')).to.deep.equal(['blocklisted']);
      expect(await p.check('Qwerty123')).to.deep.equal(['blocklisted']);
      expect(await p.check('Password2')).to.deep.equal([]);
      expect(await p.check('password1')).to.deep.equal([]);
      expect(await p.check(' Password1')).to.deep.equal([]);
    });

    it('without a hook nothing is blocklisted', async () => {
      const p = await policy();
      expect(await p.check('Password1')).to.deep.equal([]);
    });

    it('returns every violation together, in order', async () => {
      const p = await policyWithList(['abc', 'x'.repeat(129)], { rule: DIGIT_RULE });
      expect(await p.check('abc')).to.deep.equal(['too_short', 'rule', 'blocklisted']);
      expect(await p.check('x'.repeat(129))).to.deep.equal(['too_long', 'rule', 'blocklisted']);
    });
  });

  describe('hard cap', () => {
    it(`above ${PASSWORD_HARD_CAP} code points only too_long comes back, without the rule or the hook`, async () => {
      expect(PASSWORD_HARD_CAP).to.equal(1024);
      ListBlocklist.list = ['x'.repeat(PASSWORD_HARD_CAP), 'x'.repeat(PASSWORD_HARD_CAP + 1)];
      ListBlocklist.calls = 0;
      const p = await (await localApp({ policy: { rule: DIGIT_RULE, blocklist: ListBlocklist.name } })).app.resolve(WatchedPolicy);

      expect(await p.check('x'.repeat(PASSWORD_HARD_CAP + 1))).to.deep.equal(['too_long']);
      expect(await p.check('😀'.repeat(PASSWORD_HARD_CAP + 1))).to.deep.equal(['too_long']);
      expect(p.checks).to.equal(0);
      expect(ListBlocklist.calls).to.equal(0);

      expect(await p.check('x'.repeat(PASSWORD_HARD_CAP))).to.deep.equal(['too_long', 'rule', 'blocklisted']);
      expect(p.checks).to.equal(1);
      expect(ListBlocklist.calls).to.equal(1);
    });
  });

  describe('generate', () => {
    it('honours length and pool', async () => {
      const p = await policy({ generator: { length: 20, characters: ['ab', 'c'] } });
      for (let i = 0; i < 20; i++) {
        const pw = p.generate();
        expect(codePointLength(pw)).to.equal(20);
        expect(pw).to.match(/^[abc]{20}$/);
      }
    });

    it('draws whole code points from the pool', async () => {
      const p = await policy({ generator: { length: 10, characters: ['\u{1F600}\u{1F601}'] } });
      const pw = p.generate();
      expect(codePointLength(pw)).to.equal(10);
      expect([...pw].every((c) => c === '\u{1F600}' || c === '\u{1F601}')).to.equal(true);
    });

    it('defaults to 16 characters from letters and digits', async () => {
      const pw = (await policy()).generate();
      expect(pw).to.match(/^[A-Za-z0-9]{16}$/);
    });

    it('output passes check, including the rule', async () => {
      const p = await policy({ rule: { type: 'string', pattern: '^(?=.*[0-9])(?=.*[a-z])(?=.*[A-Z])' } });
      for (let i = 0; i < 20; i++) {
        expect(await p.check(p.generate())).to.deep.equal([]);
      }
    });

    it('outputs differ', async () => {
      const p = await policy();
      const seen = new Set(Array.from({ length: 50 }, () => p.generate()));
      expect(seen.size).to.equal(50);
    });

    it('a length outside the policy bounds throws', async () => {
      for (const settings of [
        { generator: { length: 7, characters: ['abc'] } },
        { maxLength: 20, generator: { length: 21, characters: ['abc'] } },
      ]) {
        const p = await policy(settings);
        expect(() => p.generate()).to.throw(UnexpectedServerError, 'outside');
      }
    });

    it('counts a repeated pool character once', async () => {
      const p = await policy({ generator: { length: 100, characters: ['aaaaaaaaab'] } });
      let bs = 0;
      for (let i = 0; i < 10; i++) {
        bs += [...p.generate()].filter((c) => c === 'b').length;
      }
      // About 500 of 1000 with de-duplication, about 100 without.
      expect(bs).to.be.greaterThan(300);
    });

    it('a rule the pool cannot satisfy throws after the attempts', async () => {
      const p = await policy({ rule: DIGIT_RULE, generator: { length: 16, characters: ['abc'] } });
      expect(() => p.generate()).to.throw(UnexpectedServerError, 'attempts');
    });
  });

  describe('the blocklist by name', () => {
    it('one that failed to resolve is retried on the next check', async () => {
      class FlakyPolicy extends LocalPasswordPolicy {
        public attempts = 0;
        protected createBlocklist(type: Parameters<LocalPasswordPolicy['createBlocklist']>[0]) {
          if (++this.attempts === 1) {
            return Promise.reject(new Error('blocklist backend is down'));
          }
          return super.createBlocklist(type);
        }
      }

      ListBlocklist.list = ['Blocked-123'];
      const p = await (await localApp({ policy: { blocklist: ListBlocklist.name } })).app.resolve(FlakyPolicy);
      expect((await rejection(p.check('Blocked-123'))).message).to.equal('blocklist backend is down');
      expect(await p.check('Blocked-123')).to.deep.equal(['blocklisted']);
      expect(p.attempts).to.equal(2);
    });

    it('an unknown name fails when the policy is resolved, also with no PasswordBlocklist registered at all', async () => {
      expect(await rejection(policy({ blocklist: 'NoSuchBlocklist' }))).to.be.instanceOf(InvalidOption);

      DI.unregister(ListBlocklist);
      try {
        const error = await rejection(policy({ blocklist: ListBlocklist.name }));
        expect(error).to.be.instanceOf(InvalidOption);
        expect(error.message).to.contain('is not registered as a PasswordBlocklist');
      } finally {
        DI.register(ListBlocklist).as(PasswordBlocklist);
      }
    });
  });

  describe('similarity to an identifier', () => {
    const CTX: PasswordPolicyContext = { login: 'margaret', email: 'maggie.smith@example.com' };

    it('refuses a password equal to the login', async () => {
      expect(await (await policy()).check('margaret', CTX)).to.deep.equal(['similar_to_identifier']);
    });

    it('refuses a password that contains the login, ignoring case', async () => {
      expect(await (await policy()).check('My-MARGARET-2024', CTX)).to.deep.equal(['similar_to_identifier']);
    });

    it('refuses a password that contains the local part of the email', async () => {
      expect(await (await policy()).check('xx-Maggie.Smith-99', CTX)).to.deep.equal(['similar_to_identifier']);
    });

    it('refuses a password within Levenshtein distance 2 of the login', async () => {
      expect(await (await policy()).check('margerat', CTX)).to.deep.equal(['similar_to_identifier']);
      expect(await (await policy()).check('margaret', { login: 'margarita' })).to.deep.equal(['similar_to_identifier']);
    });

    it('passes a password 3 edits away from the login', async () => {
      expect(await (await policy()).check('morgerat', CTX)).to.deep.equal([]);
    });

    it('treats the display name like the login', async () => {
      expect(await (await policy()).check('Hello-Margaret-1', { name: 'margaret' })).to.deep.equal(['similar_to_identifier']);
    });

    it('passes an unrelated password', async () => {
      expect(await (await policy()).check('Tulip-Harbour-81', CTX)).to.deep.equal([]);
    });

    it('skips the rule without a context', async () => {
      expect(await (await policy()).check('margaret')).to.deep.equal([]);
      expect(await (await policy()).check('margaret', {})).to.deep.equal([]);
    });

    it('does not match an identifier shorter than three characters inside a password', async () => {
      expect(await (await policy()).check('Totally-Fine-1', { login: 'al', email: 'to@example.com' })).to.deep.equal([]);
    });

    it('is off with similarity false', async () => {
      expect(await (await policy({ similarity: false })).check('margaret', CTX)).to.deep.equal([]);
    });

    it('reports the refusal after the length and rule violations', async () => {
      const p = await policy({ minLength: 12, rule: { type: 'string', pattern: '[0-9]' } });
      expect(await p.check('margaret', CTX)).to.deep.equal(['too_short', 'rule', 'similar_to_identifier']);
    });
  });
});
