import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { DI } from '@spinajs/di';
import { META_OPTION } from '@spinajs/cli';
import type { IOption } from '@spinajs/cli';
import { OrmException } from '@spinajs/orm';
import { InvalidArgument, InvalidOperation, InvalidOption, ResourceDuplicated, UnexpectedServerError } from '@spinajs/exceptions';
import { AuthnEventListener, IdentityStore, TokenService } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeIdentityStore, RecordingEventListener } from '@spinajs/authn-testing';
import { sha256 } from '@spinajs/util/crypto';
import { DateTime } from 'luxon';

import { AccessToken } from '../../src/models/AccessToken.js';
import { DbTokenService, TokenProfilePolicy, UsersTableTokenOwnerResolver } from '../../src/service/index.js';
import { CreateToken } from '../../src/cli/CreateToken.js';
import { DeleteToken } from '../../src/cli/DeleteToken.js';
import { DeleteExpiredTokens } from '../../src/cli/DeleteExpiredTokens.js';
import { connection, insertUserRow, logged, useTokenApp } from './app.js';
import { AllowedProfiles, DAY, MINUTE, NOW, ctx, mint, tokenRow } from './fixtures.js';

const TABLE = 'rbac_access_tokens';
const PLAINTEXT = /spt_[A-Za-z0-9_-]{43}/;

interface Output {
  /** Lines on stdout. */
  readonly out: string[];
  /** Messages of the log. */
  readonly logs: string[];
  /** The log entries with every field, as a JSON target writes them. */
  readonly entries: string;
  /** The error the command failed with, whole, as the runner logs it. */
  readonly error?: Error;
  readonly all: string;
}

/** Collects what a user or a log target sees of a command. */
async function run(command: () => Promise<void>): Promise<Output> {
  const earlier = logged().length;
  let printed = '';
  const stdout = sinon.stub(process.stdout, 'write').callsFake((chunk) => {
    printed += String(chunk);
    return true;
  });
  const error = await command()
    .then(
      () => undefined,
      (e: unknown) => e as Error,
    )
    .finally(() => stdout.restore());

  const out = printed.split('\n').filter((line) => line !== '');
  const variables = logged()
    .slice(earlier)
    .map((entry) => entry.Variables);
  const entries = inspect(variables, { depth: null, maxArrayLength: null });
  return { out, logs: variables.map((v) => v.message), entries, error, all: [...out, entries, inspect(error, { depth: null })].join('\n') };
}

describe('token cli commands', function () {
  this.timeout(15000);

  let sink: RecordingEventListener;
  let profiles: AllowedProfiles;
  const app = useTokenApp();

  beforeEach(async () => {
    await connection().del().from(TABLE).where(true);
    sink = new RecordingEventListener();
    profiles = new AllowedProfiles();
    DI.register(FakeIdentityStore).as(IdentityStore);
    DI.register(() => profiles).as(TokenProfilePolicy);
    DI.register(() => sink).as(AuthnEventListener);
  });

  afterEach(() => sinon.restore());

  async function owner(): Promise<{ ref: IdentityRef; rowId: number }> {
    const uuid = randomUUID();
    return { ref: { type: 'user', id: uuid }, rowId: await insertUserRow(uuid) };
  }

  const service = () => DI.resolve(TokenService);
  const minted = async (o: IdentityRef) => mint(await service(), o, {}, ctx(new Date()));
  const rows = () => AccessToken.all();

  /** A row written straight through the model, bypassing TokenService's checks. */
  async function stored(rowId: number, name: string, fields: Partial<AccessToken>): Promise<AccessToken> {
    const t = new AccessToken({ Name: name, Token: sha256(randomUUID()), Roles: [], Kind: 'pat', CreatedAt: DateTime.now(), user_id: rowId, ...fields });
    await t.insert();
    return t;
  }

  describe('authn:token-create', () => {
    /** commander fills in the default kind. */
    const create = (ownerUuid: string, options: Record<string, unknown>) => run(async () => (await DI.resolve(CreateToken)).execute(ownerUuid, { kind: 'pat', ...options } as never));

    async function refusedWith(ownerUuid: string, options: Record<string, unknown>, code: string): Promise<void> {
      const output = await create(ownerUuid, options);
      const label = JSON.stringify(options);
      expect(output.error?.message, label).to.include(`Token not created: ${code}`);
      expect(output.all, label).to.not.match(PLAINTEXT);
      expect(await rows(), `${label}: nothing stored`).to.have.length(0);
    }

    it('writes the id, the expiry and the plaintext once to stdout, never to the logger, and never the hash', async () => {
      const a = await owner();
      const expires = DateTime.now().plus({ days: 2 }).toUTC().toISO();

      const { out, logs, entries } = await create(a.ref.id, { name: 'ci', roles: 'user, editor', expires });

      const [token] = await rows();
      expect(token.Name).to.equal('ci');
      expect(token.Kind).to.equal('pat');
      expect(token.Roles).to.deep.equal(['user', 'editor']);
      expect(token.user_id).to.equal(a.rowId);

      expect(out).to.have.length(3);
      const [created, warning, plaintext] = out;
      expect(created).to.include(token.Uuid).and.to.include(token.ExpiresAt!.toUTC().toISO());
      expect(warning).to.match(/copy the token now, it will not be shown again/i);
      expect(sha256(plaintext)).to.equal(token.Token);

      expect(entries).to.not.match(PLAINTEXT);
      expect(logs).to.include(`Token ${token.Uuid} created for user ${a.ref.id}`);
      // The query log of the ORM has the bindings of each statement in a field, by design.
      const ownEntries = logged().filter(({ Variables }) => !Variables.logger.startsWith('orm-driver'));
      expect(inspect([out, ownEntries], { depth: null })).to.not.include(token.Token);
    });

    it('prints neither the hash nor the plaintext when storing the token fails', async () => {
      const a = await owner();
      // As orm-sqlite and mysql word a failed insert: the query bindings, or the duplicate value, in the message.
      const failures: Array<[(t: AccessToken) => Error, string]> = [
        [(t) => new OrmException(`Failed to execute query: INSERT INTO rbac_access_tokens, bindings: ${t.Token},${t.Name}`), 'OrmException'],
        [(t) => Object.assign(new Error(`Duplicate entry '${t.Token}' for key 'Token'`), { code: 'ER_DUP_ENTRY' }), 'Error (ER_DUP_ENTRY)'],
      ];

      for (const [failure, shown] of failures) {
        let hash = '';
        const insert = sinon.stub(AccessToken.prototype, 'insert').callsFake(function (this: AccessToken) {
          hash = this.Token;
          return Promise.reject(failure(this));
        });

        const { all, error } = await create(a.ref.id, { name: 'unstored' });
        insert.restore();

        expect(hash, 'the insert ran').to.not.equal('');
        expect(all).to.not.include(hash).and.to.not.match(PLAINTEXT);
        expect(error?.message).to.equal(`Token not created: ${shown}`);
      }
      expect(await rows()).to.have.length(0);
    });

    it("fails with the message of the service's own exceptions and only the class of any other error", async () => {
      const a = await owner();
      const own = [new InvalidArgument('own argument'), new InvalidOption('own option'), new InvalidOperation('own operation'), new UnexpectedServerError('own fault')];
      const foreign = [new Error('plain secret'), new OrmException('orm secret'), new ResourceDuplicated('duplicate secret')];

      for (const err of [...own, ...foreign]) {
        const stub = sinon.stub(DbTokenService.prototype, 'create').rejects(err);
        const { all, error } = await create(a.ref.id, { name: 'thrown' });
        stub.restore();

        expect(error?.message).to.equal(`Token not created: ${own.includes(err) ? err.message : err.constructor.name}`);
        expect(all.includes(err.message), `${err.constructor.name}: ${all}`).to.equal(own.includes(err));
      }
    });

    it('honours --expires', async () => {
      const a = await owner();
      const iso = DateTime.now().plus({ days: 1 }).toISO();

      await create(a.ref.id, { name: 'expiring', roles: 'user', expires: iso });

      const [token] = await rows();
      expect(token.ExpiresAt!.toMillis()).to.equal(DateTime.fromISO(iso).toMillis());
    });

    it('applies authn.token.defaultTtlDays from now when --expires is not given', async () => {
      const a = await owner();

      for (const [days, label] of [
        [undefined, 'shipped default of 30 days'],
        [7, 'configured 7 days'],
      ] as const) {
        await connection().del().from(TABLE).where(true);
        if (days !== undefined) {
          app().config.set(['authn', 'token', 'defaultTtlDays'], days);
        }
        const before = Date.now();
        await create(a.ref.id, { name: 'default ttl', roles: 'user' });
        const after = Date.now();

        const [token] = await rows();
        expect(token, label).to.not.equal(undefined);
        const expiresAt = token.ExpiresAt!.toMillis();
        expect(expiresAt, label).to.be.within(before + (days ?? 30) * DAY, after + (days ?? 30) * DAY);
      }
    });

    it('refuses an unparseable --expires without creating anything', async () => {
      const a = await owner();
      await refusedWith(a.ref.id, { name: 'bad date', roles: 'user', expires: 'not-a-date' }, 'invalid_expiry');
    });

    it('refuses an empty --expires instead of applying the default', async () => {
      const a = await owner();
      await refusedWith(a.ref.id, { name: 'empty date', roles: 'user', expires: '' }, 'invalid_expiry');
    });

    it('prints the service refusal for an expiry in the past or beyond authn.token.maxTtlDays', async () => {
      const a = await owner();
      await refusedWith(a.ref.id, { name: 'past', expires: DateTime.now().minus({ minutes: 1 }).toISO() }, 'invalid_expiry');
      await refusedWith(a.ref.id, { name: 'too long', expires: DateTime.now().plus({ days: 91 }).toISO() }, 'invalid_expiry');
    });

    it('refuses a default TTL above authn.token.maxTtlDays', async () => {
      const a = await owner();
      app().config.set(['authn', 'token', 'defaultTtlDays'], 365);
      await refusedWith(a.ref.id, { name: 'default too long' }, 'invalid_expiry');
    });

    it('mints pat by default and service on request', async () => {
      const a = await owner();

      await create(a.ref.id, { name: 'personal' });
      await create(a.ref.id, { name: 'machine', kind: 'service' });

      const byName = Object.fromEntries((await rows()).map((t) => [t.Name, t.Kind]));
      expect(byName).to.deep.equal({ personal: 'pat', machine: 'service' });
    });

    it('never mints an agent token or an unknown kind', async () => {
      const kind = (Reflect.getMetadata(META_OPTION, CreateToken) as IOption[]).find((o) => o.flags.includes('--kind'));
      expect(kind?.choices, 'what commander lets through').to.deep.equal(['pat', 'service']);
      const a = await owner();
      await refusedWith(a.ref.id, { name: 'agent', kind: 'agent' }, 'invalid_scope');
      await refusedWith(a.ref.id, { name: 'root', kind: 'root' }, 'invalid_scope');
    });

    it('stores no role ceiling without --roles and refuses a --roles that names no role', async () => {
      const a = await owner();

      await create(a.ref.id, { name: 'no ceiling' });
      const [token] = await rows();
      const record = (await (await service()).list(a.ref)).find((r) => r.id === token.Uuid)!;
      expect(record.roles).to.equal(undefined);

      await connection().del().from(TABLE).where(true);
      await refusedWith(a.ref.id, { name: 'empty roles', roles: ' , ' }, 'invalid_scope');
    });

    describe('--profile', () => {
      it('is refused when the profile policy does not allow it', async () => {
        const a = await owner();
        await refusedWith(a.ref.id, { name: 'pinned', profile: 'reports' }, 'invalid_scope');
      });

      it('pins the token when the profile policy allows it', async () => {
        profiles.allowed = ['reports'];
        const a = await owner();

        await create(a.ref.id, { name: 'pinned', profile: 'reports' });

        const [token] = await rows();
        expect(token.Profile).to.equal('reports');
      });
    });

    it('fails for an unknown owner and creates nothing', async () => {
      const output = await create(randomUUID(), { name: 'orphan' });
      expect(output.error?.message).to.match(/^Token not created: .*unknown/i);
      expect(await rows()).to.have.length(0);
    });

    it('fails for an empty name and creates nothing', async () => {
      const a = await owner();
      const output = await create(a.ref.id, { name: '   ' });
      expect(output.error?.message).to.match(/^Token not created: .*name/);
      expect(await rows()).to.have.length(0);
    });
  });

  describe('authn:token-delete', () => {
    const remove = (uuid: string) => run(async () => (await DI.resolve(DeleteToken)).execute(uuid));

    it('revokes the token whoever owns it and publishes token.revoke for the owner, with the cli as actor', async () => {
      const a = await owner();
      const t = await minted(a.ref);

      const before = Date.now();
      const { logs } = await remove(t.token.id);

      const revokedAt = (await tokenRow(t.token.id)).RevokedAt!.toMillis();
      expect(revokedAt).to.be.within(before, Date.now());
      expect(logs).to.include(`Token ${t.token.id} revoked`);
      expect(sink.ofType('token.revoke').map((e) => [e.identity, e.actor, e.data])).to.deep.equal([[a.ref, { type: 'system', id: 'cli' }, { token: t.token.id, kind: 'pat' }]]);

      const validation = await (await service()).validate(t.plaintext, ctx(new Date()));
      expect(validation).to.deep.include({ ok: false, reason: 'revoked' });
    });

    it('reports an unknown or already revoked token instead of rejecting', async () => {
      const a = await owner();
      const t = await minted(a.ref);
      await remove(t.token.id);
      sink.clear();

      for (const uuid of ['not-a-uuid', randomUUID(), t.token.id]) {
        expect((await remove(uuid)).logs).to.include(`Token ${uuid} not found or already revoked`);
      }
      expect(sink.all()).to.deep.equal([]);
    });

    it('leaves a failed revocation to the runner', async () => {
      sinon.stub(DbTokenService.prototype, 'revokeById').rejects(new Error('connection lost'));
      expect((await remove(randomUUID())).error?.message).to.equal('connection lost');
    });
  });

  describe('authn:token-delete-expired', () => {
    const sweep = () => run(async () => (await DI.resolve(DeleteExpiredTokens)).execute());

    it('removes only expired and revoked tokens and prints the count', async () => {
      const a = await owner();
      const live = await minted(a.ref);
      const future = await stored(a.rowId, 'future', { ExpiresAt: DateTime.now().plus({ days: 30 }) });
      await stored(a.rowId, 'no expiry', {});
      await stored(a.rowId, 'dead', { ExpiresAt: DateTime.now().minus({ minutes: 1 }) });
      const revoked = await minted(a.ref);
      await (await service()).revoke(a.ref, revoked.token.id, ctx(new Date()));

      const { logs } = await sweep();

      expect((await rows()).map((t) => t.Uuid)).to.have.members([live.token.id, future.Uuid]);
      expect(logs).to.include('Deleted 3 expired or revoked token(s)');
    });

    it('leaves a failed sweep to the runner', async () => {
      sinon.stub(DbTokenService.prototype, 'deleteExpired').rejects(new Error('connection lost'));
      expect((await sweep()).error?.message).to.equal('connection lost');
    });
  });

  describe('DbTokenService.revokeById', () => {
    it('revokes once, stamps RevokedAt from ctx.now and publishes token.revoke with the owner and actor', async () => {
      const a = await owner();
      const t = await minted(a.ref);
      const now = new Date(Date.now() + MINUTE);
      const actor = { type: 'user', id: 'operator' };
      const tokens = await service();
      sink.clear();

      expect(await tokens.revokeById(t.token.id, ctx(now), { actor })).to.equal(true);
      expect((await tokenRow(t.token.id)).RevokedAt!.toMillis()).to.equal(now.getTime());
      expect(sink.ofType('token.revoke').map((e) => [e.identity, e.actor, e.data, e.at])).to.deep.equal([[a.ref, actor, { token: t.token.id, kind: 'pat' }, now]]);

      expect(await tokens.revokeById(t.token.id, ctx(now))).to.equal(false);
      expect(sink.all()).to.have.length(1);
    });

    it('still revokes when the owner row is gone or its lookup fails, and publishes without an identity', async () => {
      const a = await owner();
      const actor = { type: 'system', id: 'cli' };
      const tokens = await service();

      for (const [label, refOf] of [
        ['owner row gone', () => Promise.resolve(null)],
        ['lookup fails', () => Promise.reject(new Error('users table unreachable'))],
      ] as const) {
        const t = await minted(a.ref);
        sink.clear();
        const lookup = sinon.stub(UsersTableTokenOwnerResolver.prototype, 'refOf').callsFake(refOf);
        const now = new Date();

        expect(await tokens.revokeById(t.token.id, ctx(now), { actor }), label).to.equal(true);
        lookup.restore();

        expect((await tokenRow(t.token.id)).RevokedAt!.toMillis(), label).to.equal(now.getTime());
        const events = sink.ofType('token.revoke');
        expect(
          events.map((e) => [e.actor, e.data]),
          label,
        ).to.deep.equal([[actor, { token: t.token.id, kind: 'pat' }]]);
        expect(events[0], label).to.not.have.property('identity');
      }
    });

    it('answers false for an empty, unknown or non-string id', async () => {
      const tokens = await service();
      for (const id of ['', randomUUID(), 7, null]) {
        expect(await tokens.revokeById(id as string, ctx(new Date())), String(id)).to.equal(false);
      }
      expect(sink.all()).to.deep.equal([]);
    });
  });

  describe('DbTokenService.deleteExpired', () => {
    const now = DateTime.fromJSDate(NOW);

    it('deletes rows expired at or before now, revoked rows and null-expiry rows, keeps live rows', async () => {
      const a = await owner();
      const atNow = await stored(a.rowId, 'at now', { ExpiresAt: now });
      const before = await stored(a.rowId, 'before', { ExpiresAt: now.minus({ days: 1 }) });
      const after = await stored(a.rowId, 'after', { ExpiresAt: now.plus({ milliseconds: 1 }) });
      const revoked = await stored(a.rowId, 'revoked', { ExpiresAt: now.plus({ days: 1 }), RevokedAt: now.minus({ hours: 1 }) });
      const revokedNoExpiry = await stored(a.rowId, 'revoked no expiry', { RevokedAt: now.minus({ hours: 1 }) });
      const noExpiry = await stored(a.rowId, 'no expiry', {});

      expect(await (await service()).deleteExpired(NOW)).to.equal(5);

      const left = (await rows()).map((t) => t.Uuid);
      expect(left).to.have.members([after.Uuid]);
      for (const gone of [atNow, before, revoked, revokedNoExpiry, noExpiry]) {
        expect(left, gone.Name).to.not.include(gone.Uuid);
      }
    });

    it('compares against the given now, not the clock of the database', async () => {
      const a = await owner();
      const wallClockExpired = await stored(a.rowId, 'expired by the wall clock', { ExpiresAt: DateTime.now().minus({ days: 1 }) });

      expect(await (await service()).deleteExpired(DateTime.now().minus({ days: 2 }).toJSDate())).to.equal(0);
      await tokenRow(wallClockExpired.Uuid);

      expect(await (await service()).deleteExpired(DateTime.now().plus({ days: 400 }).toJSDate())).to.equal(1);
    });

    it('deletes an expired row whose other columns no longer read back', async () => {
      const a = await owner();
      const broken = await stored(a.rowId, 'broken scope', { ExpiresAt: now.minus({ days: 1 }) });
      await connection().update().in(TABLE).update({ Scope: '{not json' }).where({ Uuid: broken.Uuid });

      expect(await (await service()).deleteExpired(NOW)).to.equal(1);
      expect(await connection().select().from(TABLE).where({ Uuid: broken.Uuid })).to.have.length(0);
    });

    it('refuses a now that is not a valid Date', async () => {
      const tokens = await service();
      for (const now of [new Date(Number.NaN), undefined, '2026-10-03T10:00:00Z']) {
        const err = await tokens.deleteExpired(now as Date).catch((e: unknown) => e);
        expect(err, String(now)).to.be.instanceOf(Error);
      }
    });
  });
});
