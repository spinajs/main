import { expect } from 'chai';
import { inspect } from 'node:util';
import { DateTime } from 'luxon';
import { InvalidArgument } from '@spinajs/exceptions';
import { encodeSessionData, decodeSessionData } from '../src/index.js';

describe('Session data codec (encodeSessionData / decodeSessionData)', () => {
  it('round-trips primitive value types (string, number, boolean, null)', () => {
    const data = new Map<string, unknown>([
      ['name', 'alice'],
      ['count', 7],
      ['flag', true],
      ['nothing', null],
    ]);

    const restored = decodeSessionData(encodeSessionData(data));

    expect(restored).to.be.instanceOf(Map);
    expect(restored.get('name')).to.equal('alice');
    expect(restored.get('count')).to.equal(7);
    expect(restored.get('flag')).to.equal(true);
    expect(restored.get('nothing')).to.equal(null);
  });

  it('round-trips a DateTime value as a DateTime (symmetric replacer/reviver — B5)', () => {
    const when = DateTime.fromISO('2026-03-04T05:06:07.000Z');
    const data = new Map<string, unknown>([['when', when]]);

    const restored = decodeSessionData(encodeSessionData(data));

    const got = restored.get('when');
    expect(DateTime.isDateTime(got), 'value should decode back to a DateTime').to.be.true;
    expect((got as DateTime).toMillis()).to.equal(when.toMillis());
  });

  it('round-trips nested Map and Set values', () => {
    const data = new Map<string, unknown>([
      ['roles', new Set(['admin', 'user'])],
      ['meta', new Map<string, unknown>([['k', 'v']])],
    ]);

    const restored = decodeSessionData(encodeSessionData(data));

    const roles = restored.get('roles') as Set<string>;
    const meta = restored.get('meta') as Map<string, unknown>;
    expect(roles).to.be.instanceOf(Set);
    expect([...roles].sort()).to.deep.equal(['admin', 'user']);
    expect(meta).to.be.instanceOf(Map);
    expect(meta.get('k')).to.equal('v');
  });

  it('round-trips a Date as a Date, from the JSON text and from a parsed json column', () => {
    const when = new Date('2026-03-04T05:06:07.089Z');
    const encoded = encodeSessionData(new Map<string, unknown>([['when', when], ['nested', { list: [when] }]]));

    for (const restored of [decodeSessionData(encoded), decodeSessionData(JSON.parse(encoded))]) {
      expect(restored.get('when')).to.be.instanceOf(Date);
      expect(restored.get('when')).to.deep.equal(when);
      expect(restored.get('nested')).to.deep.equal({ list: [when] });
    }
  });

  it('still loads a session stored before a Date was tagged: the value stays the ISO string', () => {
    const stored = '{"dataType":"Map","value":[["when","2026-03-04T05:06:07.089Z"]]}';

    expect(decodeSessionData(stored).get('when')).to.equal('2026-03-04T05:06:07.089Z');
    expect(decodeSessionData(JSON.parse(stored)).get('when')).to.equal('2026-03-04T05:06:07.089Z');
  });

  it('decodes an empty map', () => {
    const restored = decodeSessionData(encodeSessionData(new Map()));
    expect(restored).to.be.instanceOf(Map);
    expect(restored.size).to.equal(0);
  });

  // A MySQL `json` column comes back from mysql2 parsed.
  describe('an already-parsed payload', () => {
    // A literal `__proto__` OWN key. Built with `JSON.parse` rather than an
    // object literal on purpose: `{ __proto__: x }` in a literal sets the
    // prototype instead of creating a property, which is the exact confusion the
    // decoder's `defineProperty` guards against.
    function nested(): Record<string, unknown> {
      return JSON.parse('{"theme":"dark","__proto__":"polluted","deeper":{"n":1}}') as Record<string, unknown>;
    }

    function payload() {
      return new Map<string, unknown>([
        ['Recent', [new Map<string, unknown>([['id', 1]]), new Map<string, unknown>([['id', 2]])]],
        ['Profile', nested()],
        ['LastError', null],
        ['Seen', new Set([DateTime.fromISO('2026-03-04T05:06:07.000Z')])],
        ['Nothing', new Map()],
      ]);
    }

    it('decodes a parsed object to exactly the same session as the equivalent JSON text', () => {
      const encoded = encodeSessionData(payload());

      const fromText = decodeSessionData(encoded);
      const fromObject = decodeSessionData(JSON.parse(encoded));

      expect(fromObject).to.deep.equal(fromText);
    });

    it('rebuilds arrays of Maps, nested plain objects and nulls from the object form', () => {
      const restored = decodeSessionData(JSON.parse(encodeSessionData(payload())));

      const recent = restored.get('Recent') as Array<Map<string, unknown>>;
      expect(recent, 'array must stay an array').to.be.an('array');
      expect(recent.length).to.equal(2);
      expect(recent[0], 'tagged element must be revived to a Map').to.be.instanceOf(Map);
      expect(recent[0].get('id')).to.equal(1);
      expect(recent[1]).to.be.instanceOf(Map);
      expect(recent[1].get('id')).to.equal(2);

      const profile = restored.get('Profile') as Record<string, unknown>;
      expect(profile, 'untagged object must stay a plain object').to.not.be.instanceOf(Map);
      expect(profile.theme).to.equal('dark');
      expect((profile.deeper as Record<string, unknown>).n, 'recursion must reach the second level').to.equal(1);

      expect(restored.get('LastError'), 'null must survive as null').to.equal(null);
      expect(restored.has('LastError'), 'null must not drop the entry').to.equal(true);
    });

    it('installs a literal __proto__ key as an own property on both paths, never on the prototype', () => {
      const encoded = encodeSessionData(payload());

      const paths: Array<[string, Map<string, unknown>]> = [
        ['string path', decodeSessionData(encoded)],
        ['object path', decodeSessionData(JSON.parse(encoded))],
      ];

      for (const [label, restored] of paths) {
        const profile = restored.get('Profile') as Record<string, unknown>;

        expect(Object.prototype.hasOwnProperty.call(profile, '__proto__'), `${label}: __proto__ must be an OWN data property`).to.equal(true);
        expect(Object.getOwnPropertyDescriptor(profile, '__proto__')?.value, `${label}: own value must be the payload's`).to.equal('polluted');
        expect(Object.getPrototypeOf(profile), `${label}: the object's prototype must not have been replaced`).to.equal(Object.prototype);
      }
    });

    it('throws instead of returning an empty session when the payload is neither string nor object', () => {
      // An empty session has no facts, so the issuer would sign every user out and nothing would report it.
      expect(() => decodeSessionData(null)).to.throw(/expected a JSON string/);
      expect(() => decodeSessionData(undefined)).to.throw(/expected a JSON string/);
      expect(() => decodeSessionData(42)).to.throw(/expected a JSON string/);
      expect(() => decodeSessionData(true)).to.throw(/expected a JSON string/);
    });

    it('throws for JSON that is no stored session, as text and parsed, without naming its content', () => {
      for (const text of ['[]', '{}', '"secret"', 'null', '7', '["secret"]', '{"role":"secret"}', '{"dataType":"Set","value":["secret"]}']) {
        const parsed: unknown = JSON.parse(text);
        for (const data of typeof parsed === 'object' && parsed !== null ? [text, parsed] : [text]) {
          expect(() => decodeSessionData(data), text)
            .to.throw(InvalidArgument, /not a stored session/)
            .with.property('message')
            .that.does.not.contain('secret');
        }
      }
    });

    it('throws the same error for text that is no JSON and for a damaged tag, and keeps the original out of it', () => {
      const damagedTag = '{"dataType":"Map","value":["secret"]}';
      for (const data of ['secret', '{"secret"', '', damagedTag, JSON.parse(damagedTag)]) {
        let err: unknown;
        try {
          decodeSessionData(data);
        } catch (e) {
          err = e;
        }
        expect(err, String(data)).to.be.instanceOf(InvalidArgument).with.property('message').that.contains('not a stored session');
        expect(inspect(err, { depth: null, showHidden: true }), String(data)).to.not.contain('secret');
      }
    });
  });
});
