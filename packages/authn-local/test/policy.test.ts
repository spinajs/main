import 'mocha';
import { expect } from 'chai';
import { DI, Injectable } from '@spinajs/di';
import { InvalidOperation, InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';
import { PASSWORD_HARD_CAP } from '@spinajs/authn/contracts';
import { bindConfigurationContainer } from '@spinajs/configuration';
import { disposeTestApps } from '@spinajs/testing';

import { codePointLength, isLoginLength, LocalPasswordPolicy, PasswordBlocklist } from '../src/policy.js';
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

async function failure(f: () => unknown): Promise<unknown> {
  try {
    await f();
  } catch (e) {
    return e;
  }
  return undefined;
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
      expect(await failure(() => policy({ rule: { type: 'string', pattern: '(' } }))).to.be.instanceOf(InvalidOption);
      expect(await failure(() => policy({ rule: { type: 'no-such-type' } }))).to.be.instanceOf(InvalidOption);
    });

    it('compiles the rule once', async () => {
      const p = await policy({ rule: DIGIT_RULE });
      const compiled = (p as unknown as { settings: { rule: unknown } }).settings.rule;
      await p.check('abcdefgh');
      await p.check('abcdefg1');
      expect((p as unknown as { settings: { rule: unknown } }).settings.rule).to.equal(compiled);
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
      let ruleCalls = 0;
      const p = await policyWithList(['x'.repeat(PASSWORD_HARD_CAP), 'x'.repeat(PASSWORD_HARD_CAP + 1)], { rule: DIGIT_RULE });
      const rule = (p as unknown as { settings: { rule: (x: string) => boolean } }).settings.rule;
      (p as unknown as { settings: { rule: (x: string) => boolean } }).settings.rule = (x: string) => {
        ruleCalls++;
        return rule(x);
      };

      expect(await p.check('x'.repeat(PASSWORD_HARD_CAP + 1))).to.deep.equal(['too_long']);
      expect(await p.check('😀'.repeat(PASSWORD_HARD_CAP + 1))).to.deep.equal(['too_long']);
      expect(ruleCalls).to.equal(0);
      expect(ListBlocklist.calls).to.equal(0);

      expect(await p.check('x'.repeat(PASSWORD_HARD_CAP))).to.deep.equal(['too_long', 'rule', 'blocklisted']);
      expect(ruleCalls).to.equal(1);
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
        const error = await failure(() => p.generate());
        expect(error).to.be.instanceOf(UnexpectedServerError);
        expect((error as Error).message).to.contain('outside');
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
      const error = await failure(() => p.generate());
      expect(error).to.be.instanceOf(UnexpectedServerError);
      expect((error as Error).message).to.contain('attempts');
    });
  });

  describe('the blocklist by name', () => {
    it('one that the app registers in its own container is found', async () => {
      class AppBlocklist extends PasswordBlocklist {
        public async isBlocked(password: string): Promise<boolean> {
          return password === 'Blocked-123';
        }
      }
      const { app } = await localApp({ policy: { blocklist: AppBlocklist.name } }, (c) => c.register(AppBlocklist).as(PasswordBlocklist));
      const p = await app.resolve(LocalPasswordPolicy);
      expect(await p.check('Blocked-123')).to.deep.equal(['blocklisted']);
      expect(await p.check('Allowed-123')).to.deep.equal([]);
    });

    it('a policy that the container did not build refuses to check without the blocklist that is named', async () => {
      const { app } = await localApp({ policy: { blocklist: ListBlocklist.name } });
      const error = await failure(() => bindConfigurationContainer(new LocalPasswordPolicy(), app.container).check('Password-123'));
      expect(error).to.be.instanceOf(InvalidOperation);
      expect((error as Error).message).to.contain(`authn.local.policy.blocklist names ${ListBlocklist.name}`);
    });

    it('an unknown name fails when the policy is resolved, also with no PasswordBlocklist registered at all', async () => {
      expect(await failure(() => policy({ blocklist: 'NoSuchBlocklist' }))).to.be.instanceOf(InvalidOption);

      DI.unregister(ListBlocklist);
      try {
        const error = await failure(() => policy({ blocklist: ListBlocklist.name }));
        expect(error).to.be.instanceOf(InvalidOption);
        expect((error as Error).message).to.contain('no PasswordBlocklist is registered under that name');
      } finally {
        DI.register(ListBlocklist).as(PasswordBlocklist);
      }
    });
  });
});
