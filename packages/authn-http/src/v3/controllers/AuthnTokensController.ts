import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BaseController, BasePath, Body, Del, Get, MountWhen, Ok, Param, Patch, Policy, Post } from '@spinajs/http';
import { TokenService } from '@spinajs/authn/contracts';

import { ClientContext } from '../../args/authn.js';
import { AuthnTokenCreateBody, AuthnTokenRotateBody, AuthnTokenUpdateBody, TOKEN_ID_PARAM } from '../../dto/tokens.js';
import { freshAuthOrAnswer } from '../../policies/v3/fresh-auth.js';
import { activeSessionOf } from '../../policies/v3/principal.js';
import {
  invalidExpiry,
  invalidGrace,
  invalidKind,
  invalidProfile,
  invalidRoles,
  invalidTokenName,
  invalidTokenScope,
  invalidUpdateRoles,
  tokenEntry,
  tokenNotFound,
  tokenRequestOf,
  tokenUpdateOf,
} from '../../token/fields.js';
import { registered } from '../../route-groups.js';
import { OnInvalidInput, byField, bySchema, unknownField } from '../../validation/answers.js';
import type { InputAnswer } from '../../validation/answers.js';
import { uniformFailure } from '../../validation/login.js';
import type { AuthnClientContext } from '../client.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '../index.js';
import { NO_STORE, badRequest, refusedByHook } from '../responses.js';
import { contextOf } from '../context.js';
import { AuthnSessionRateLimit } from '../../rate-limits.js';

const TOKEN_ID = TOKEN_ID_PARAM.$id;

// Before any other field: a body cannot reach the kind, profile or scope of a token.
const updateRefused: InputAnswer = (input, err, ctx) => (input.unknown.length > 0 ? unknownField(input, err, ctx) : byField({ name: invalidTokenName, roles: invalidUpdateRoles, expiresAt: invalidExpiry }, unknownField)(input, err, ctx));

/**
 * The owner's API tokens over the TokenService contract (design §22.9, §22.11; A13, A14, SR-08). Off (404) while no
 * TokenService is registered. Every route acts on the identity of the caller's own session: a token or key caller gets
 * 403 `session_required` (no credential mints or manages credentials), an impersonation 403 `impersonating` (a token
 * minted there would outlive it), an anonymous caller or a pending session 401. Every answer carries no-store.
 *
 * One token on the wire, in the list and as `Token` of the create, rotate and update answers:
 * `{ Uuid, Name, Kind, Roles, Profile, Scope, CreatedAt, ExpiresAt, LastUsedAt, LastUsedIp, Expired }`. Instants are
 * ISO 8601 to the second, absent values null, `Roles` always a list. Never the plaintext or its hash.
 * @tags AccessTokens
 */
@BasePath('user')
@MountWhen(registered(TokenService))
export class AuthnTokensController extends BaseController {
  @Autoinject(Container)
  protected Container!: IContainer;

  /**
   * List own tokens
   * A bare list of the caller's live and expired tokens (`Expired` tells them apart); revoked ones are left out.
   * @returns {AuthnTokenEntry[]} The own tokens
   * @security cookieAuth
   */
  @Get('tokens')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  public async list(@ClientContext() client: AuthnClientContext) {
    const session = activeSessionOf(client);
    const records = await (await this.service()).list(session.identity);
    const now = new Date();
    return new Ok(
      records.map((r) => tokenEntry(r, now)),
      { Headers: [NO_STORE] },
    );
  }

  /**
   * Create a token
   * Body `{ name, expiresAt, roles?, profile?, kind?, scope?, reauthPassword? }`. Needs fresh auth: a login within
   * authn.freshAuth.maxAgeSeconds or the account password in `reauthPassword`, verified for this request only. Answers
   * `{ Token, Plaintext }`; the plaintext is shown here once and never again. `expiresAt` is mandatory, at most
   * authn.token.maxTtlDays ahead (an agent token authn.token.agentMaxTtlMinutes). 400 `invalid_name`,
   * `invalid_expiry`, `invalid_kind`, `invalid_roles`, `invalid_profile`, or `invalid_scope` (also a role the owner
   * does not hold, a profile the profile policy does not offer, or a scope that does not fit the kind), `invalid_field`
   * for an unknown field; 403 `fresh_auth_required` for a stale session without the password, `fresh_mfa_required` under
   * authn.freshAuth.requireMfa; a wrong or throttled password, or one that is no string, the login failure body
   * without Retry-After. The body is checked before fresh auth.
   * @returns {AuthnTokenCreated} The token and its plaintext, shown once
   * @response 400 {AuthnError} A malformed field (invalid_name, invalid_expiry, invalid_kind, invalid_roles, invalid_profile, invalid_scope) or a refused one
   * @response 401 {AuthnUnauthorized} No session, or the inline password or code failed (the login failure body)
   * @response 403 {AuthnError} fresh_auth_required, fresh_mfa_required, session_required, impersonating, or action_refused (with `code`) when an `authn.token.create` hook refuses
   * @security cookieAuth
   */
  @Post('tokens')
  @AuthnSessionRateLimit('tokens')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(byField({ reauthPassword: uniformFailure, name: invalidTokenName, expiresAt: invalidExpiry, kind: invalidKind, roles: invalidRoles, profile: invalidProfile, scope: invalidTokenScope }, unknownField))
  public async create(@Body({ required: true, sensitive: ['reauthPassword'] }) body: AuthnTokenCreateBody, @ClientContext() client: AuthnClientContext) {
    const session = activeSessionOf(client);
    const fresh = await freshAuthOrAnswer(this.Container, client, body.reauthPassword);
    if ('answer' in fresh) return fresh.answer;
    const parsed = tokenRequestOf(body);
    if ('answer' in parsed) return parsed.answer;

    let result: Awaited<ReturnType<TokenService['create']>>;
    try {
      result = await (await this.service()).create(session.identity, parsed.opts, contextOf(client, 'request', session.handle));
    } catch (err) {
      return refusedByHook(err, 'authn.token.create');
    }
    if (!result.ok) {
      return result.reason === 'invalid_expiry' ? invalidExpiry() : badRequest('invalid_scope', 'the roles, profile or scope are not allowed for this token');
    }
    return new Ok({ Token: tokenEntry(result.token, new Date()), Plaintext: result.plaintext }, { Headers: [NO_STORE] });
  }

  /**
   * Revoke an own token
   * The token stops working on its next request. 404 `token_not_found` for any id that is not a live token of the
   * caller, whoever owns it; 403 `action_refused` with the hook's code when an `authn.token.revoke` hook refuses.
   * @response 403 {AuthnError} action_refused (with `code`) when an `authn.token.revoke` hook refuses
   * @response 404 {AuthnError} token_not_found
   * @security cookieAuth
   */
  @Del('tokens/:uuid')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(tokenNotFound)
  public async revoke(@Param(TOKEN_ID_PARAM) uuid: string, @ClientContext() client: AuthnClientContext) {
    const session = activeSessionOf(client);
    let revoked: boolean;
    try {
      revoked = await (await this.service()).revoke(session.identity, uuid, contextOf(client, 'request', session.handle));
    } catch (err) {
      return refusedByHook(err, 'authn.token.revoke');
    }
    if (!revoked) return tokenNotFound();
    return new Ok(null, { Headers: [NO_STORE] });
  }

  /**
   * Rotate an own token
   * Replaces the secret of a live token; the id, name, roles and expiry stay. Needs fresh auth like the create route.
   * Body `{ graceSeconds?, reauthPassword? }`: the old secret works for `graceSeconds` more (0 to 604800, default 0).
   * Answers `{ Token, Plaintext }`; the new plaintext is shown here once. 400 `invalid_grace` or `invalid_field`; 404
   * `token_not_found` for any id that is not a live token of the caller; 403 `action_refused` with `code` when an
   * `authn.token.rotate` hook refuses.
   * @returns {AuthnTokenCreated} The token and its new plaintext, shown once
   * @response 400 {AuthnError} invalid_grace or invalid_field
   * @response 403 {AuthnError} fresh_auth_required, fresh_mfa_required, session_required, impersonating, or action_refused (with `code`) when an `authn.token.rotate` hook refuses
   * @response 404 {AuthnError} token_not_found
   * @security cookieAuth
   */
  @Post('tokens/:uuid/rotate')
  @AuthnSessionRateLimit('tokens')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(bySchema(TOKEN_ID, tokenNotFound, byField({ reauthPassword: uniformFailure, graceSeconds: invalidGrace }, unknownField)))
  // The body last: route args are extracted from the last parameter on, so the body is checked before the id, as before.
  public async rotate(@Param(TOKEN_ID_PARAM) uuid: string, @ClientContext() client: AuthnClientContext, @Body({ sensitive: ['reauthPassword'] }) body: AuthnTokenRotateBody) {
    const input = body as AuthnTokenRotateBody | null;
    const session = activeSessionOf(client);
    const fresh = await freshAuthOrAnswer(this.Container, client, input?.reauthPassword);
    if ('answer' in fresh) return fresh.answer;
    const grace = input?.graceSeconds;

    let result: Awaited<ReturnType<TokenService['rotate']>>;
    try {
      result = await (await this.service()).rotate(session.identity, uuid, contextOf(client, 'request', session.handle), grace === undefined ? undefined : { graceSeconds: grace });
    } catch (err) {
      return refusedByHook(err, 'authn.token.rotate');
    }
    if (!result.ok) return tokenNotFound();
    return new Ok({ Token: tokenEntry(result.token, new Date()), Plaintext: result.plaintext }, { Headers: [NO_STORE] });
  }

  /**
   * Narrow an own token
   * Body `{ name?, roles?, expiresAt? }`. Only narrows: roles must be a subset of the token's (or of the owner's, for a token
   * without roles) and expiresAt not later than the current one. No fresh auth. 400 `invalid_name`, `invalid_roles`,
   * `invalid_expiry`, `invalid_scope` or `invalid_field` (any other key, before the others); 404 `token_not_found`; 403
   * `action_refused` with `code` when an `authn.token.update` hook refuses.
   * @returns {AuthnTokenUpdated} The narrowed token
   * @response 400 {AuthnError} invalid_name, invalid_roles, invalid_expiry, invalid_scope or invalid_field
   * @response 403 {AuthnError} action_refused (with `code`) when an `authn.token.update` hook refuses
   * @response 404 {AuthnError} token_not_found
   * @security cookieAuth
   */
  @Patch('tokens/:uuid')
  @Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
  @OnInvalidInput(bySchema(TOKEN_ID, tokenNotFound, updateRefused))
  // The body last, so it is checked before the id, as before.
  public async update(@Param(TOKEN_ID_PARAM) uuid: string, @ClientContext() client: AuthnClientContext, @Body() body: AuthnTokenUpdateBody) {
    const session = activeSessionOf(client);
    const parsed = tokenUpdateOf(body);
    if ('answer' in parsed) return parsed.answer;

    let result: Awaited<ReturnType<TokenService['update']>>;
    try {
      result = await (await this.service()).update(session.identity, uuid, parsed.change, contextOf(client, 'request', session.handle));
    } catch (err) {
      return refusedByHook(err, 'authn.token.update');
    }
    if (result.ok) return new Ok({ Token: tokenEntry(result.token, new Date()) }, { Headers: [NO_STORE] });
    if (result.reason === 'not_found') return tokenNotFound();
    return result.reason === 'invalid_expiry' ? invalidExpiry() : badRequest('invalid_scope', 'the roles are not allowed for this token');
  }

  protected async service(): Promise<TokenService> {
    // Per call: apps that list no token strategy register no TokenService.
    return await this.Container.resolve(TokenService);
  }
}
