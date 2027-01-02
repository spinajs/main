import { ADMIN_DEFAULT_PAGE, AuthzAdminFailure, AuthzDomains } from '@spinajs/authz';
import { Config } from '@spinajs/configuration';
import { Autoinject } from '@spinajs/di';
import type { AuthzAdmin, AuthzAdminQuery, AuthzCommand, Principal } from '@spinajs/authz';
import { BaseController, BasePath, Body, CursorOk, Del, Get, Middleware, offsetLinks, Ok, OnError, Paged, PagedOk, Param, Patch, Policy, Post, Put } from '@spinajs/http';
import { CurrentPrincipal, IsAuthenticated, UnknownAuthzDomain } from '@spinajs/authz-http';
import { InvalidArgument } from '@spinajs/exceptions';
import { ValidationFailed } from '@spinajs/validation';

import '../schemas/provider.js';
import { AuthzAdminRateLimit } from '../rate-limits.js';
import { AuthzAssignmentGrant, AuthzAssignmentPatch } from '../dto/assignments.js';
import { AuthzAttributesBody, AuthzAttributesPatch } from '../dto/attributes.js';
import type { AuthzAdminCommandBatch } from '../dto/batch.js';
import { AuthzLinkCreate, AuthzLinkPatch } from '../dto/links.js';
import { ID_PARAM, TYPE_PARAM } from '../dto/params.js';
import type { AuthzAdminPageQuery } from '../dto/queries.js';
import { AuthzAssignmentsQuery, AuthzHoldersQuery, AuthzListQuery, AuthzOffsetListQuery, AuthzWriteOptionsQuery } from '../dto/queries.js';
import { AuthzPolicyBody, AuthzRuleBody } from '../dto/rules.js';
import { adminInputAnswer, adminRefusalAnswer, resultsAnswer } from '../routes/answers.js';
import { AdminBatch, AdminBody, AdminDomain, AdminQuery } from '../routes/args.js';
import { decodeCommand } from '../routes/decode.js';
import { NoStore } from '../routes/no-store.js';
import { readAssignmentsQuery, readHoldersQuery, readPageQuery, readWriteOptions } from '../routes/query.js';

const PATCH_KINDS = { tags: 'assignment.setTags', addTags: 'assignment.addTags', removeTags: 'assignment.removeTags' } as const;

/** A body the route runs under its path id; an id in the body must equal it. */
function withPathId<T extends { id?: string }>(body: T, id: string): T & { id: string } {
  if (body.id !== undefined && body.id !== id) throw new AuthzAdminFailure('invalid_request', `the body id ${JSON.stringify(body.id)} is not the path id ${JSON.stringify(id)}`, 'id');
  return { ...body, id };
}

// The routes serve the RBAC and ABAC commands, whose AuthzCommandMap entries this package does not import.
const byId = (kind: string, id: string): AuthzCommand => ({ kind, id }) as unknown as AuthzCommand;
const asCommand = (c: unknown): AuthzCommand => decodeCommand(c) as AuthzCommand;

/**
 * Admin routes over the management API of the configured domain (`authz.http.admin.domain`).
 *
 * The routes check authentication only: the actor is always the request principal, and every
 * permission and guard check runs in AuthzAdmin, as for an in-process caller (design §6.6.5). The
 * inputs are DTOs checked against their schemas first; a refused request answers
 * `{ error: { code, message, field? } }`, a write `{ results }`, one entry per command.
 *
 * @tags Authz admin
 */
@Policy(IsAuthenticated)
@BasePath({ config: 'authz.http.admin.basePath', default: 'authz' })
@OnError([ValidationFailed, InvalidArgument, AuthzAdminFailure, UnknownAuthzDomain], adminInputAnswer, { stages: ['arguments'] })
@OnError(AuthzAdminFailure, adminRefusalAnswer, { stages: ['action'] })
export class AuthzAdminController extends BaseController {
  @Config('authz.http.admin.domain')
  protected AdminDomain: string;

  @Autoinject(AuthzDomains)
  protected Domains: AuthzDomains;

  /** The AuthzAdmin of `domain` (the one `@AdminDomain()` resolved), of `authz.http.admin.domain` without one. */
  protected async adminOf(domain: string = this.AdminDomain): Promise<AuthzAdmin> {
    return (await this.Domains.service(domain)).admin();
  }

  /** One batch built from the route, with the options of the query string. */
  protected async single(domain: string, actor: Principal, options: AuthzWriteOptionsQuery, build: () => AuthzCommand[]) {
    const admin = await this.adminOf(domain);
    return resultsAnswer(await admin.execute(actor, build(), readWriteOptions(options)));
  }

  /** The rows `build()` asks for, with the paging headers of `page`, the limit, offset and cursor the request gave. */
  protected async list(domain: string, actor: Principal, build: () => AuthzAdminQuery, page: Pick<AuthzAdminPageQuery, 'limit' | 'offset' | 'after'>): Promise<Ok<readonly unknown[]>> {
    const admin = await this.adminOf(domain);
    const { items, total, next } = await admin.list(actor, build());
    // Without an offset the first page starts a cursor read: no other answer hands a client its first cursor.
    if (page.after !== undefined || (page.offset === undefined && next !== undefined)) return new CursorOk(items, { next: next ?? null, total });

    const { offset = ADMIN_DEFAULT_PAGE.offset, limit = ADMIN_DEFAULT_PAGE.limit } = page;
    return new PagedOk(items, { total, offset, limit, links: offsetLinks() });
  }

  /**
   * Run a batch of commands
   * Runs the commands in order in one transaction on the configured domain; the first failure rolls the batch back and its status is the answer.
   * Body: { commands, reason?, idempotencyKey?, dryRun? } (schema AuthzAdminBatch); `commands` lists the command kinds of AuthzCommand, with dates as ISO 8601 strings. The options go in the body, not the query string.
   * The result of a link.create carries the link token, shown once: every answer the route sends carries `Cache-Control: no-store` (the 401 of the authentication check comes before the route and holds no token), and a retried or dry-run batch answers without the token.
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Post('commands')
  @AuthzAdminRateLimit('commands')
  @Middleware(NoStore)
  public async commands(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @AdminBatch() batch: AuthzAdminCommandBatch) {
    const admin = await this.adminOf(domain);
    return resultsAnswer(await admin.execute(actor, batch.commands as AuthzCommand[], batch.options));
  }

  /**
   * List assignments
   * Lists assignments, filtered by the query.
   * Query: `scope` (`<type>` or `<type>:<id>`), `subject` (`<type>:<id>` or `set:<role>@<type>:<id>`), `role`, `includeExpired` (`true` or `false`), `limit`, `offset` or `after` (the cursor in the `Link` rel="next" of the previous page).
   * @response 200 {object[]} One page of rows; the total is in X-Total-Count, the other pages are in Link
   * @response 400 {AuthzAdminError} invalid_query: a malformed query parameter
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden: the caller lacks the read permission at the scope
   */
  @Get('assignments')
  @Paged()
  public async listAssignments(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @AdminQuery() query: AuthzAssignmentsQuery) {
    return this.list(domain, actor, () => readAssignmentsQuery(query), query);
  }

  /**
   * List holders
   * Who holds a permission on a resource through role assignments on it, its ancestors or $global; each principal is verified by a fresh check.
   * Query: `scope` (`<type>:<id>`), `permission`, `expandSets` (`true` or `false`), `limit`, `offset` or `after` (the cursor in the `Link` rel="next" of the previous page).
   * @response 200 {object[]} One page of holders; the total is in X-Total-Count, the other pages are in Link
   * @response 400 {AuthzAdminError} invalid_query: a malformed or missing query parameter
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden: the caller lacks authz:holders.read at the resource, or the resource is unknown
   */
  @Get('holders')
  @Paged()
  public async listHolders(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @AdminQuery() query: AuthzHoldersQuery) {
    return this.list(domain, actor, () => readHoldersQuery(query), query);
  }

  /**
   * Grant a role
   * Grants a role to a subject at a scope (assignment.grant).
   * Body: the fields of assignment.grant without `kind` (schema AuthzAssignmentGrant).
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Post('assignments')
  @AuthzAdminRateLimit('writes')
  public async grant(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Body({ required: true }) body: AuthzAssignmentGrant, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [asCommand({ ...body, kind: 'assignment.grant' })]);
  }

  /**
   * Change an assignment
   * Changes the tags or the expiry of an assignment.
   * Body: { tags?, addTags?, removeTags?, expiresAt? } with at least one key (schema AuthzAssignmentPatch); the keys run as one batch.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Patch('assignments/:id')
  @AuthzAdminRateLimit('writes')
  public async patchAssignment(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @Body({ required: true }) body: AuthzAssignmentPatch, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => {
      const commands: AuthzCommand[] = [];
      for (const key of ['tags', 'addTags', 'removeTags'] as const) if (body[key] !== undefined) commands.push({ kind: PATCH_KINDS[key], id, tags: body[key] } as unknown as AuthzCommand);
      if (body.expiresAt !== undefined) commands.push(asCommand({ kind: 'assignment.setExpiry', id, expiresAt: body.expiresAt }));
      return commands;
    });
  }

  /**
   * Revoke an assignment
   * Revokes the assignment with the path id.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Del('assignments/:id')
  @AuthzAdminRateLimit('writes')
  public async revoke(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [byId('assignment.revoke', id)]);
  }

  /**
   * List share links
   * Lists the share links, filtered by the query. A listing never carries a token or its hash: the token is shown once, when the link is created.
   * Query: `scope` (`<type>` or `<type>:<id>`), `limit`, `offset` or `after` (the cursor in the `Link` rel="next" of the previous page).
   * @response 200 {object[]} One page of rows; the total is in X-Total-Count, the other pages are in Link
   * @response 400 {AuthzAdminError} invalid_query: a malformed query parameter
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden: the caller lacks the read permission at the scope
   */
  @Get('links')
  @Paged()
  public async listLinks(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @AdminQuery() query: AuthzListQuery) {
    return this.list(domain, actor, () => readPageQuery('links', query), query);
  }

  /**
   * Create a share link
   * Creates a share link that grants a role at a scope (link.create). The result carries the link id and its token: the token is shown once, here, and every answer the route sends carries `Cache-Control: no-store` (the 401 of the authentication check comes before the route and holds no token). A dry run or a retried request (same idempotency key) answers without the token.
   * Body: the fields of link.create without `kind` (schema AuthzLinkCreate).
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} The link was created; results[0] holds its id and token
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Post('links')
  @AuthzAdminRateLimit('writes')
  @Middleware(NoStore)
  public async createLink(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Body({ required: true }) body: AuthzLinkCreate, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [asCommand({ ...body, kind: 'link.create' })]);
  }

  /**
   * Change a share link
   * Changes the expiry, attributes, role or tags of the link with the path id (link.update). The answer never carries the token.
   * Body: { expiresAt?, attributes?, role?, tags? } with at least one key (schema AuthzLinkPatch); an `id` in the body must equal the path id.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Patch('links/:id')
  @AuthzAdminRateLimit('writes')
  public async patchLink(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @Body({ required: true }) body: AuthzLinkPatch, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [asCommand({ ...withPathId(body, id), kind: 'link.update' })]);
  }

  /**
   * Revoke a share link
   * Revokes the link with the path id and the role it grants (link.revoke); its token opens nothing from then on.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Del('links/:id')
  @AuthzAdminRateLimit('writes')
  public async revokeLink(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [byId('link.revoke', id)]);
  }

  /**
   * List rules
   * Lists the RBAC rules held as rows.
   * Query: `scope` (`<type>` or `<type>:<id>`), `limit`, `offset` or `after` (the cursor in the `Link` rel="next" of the previous page).
   * @response 200 {object[]} One page of rows; the total is in X-Total-Count, the other pages are in Link
   * @response 400 {AuthzAdminError} invalid_query: a malformed query parameter
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden: the caller lacks the read permission at the scope
   */
  @Get('rules')
  @Paged()
  public async listRules(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @AdminQuery() query: AuthzListQuery) {
    return this.list(domain, actor, () => readPageQuery('rules', query), query);
  }

  /**
   * Put a rule
   * Inserts or replaces the RBAC rule with the path id.
   * Body: a rule (schema AuthzRuleBody); an `id` in the body must equal the path id.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Put('rules/:id')
  @AuthzAdminRateLimit('writes')
  public async putRule(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @Body({ required: true }) body: AuthzRuleBody, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [asCommand({ kind: 'rule.put', rule: withPathId(body, id) })]);
  }

  /**
   * Delete a rule
   * Deletes the RBAC rule with the path id.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Del('rules/:id')
  @AuthzAdminRateLimit('writes')
  public async deleteRule(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [byId('rule.delete', id)]);
  }

  /**
   * List policies
   * Lists the ABAC policies held as rows.
   * Query: `scope` (`<type>` or `<type>:<id>`), `limit`, `offset`.
   * @response 200 {object[]} One page of rows; the total is in X-Total-Count, the other pages are in Link
   * @response 400 {AuthzAdminError} invalid_query: a malformed query parameter
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden: the caller lacks the read permission at the scope
   */
  @Get('policies')
  @Paged()
  public async listPolicies(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @AdminQuery() query: AuthzOffsetListQuery) {
    return this.list(domain, actor, () => readPageQuery('policies', query), query);
  }

  /**
   * Put a policy
   * Inserts or replaces the ABAC policy with the path id.
   * Body: a policy (schema AuthzPolicyBody); an `id` in the body must equal the path id.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Put('policies/:id')
  @AuthzAdminRateLimit('writes')
  public async putPolicy(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @Body({ required: true }) body: AuthzPolicyBody, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [asCommand({ kind: 'policy.put', policy: withPathId(body, id) })]);
  }

  /**
   * Delete a policy
   * Deletes the ABAC policy with the path id.
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Del('policies/:id')
  @AuthzAdminRateLimit('writes')
  public async deletePolicy(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(ID_PARAM) id: string, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [byId('policy.delete', id)]);
  }

  /**
   * Read scope attributes
   * Returns the attributes of the scope node `<type>:<id>`.
   * @response 200 {object[]} One entry, the attributes object of the scope
   * @response 400 {AuthzAdminError} invalid_query: a malformed query parameter
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden: the caller lacks the read permission at the scope
   */
  @Get('scopes/:type/:id/attributes')
  @Paged()
  public async attributes(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(TYPE_PARAM) type: string, @Param(ID_PARAM) id: string) {
    return this.list(domain, actor, () => ({ kind: 'attributes', scope: { type, id } }), {});
  }

  /**
   * Merge scope attributes
   * Deep-merges the body into the attributes of the scope node; null deletes a path.
   * Body: an object (schema AuthzAttributesPatch).
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Patch('scopes/:type/:id/attributes')
  @AuthzAdminRateLimit('writes')
  public async patchAttributes(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(TYPE_PARAM) type: string, @Param(ID_PARAM) id: string, @AdminBody() body: AuthzAttributesPatch, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [{ kind: 'scope.setAttributes', scope: { type, id }, patch: { ...body } }]);
  }

  /**
   * Replace scope attributes
   * Replaces all attributes of the scope node with the body.
   * Body: an object (schema AuthzAttributesBody).
   * Query: `reason` (audit text), `idempotencyKey`, `dryRun` (`true` validates and guards, then rolls back).
   * @response 200 {AuthzAdminResults} Every command succeeded
   * @response 400 {AuthzAdminError} invalid_request, invalid_query (an option of the query string), invalid_batch or a validation code of the command
   * @response 401 Unauthorized: a valid session or token is required
   * @response 403 {AuthzAdminError} forbidden, escalation, last_holder, self_lockout, protected_role or hook:<code> (an action hook refused)
   * @response 404 {AuthzAdminError} not_found: a row the command names does not exist
   * @response 409 {AuthzAdminError} conflict: the row changed or exists already
   * @response 500 {AuthzAdminError} hook_error: an action hook threw or timed out
   */
  @Put('scopes/:type/:id/attributes')
  @AuthzAdminRateLimit('writes')
  public async replaceAttributes(@AdminDomain() domain: string, @CurrentPrincipal() actor: Principal, @Param(TYPE_PARAM) type: string, @Param(ID_PARAM) id: string, @AdminBody() body: AuthzAttributesBody, @AdminQuery() options: AuthzWriteOptionsQuery) {
    return this.single(domain, actor, options, () => [{ kind: 'scope.replaceAttributes', scope: { type, id }, attributes: { ...body } }]);
  }
}
