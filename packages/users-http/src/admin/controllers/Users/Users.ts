import '@spinajs/authn/register-schema';
import { PasswordService } from '@spinajs/authn/contracts';
import { Config } from '@spinajs/configuration';
import { AuthnCredentialAdminService } from '@spinajs/authn';
import { Autoinject } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log';
import { BaseController, BasePath, Body, Del, Get, Ok, Param, Patch, Post, Query, Req, TooManyRequests, withProblemFields } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { errorClassOf, InvalidArgument, ResourceDuplicated, ResourceNotFound } from '@spinajs/exceptions';
import { LikeLiteral, SortOrder, SqlOperator } from '@spinajs/orm';
import type { RelationName } from '@spinajs/orm';
import { Filter, FilterableOperators, IColumnFilter, IFilterEntry, IFilterRequest, Include, isFilterGroup, PaginationDTO, Sort } from '@spinajs/orm-http';
import { assertLoginNotReserved, assertUserUnique, create, deleteUser, globalRoleHoldersQuery, loadUserAsSystem, requestEmailChange, restoreUser, roleList, runAsSystem, updateUser, User, UserAlreadyExists, UserCreatedIncomplete, userModel, userRef, voidMailedSecrets } from '@spinajs/users';
import type { EmailChangeResult } from '@spinajs/users';
import { AuthzDomains, authzStorage, compileFieldGlobs, ROLE_NAME_MAX_LENGTH, ROLE_NAME_PATTERN } from '@spinajs/authz';
import type { AuthzCommand, Principal } from '@spinajs/authz';
import { Access, CurrentPrincipal, decisionFields } from '@spinajs/authz-http';
import { Schema } from '@spinajs/validation';

import '../../../dto/invite-link-schema.js';
import { ReauthPasswordDto } from '../../../dto/reauth-password-dto.js';
import { UsersRateLimit } from '../../../rate-limits.js';
import { AccountGuard } from '../../../services/AccountGuard.js';
// Registers AccountDisableHook: the controller scan imports this file, and an app may never import the package entry.
import '../../../services/account-disable-hook.js';
import { asActionRefusal } from '../../../services/action-refusal.js';
import { asHttpRefusal, userActor } from '../../../services/actor.js';
import { withCredentialAdmin } from '../../../services/credential-admin.js';
import { assertRecentMfa, freshAuthRefusal } from '../../../services/fresh-auth.js';
import { NO_STORE, auditClient } from '../../../services/session-callers.js';
import { assignableRoles, executeAsActor, replacementCommands } from '../../../services/user-roles.js';
import { everyUserRow, requireEveryUser, userRowFor } from '../../../services/users-access.js';

/**
 * Upper bound on `pagination.limit`. An admin list endpoint with no ceiling is
 * a table dump one query string away.
 */
const MAX_PAGE_SIZE = 100;

const DEFAULT_PAGE_SIZE = 10;

/**
 * Upper bound on how many roles one account may be given in a single request.
 * An account holds a handful of switchable profiles, not an unbounded list, and
 * every entry costs a guard check.
 */
const MAX_ROLES_PER_USER = 16;

/**
 * A single role name, by the rule the configuration applies to role names: an
 * inner space is allowed (a role such as 'Stock editor'), a blank name or
 * edge whitespace is not.
 *
 * `minLength` alone accepts `' '` and `['  ', '']`, which reached `create()` as
 * an empty role list and produced an account nobody can use; the pattern makes
 * that a 400 naming the field. Banning EDGE whitespace also keeps `uniqueItems`
 * honest: `'user'` and `' user '` would otherwise be two distinct entries
 * denoting one role, and the guard is charged per entry.
 */
const ROLE_NAME = {
  type: 'string',
  minLength: 1,
  maxLength: ROLE_NAME_MAX_LENGTH,
  pattern: ROLE_NAME_PATTERN,
};

/**
 * The `Role` field of both DTOs: one role name, or a list of them.
 *
 * An account holds a role LIST (its GLOBAL assignments), and the roles
 * an application defines are typically switchable profiles a person may hold
 * several of at once. The single-string form is kept because it is what every
 * existing caller sends.
 *
 * `minItems` is what refuses `[]`. Stripping every role off an account is not
 * an update these routes perform: the account would keep existing while being
 * able to do nothing at all, and only another administrator could repair it.
 */
const ROLE_FIELD = {
  description: 'RBAC role to assign to the user, or a list of roles',
  oneOf: [
    ROLE_NAME,
    {
      type: 'array',
      items: ROLE_NAME,
      minItems: 1,
      maxItems: MAX_ROLES_PER_USER,
      uniqueItems: true,
    },
  ],
};

@Schema({
  type: 'object',
  $id: 'arrow.common.createUserDto',
  properties: {
    Login: { type: 'string', minLength: 3, maxLength: 32, description: 'Unique login name (3–32 characters)' },
    Email: { type: 'string', format: 'email', description: 'Unique email address' },
    Role: ROLE_FIELD,
    Metadata: {
      type: 'object',
      $id: 'arrow.common.userMetadata',
      additionalProperties: true,
      description: 'Optional key-value metadata to attach to the user account',
    },
  },
  required: ['Login', 'Email', 'Role'],
})
export class CreateUserDto {
  public Login: string;
  public Email: string;
  public Role: string | string[];

  public Metadata?: { [key: string]: unknown };

  constructor(data: Partial<CreateUserDto>) {
    Object.assign(this, data);
  }
}

/**
 * PATCH body. Separate from {@link CreateUserDto} because the two have opposite
 * requirements: creation needs all three fields, an update needs none of them.
 * Sharing one schema made every documented partial update fail validation with
 * a 400 before the handler ever ran.
 *
 * Metadata is deliberately absent — it is managed through the dedicated
 * `/user/:uuid/metadata` routes, which validate one entry at a time and can
 * refuse the keys that decide account access.
 */
@Schema({
  type: 'object',
  $id: 'arrow.common.updateUserDto',
  properties: {
    Login: { type: 'string', minLength: 3, maxLength: 32, description: 'Unique login name (3–32 characters)' },
    Email: { type: 'string', format: 'email', description: 'Unique email address' },
    Role: ROLE_FIELD,
    reauthPassword: { type: 'string', description: "The caller's password, for fresh authentication when an e-mail or login changes" },
  },
  additionalProperties: false,
})
export class UpdateUserDto {
  public Login?: string;
  public Email?: string;
  public Role?: string | string[];

  constructor(data: Partial<UpdateUserDto>) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  $id: 'arrow.common.inviteUserDto',
  properties: {
    mail: { type: 'boolean', description: 'Also mail the same link to the owner. Defaults to false.' },
    reauthPassword: { type: 'string', description: "The caller's password, for fresh authentication" },
  },
  additionalProperties: false,
})
export class InviteUserDto {
  public mail?: boolean;

  constructor(data: Partial<InviteUserDto>) {
    Object.assign(this, data);
  }
}

/** Every column a filter request names, those of nested groups included. */
function filteredColumns(entries: IFilterEntry[]): string[] {
  return entries.flatMap((entry) => (isFilterGroup(entry) ? filteredColumns(entry.filters) : [entry.Column]));
}

/** The answered field a filter column reads, where the two names differ. */
const FILTERED_FIELD: Readonly<Record<string, string>> = { 'user:niceName': 'Metadata.Value' };

const DEFAULT_SORT = 'CreatedAt';

/**
 * User model filter
 * We declare it here to not include orm-http in rbac module
 * and add unnessesery dependency
 */
const USER_FILTER: IColumnFilter<User>[] = [
  {
    column: 'Uuid',
    operators: ['eq'],
  },
  {
    column: 'Email',
    operators: ['eq', 'like'],
  },
  {
    column: 'Login',
    operators: ['eq', 'like'],
  },
  {
    column: 'CreatedAt',
    operators: ['eq', 'gte', 'lte', 'lt', 'gt'],
  },
  {
    column: 'LastLoginAt',
    operators: ['eq', 'gte', 'lte', 'lt', 'gt', 'isnull', 'notnull'],
  },
  {
    column: 'DeletedAt',
    operators: ['eq', 'gte', 'lte', 'lt', 'gt', 'isnull', 'notnull'],
  },
  {
    column: 'IsActive',
    operators: ['eq'],
  },
  {
    // Holders of live GLOBAL assignments of the named roles. Reads `authz_assignment` on the users
    // connection, so assignments kept on another connection are missed.
    column: 'Role',
    operators: ['eq', 'neq', 'in-set', 'nin-set'],
    query: (operator: FilterableOperators, value: any) => {
      const given: unknown[] = Array.isArray(value) ? value : [value];
      const roles = given.filter((r): r is string => typeof r === 'string' && r.trim() !== '');
      // `null` or '' would be searched as a role of that name, which nobody holds: `neq` then lists every user.
      if (roles.length === 0 || roles.length !== given.length) {
        throw new InvalidArgument(`Operator '${operator}' for column 'Role' takes one or more role names`, 'Role');
      }

      const holders = globalRoleHoldersQuery(userModel().query().Driver, roles);

      return function () {
        if (operator === 'neq' || operator === 'nin-set') {
          this.whereNotIn('Uuid', holders);
        } else {
          this.whereIn('Uuid', holders);
        }
      };
    },
  },
  {
    column: 'user:niceName',
    operators: ['eq', 'neq', 'like', 'b-like', 'e-like'],
    query: (operator: FilterableOperators, value: any) => {
      return function () {
        this.whereExist('Metadata', function () {
          this.where('Key', 'user:niceName');

          // NOTE: `operator` is the filter operator coming from the request
          // ( eq / neq / like ... ), NOT an SQL one. It has to be translated
          // before it reaches the query builder, which only understands SQL
          // operators and would throw `operator eq is invalid` otherwise.
          switch (operator) {
            case 'eq':
              this.where('Value', SqlOperator.EQ, value);
              break;
            case 'neq':
              this.where('Value', SqlOperator.NOT, value);
              break;
            case 'like':
              this.where('Value', SqlOperator.LIKE, LikeLiteral.contains(String(value)));
              break;
            case 'b-like':
              this.where('Value', SqlOperator.LIKE, LikeLiteral.endsWith(String(value)));
              break;
            case 'e-like':
              this.where('Value', SqlOperator.LIKE, LikeLiteral.startsWith(String(value)));
              break;
          }
        });
      };
    },
  },
];

function updateAnswer(requested: EmailChangeResult | undefined): Ok | TooManyRequests {
  if (!requested) return new Ok();
  if (requested.status === 'throttled') {
    return new TooManyRequests({ error: 'throttled', message: 'too many email change requests, try again later' }, { retryAfterSeconds: requested.retryAfterSeconds });
  }
  return new Ok({ EmailPending: requested.email });
}

/**
 * User account management (admin).
 * Full CRUD operations for user accounts. Supports pagination, sorting, filtering,
 * and optional relation loading. Every route sits on `@Access('users:<action>')`. A route that
 * addresses one user decides a conditional grant (e.g. `users:update` on `self`) again on that
 * user's row; the list, create and restore need a grant on every user.
 * @tags Admin Users
 */
@BasePath('users')
export class Users extends BaseController {
  @Autoinject(AccountGuard)
  protected AccountGuard: AccountGuard;

  @Autoinject(AuthnCredentialAdminService)
  protected CredentialAdmin: AuthnCredentialAdminService;

  @Autoinject(PasswordService, { optional: true })
  protected Passwords: PasswordService | undefined;

  @Config('authn.login.requireVerifiedAddress')
  protected RequireVerifiedAddress: boolean;

  @Logger('users-http')
  protected Log: Log;

  @Config('authz')
  protected Authz: unknown;

  @Autoinject(AuthzDomains)
  protected Domains: AuthzDomains;

  /**
   * List users (admin)
   * Returns a paginated, sortable, filterable list of all users. Supports optional inclusion
   * of related Metadata. The total user count (matching current filters) is returned in the
   * X-Total-Count response header.
   * Filterable fields: Uuid (eq), Email (eq, like), Login (eq, like), CreatedAt (eq, gte, lte, lt, gt),
   * LastLoginAt and DeletedAt (eq, gte, lte, lt, gt, isnull, notnull), IsActive (eq),
   * Role (eq, neq, in-set: holds any of the listed roles at GLOBAL, nin-set: holds none of them),
   * user:niceName metadata (eq, neq, like, b-like, e-like). Soft-deleted accounts are listed only when the
   * filter has a DeletedAt condition.
   * A filter on a field the caller may not read is refused, and so is an `order` on one other than the default
   * CreatedAt: `Role` needs the field `Role` in the grant, user:niceName needs `Metadata.Value`.
   * @security cookieAuth
   * @param pagination.page Page number (zero-based)
   * @param pagination.limit Number of users per page (default: 10, max: 100)
   * @param sort Query key `order`, JSON `{"column":"Login","order":"ASC"}`: a `@Sortable()` column of the user model, `User` or the subclass registered as `RBAC_USER_MODEL` (default: CreatedAt), ASC or DESC in any case (default: DESC)
   * @param include Relations to include: Metadata
   * @returns {User[]} Paginated list of user accounts, each with optional Metadata relation
   * @response 400 Validation error — a sort column that is not sortable, a sort order other than ASC / DESC, an unknown relation to include, or a filter or sort on a field the caller may not read
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:read` on every user (a conditional grant does not list)
   */
  @Get('/')
  @UsersRateLimit('list')
  @Access('users:read', { fields: 'filter' })
  public async list(
    @CurrentPrincipal() caller: Principal,
    @Sort(User, { default: DEFAULT_SORT, order: SortOrder.DESC, resolve: userModel }) sort: Sort<User>,
    @Include(User, ['Metadata']) include: RelationName<User>[],
    @Query() pagination?: PaginationDTO,
    @Filter(USER_FILTER)
    filter?: IFilterRequest,
  ) {
    // The query cannot apply a residual, so a conditional grant is refused rather than listing everyone.
    await requireEveryUser(caller, 'users:read');

    const filtered = filteredColumns(filter?.filters ?? []);
    this.refuseHiddenFields(filtered, sort);

    // ONE limit for both take and skip. They used to disagree — take fell back
    // to 10 while skip fell back to 0 — so any request that sent a page but no
    // limit silently got page 0 whatever it asked for.
    const limit = Math.min(pagination?.limit || DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);

    // Soft-deleted accounts are hidden by every model query, so a DeletedAt
    // condition could otherwise only ever match nothing.
    const withDeleted = filtered.includes('DeletedAt');

    // The '*' is explicit: the join callback's select() below joins the user's column list and would narrow it.
    const query = userModel()
      .query()
      .select('*')
      .leftJoin(
        'Metadata',
        function () {
          // TODO: allow to inject custom meta props that need to be selected
          // eg. user:niceName, user:avatar etc.
          // this is used for filtering / sorting by custom meta props
          this.where('Key', 'user:niceName');
        },
        function () {
          this.select('Value', 'user:niceName');
        },
      )
      .populate(include)
      .take(limit)
      .skip(limit * (pagination?.page ?? 0))
      .order(sort.column, sort.order)
      .filter(filter?.filters ?? [], filter?.op, USER_FILTER);

    const countQuery = userModel()
      .query()
      .filter(filter?.filters ?? [], filter?.op, USER_FILTER);

    if (withDeleted) {
      query.withDeleted();
      countQuery.withDeleted();
    }

    // requireEveryUser decided for every row; the application's user model may be an @AccessResource.
    const [result, count] = await runAsSystem('users-http-list', async () => [await query, await countQuery.selectCount()] as const);

    return new Ok(
      result.map((x) =>
        x.dehydrateWithRelations({
          dateTimeFormat: 'iso',
        }),
      ),
      {
        Headers: [
          {
            Name: 'X-Total-Count',
            Value: count,
          },
        ],
      },
    );
  }

  /** Refuses with 400 a filter or a sort on a field that `fields: 'filter'` cuts from the answer. */
  protected refuseHiddenFields(filtered: readonly string[], sort: Sort<User>): void {
    const answered = compileFieldGlobs(decisionFields(this.Authz, this.Domains, authzStorage().getStore()?.AuthzDecision).read);

    const hidden = filtered.find((column) => !answered.allows(FILTERED_FIELD[column] ?? column));
    if (hidden !== undefined) {
      throw new InvalidArgument(`Column '${hidden}' is not answered by this list, so it cannot be filtered on`, hidden);
    }

    // Every plain list already shows the default order, so sorting by its column reveals nothing.
    if (sort.column !== DEFAULT_SORT && !answered.allows(sort.column)) {
      throw new InvalidArgument(`Column '${sort.column}' is not answered by this list, so it cannot be sorted by`, sort.column);
    }
  }

  /**
   * List assignable roles (admin)
   * Returns the configured roles the caller may grant at GLOBAL: those AuthzAdmin accepts in a
   * dry-run grant by the caller. Non-assignable roles and anything granting more than the caller
   * holds are left out, so a UI cannot offer an operation AuthzAdmin will refuse. The answer is about
   * the caller, not about any user, so any `users:read` grant reaches it.
   * @security cookieAuth
   * @returns {string[]} Role names the caller may assign
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:read`, or the caller is not a signed-in user
   */
  @Get('roles')
  @Access('users:read')
  public async assignableRoles(@CurrentPrincipal() caller: Principal) {
    return new Ok(await assignableRoles(userActor(caller)));
  }

  /**
   * Get user by UUID (admin)
   * Retrieves a single user record by UUID. Supports optional inclusion of related Metadata.
   * @security cookieAuth
   * @param user User UUID path parameter
   * @param include Relations to include: Metadata
   * @returns {User} User account with optional Metadata relation
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:read` on this user
   * @response 404 User not found
   */
  @Get(':user')
  @Access('users:read', { fields: 'filter' })
  public async getSingleUser(
    @CurrentPrincipal() caller: Principal,
    @Param() user: string,
    @Include(User, ['Metadata']) include: RelationName<User>[],
  ) {
    const found = await userRowFor(caller, 'users:read', () => userModel().query().where('Uuid', user).populate(include).first());
    return new Ok(found.dehydrateWithRelations({ dateTimeFormat: 'iso' }));
  }

  /**
   * Get user by login (admin)
   * Retrieves a single user record by login name. Supports optional inclusion of related Metadata.
   * @security cookieAuth
   * @param user User login name path parameter
   * @param include Relations to include: Metadata
   * @returns {User} User account with optional Metadata relation
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:read` on this user
   * @response 404 User not found
   */
  @Get('byLogin/:user')
  @Access('users:read', { fields: 'filter' })
  public async getByLogin(
    @CurrentPrincipal() caller: Principal,
    @Param() user: string,
    @Include(User, ['Metadata']) include: RelationName<User>[],
  ) {
    const found = await userRowFor(caller, 'users:read', () => userModel().query().where('Login', user).populate(include).first());
    return new Ok(found.dehydrateWithRelations({ dateTimeFormat: 'iso' }));
  }

  /**
   * Create user (admin)
   * Creates an inactive account without a password: `create()` sends the owner an invite to set
   * one, so nothing has to travel back through an administrator. Activate the account once they
   * have. `Role` takes one role name or a list of them, granted at GLOBAL through AuthzAdmin with
   * the caller as actor; one refused entry refuses the whole request and nothing is created.
   * When a step after the grants fails, the account exists: the answer is still 200 with the
   * account, plus `Incomplete: { resendInvite }` telling whether the invite must be sent again.
   * @security cookieAuth
   * @returns {User} Created user account
   * @response 400 Validation error — missing required fields, invalid format, an empty, unknown or non-assignable role, a reserved login, or a protected metadata key
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:create` on every user, the caller is not a signed-in user, or AuthzAdmin refused a requested role (escalation), or a hook of `users.create` or of the role change refused it (`action_refused` with its `code`)
   * @response 409 Login or email already in use, naming the clashing field in `parameter`
   */
  @Post('/')
  @UsersRateLimit('create')
  @Access('users:create')
  public async addUser(@CurrentPrincipal() caller: Principal, @Body() data: CreateUserDto) {
    const by = userActor(caller);
    await requireEveryUser(by, 'users:create');
    const roles = roleList(data.Role);

    try {
      const { User: created } = await this.asDuplicateResponse(() => asHttpRefusal(() => asActionRefusal(['users.create'], () => create({ Email: data.Email, Login: data.Login, Metadata: data.Metadata }, roles, by))));
      return new Ok(created.dehydrateWithRelations({ dateTimeFormat: 'iso' }));
    } catch (err) {
      if (!(err instanceof UserCreatedIncomplete)) {
        throw err;
      }

      // A retry would only get a 409: answer with the account that exists.
      const created = await loadUserAsSystem(err.data.user, 'users-http-created-row');
      if (!created) {
        throw err;
      }
      return new Ok({ ...created.dehydrateWithRelations({ dateTimeFormat: 'iso' }), Incomplete: { resendInvite: err.data.resendInvite } });
    }
  }

  /**
   * Update user (admin)
   * Partially updates a user account. All fields are optional — only provided fields are changed.
   * Metadata is NOT handled here; use the `/user/:uuid/metadata` routes.
   * `Role` takes one role name or a list of them and REPLACES the account's GLOBAL roles: one
   * AuthzAdmin batch, run as the caller, grants the added roles and revokes the ones left out, so
   * AuthzAdmin's guard decides escalation, self lockout and the last holder. A role the caller could not
   * grant is not taken away either. A replacement that takes the privileged permission from an account
   * must also leave another account in service holding it ({@link AccountGuard.assertCanDemote}).
   * The batch is checked before anything is written; a refused
   * role leaves the login and email untouched too. An empty list is refused rather than applied.
   * Changing an `Email` or `Login` also needs fresh authentication, the caller's own account
   * included (a login within authn.freshAuth.maxAgeSeconds, or the caller's password in the body
   * field `reauthPassword`): the password reset goes to that address. A caller enrolled in an MFA step also needs a second
   * factor verified within the same age to change their own `Email` (`fresh_mfa_required`). On another account the update
   * runs as authn's `authn.admin.credentials` action (action `password-reset`; users'
   * AuthzCredentialAdminRule: `users:credentials`, the target covered, no protected role).
   * Changing the caller's own `Email` does not write it: the address is kept pending and mailed a confirmation link
   * (`POST /auth/verify`), and the answer is `{ EmailPending }`, also when another account holds the address: its holder
   * is told instead. Another account's `Email` changes at once, unverified; the links mailed to the old address stop
   * working, and the new one is mailed a verify link when the old one was verified or
   * `authn.login.requireVerifiedAddress` is on. Both tell the old address.
   * @security cookieAuth
   * @param user User UUID path parameter
   * @response 200 User updated successfully; `{ EmailPending }` when the caller's own new email waits for confirmation
   * @response 400 Validation error — invalid field format, a reserved login, an empty role list or an unknown or non-assignable role
   * @response 401 Unauthorized — no signed-in principal, or a wrong `reauthPassword`
   * @response 403 Forbidden — no `users:update` on this user, the caller is not a signed-in user, AuthzAdmin refused the role change (a hook of it: `action_refused` with its `code`), the account guard refused it (own privilege, last active privileged account), no fresh authentication for an e-mail or login change (`fresh_auth_required`, `fresh_mfa_required`, `session_required`, `impersonating`), or the credential admin guard refused that change of another account (`forbidden`, `protected_role`, `escalation`)
   * @response 409 Login, or another account's new email, already in use, naming the clashing field in `parameter`
   * @response 404 User not found
   * @response 429 Too many email change requests for this account (Retry-After)
   */
  @Patch(':user')
  @Access('users:update')
  public async updateUser(@CurrentPrincipal() caller: Principal, @Param() user: string, @Body() data: UpdateUserDto, @Req() req: Request) {
    const by = userActor(caller);
    const target = await userRowFor(by, 'users:update', () => userModel().query().where('Uuid', user).populate('Metadata').first());
    const renamed = !!data.Login && data.Login !== target.Login;

    if (renamed) {
      assertLoginNotReserved(data.Login!);
    }

    // `data.Role` may be an ARRAY, and `[]` is truthy — so the presence check is
    // on the FIELD, not on the value.
    const next = data.Role !== undefined ? roleList(data.Role) : null;
    if (next && next.length === 0) {
      throw new InvalidArgument('Role must name at least one role', 'Role');
    }

    // The public password reset mails the address, and the login names the account at sign-in: changing either can hand
    // the account over, the caller's own to whoever holds a stale session of it. So it takes fresh auth, on another
    // account also authn-http's admin password reset action, before the account guard, the role dry run, the uniqueness
    // check and any write.
    const changesEmail = (data.Email ?? target.Email) !== target.Email;
    const changesIdentity = changesEmail || (data.Login ?? target.Login) !== target.Login;
    const own = target.Uuid === by.id;
    const ownEmail = own && changesEmail;
    if (changesIdentity) {
      const stale = await this.identityChangeRefusal(req, by, ownEmail);
      if (stale) {
        return stale;
      }
    }
    // FreshAuth took it out of req.body only; the DTO keeps its own copy.
    delete (data as { reauthPassword?: unknown }).reauthPassword;

    // Proves the new mailbox and tells the old one first.
    const pendingEmail = ownEmail ? data.Email : undefined;
    const update = () => this.applyUpdate(by, target, data, next, renamed, pendingEmail);
    // users' rule refuses the caller's own account.
    const requested = await (changesIdentity && !own ? withCredentialAdmin(this.CredentialAdmin, by, target.Uuid, 'password-reset', update) : update());

    return updateAnswer(requested);
  }

  private async identityChangeRefusal(req: Request, by: Principal, ownEmail: boolean) {
    // A step may mail its codes to the caller's own address.
    if (ownEmail) await assertRecentMfa(req, by, this);
    return await freshAuthRefusal(req, this);
  }

  /**
   * The role check, the uniqueness check and the writes of {@link updateUser}, once its gates passed. A `pendingEmail` is
   * asked for instead of written; a throttled request writes nothing.
   */
  private async applyUpdate(by: Principal, target: User, data: UpdateUserDto, next: string[] | null, renamed: boolean, pendingEmail?: string): Promise<EmailChangeResult | undefined> {
    const email = pendingEmail === undefined ? data.Email : undefined;
    let commands: AuthzCommand[] = [];
    if (next) {
      const current = await target.globalRoles();
      commands = replacementCommands(target.Uuid, current, next);

      if (current.some((r) => !next.includes(r))) {
        await this.AccountGuard.assertCanDemote(by, target, current.filter((r) => next.includes(r)));
      }
    }

    await executeAsActor(by, commands, { reason: 'users-http:update', dryRun: true });

    if (renamed || (email && email !== target.Email)) {
      await this.asDuplicateResponse(() => assertUserUnique(data.Login !== target.Login ? data.Login : undefined, email !== target.Email ? email : undefined, target.Id));
    }

    const requested = pendingEmail === undefined ? undefined : await asActionRefusal(['users.email.change'], () => requestEmailChange(target, pendingEmail, by));
    if (requested?.status === 'throttled') return requested;

    const previous = { Login: target.Login, Email: target.Email, EmailVerifiedAt: target.EmailVerifiedAt };
    await this.asDuplicateResponse(() => asActionRefusal(['users.update'], () => updateUser(target, { Login: data.Login ?? target.Login, Email: email ?? target.Email })));

    try {
      await executeAsActor(by, commands, { reason: 'users-http:update' });
    } catch (err) {
      // The identity row and the role batch share no transaction: put the row back when the batch fails.
      const moved = target.Email !== previous.Email;
      target.Login = previous.Login;
      target.Email = previous.Email;
      target.EmailVerifiedAt = previous.EmailVerifiedAt;
      await target.update();
      if (moved) await voidMailedSecrets(target);
      throw err;
    }

    if (target.Email !== previous.Email) {
      await this.askToVerify(target, !!previous.EmailVerifiedAt);
    }
    return requested;
  }

  /**
   * A signed-out user cannot ask for a verify link, so a new address whose verified mark matters gets one here. A failure
   * or a throttled request is only logged: the change is stored.
   */
  private async askToVerify(target: User, wasVerified: boolean): Promise<void> {
    if (!wasVerified && this.RequireVerifiedAddress !== true) return;

    try {
      const asked = await this.Passwords?.requestVerification?.(userRef(target.Uuid), { now: new Date(), purpose: 'request' });
      if (asked?.status === 'throttled') {
        this.Log.warn({ userUuid: target.Uuid, retryAfterSeconds: asked.retryAfterSeconds }, 'The verify mail of user ${userUuid} was not sent: too many requests, try again in ${retryAfterSeconds} s');
      }
    } catch (err) {
      this.Log.warn({ userUuid: target.Uuid, errorClass: errorClassOf(err) }, 'The verify mail of user ${userUuid} was not requested: ${errorClass}');
    }
  }

  /**
   * Delete user (admin)
   * Soft-deletes the account (`DeletedAt` is stamped, the row is kept) and destroys every
   * session it holds, so a deleted user stops acting immediately rather than when their
   * cookie happens to expire. Ending every session of the target is what authn-http's
   * `DELETE /authn/admin/users/:uuid/sessions` does, so this asks what it asks: fresh authentication
   * (a login within authn.freshAuth.maxAgeSeconds, or the caller's password in the body field
   * `reauthPassword`), then authn's `authn.admin.credentials` action with its action `sessions` (users'
   * AuthzCredentialAdminRule: `users:credentials`, the target covered, no protected role, never the caller's own
   * account), before the account guard and any write. A restore gives access back and asks neither.
   * @security cookieAuth
   * @param user User UUID path parameter
   * @response 200 User deleted
   * @response 401 Unauthorized — no signed-in principal, or a wrong `reauthPassword`
   * @response 403 Forbidden — no `users:delete` on this user, the caller is not a signed-in user, no fresh authentication (`fresh_auth_required`, `fresh_mfa_required`, `session_required`, `impersonating`), refused by the credential admin guard (`forbidden`, the caller's own account included, `protected_role`, `escalation`), or by the account guard (last privileged account), or a `users.delete` hook refused it (`action_refused` with its `code`)
   * @response 404 User not found
   */
  @Del(':user')
  @UsersRateLimit('security')
  @Access('users:delete')
  public async removeUser(@CurrentPrincipal() caller: Principal, @Param() user: string, @Req() req: Request, @Body() _body?: ReauthPasswordDto) {
    const by = userActor(caller);
    const stale = await freshAuthRefusal(req, this);
    if (stale) {
      return stale;
    }
    const target = await userRowFor(by, 'users:delete', () => userModel().query().where('Uuid', user).populate('Metadata').first());

    await withCredentialAdmin(this.CredentialAdmin, by, target.Uuid, 'sessions', () => asActionRefusal(['users.delete'], () => deleteUser(target, by)));

    return new Ok();
  }

  /**
   * Make an invitation link (admin)
   * Answers the link an invited user sets the first password with, for the caller to pass on: `{ url, expiresAt, mailed }`.
   * It is answered once and cannot be read again; asking again makes a new link and voids the one before, a mailed one
   * included. With `mail` the owner is also sent the same link. Whoever holds the link can set the password, so this asks
   * what authn-http's `POST /authn/admin/users/:uuid/password-reset` asks: fresh authentication (a login within
   * authn.freshAuth.maxAgeSeconds, or the caller's password in the body field `reauthPassword`), then authn's
   * `authn.admin.credentials` action with its action `password-reset` (users' AuthzCredentialAdminRule:
   * `users:credentials`, the target covered, no protected role, never the caller's own account).
   * @security cookieAuth
   * @param user User UUID path parameter
   * @returns {InviteLink} The link, when it expires and whether it was mailed
   * @response 400 The account does not wait for an invitation
   * @response 401 Unauthorized — no signed-in principal, or a wrong `reauthPassword`
   * @response 403 Forbidden — no `users:update` on this user, the caller is not a signed-in user, no fresh authentication (`fresh_auth_required`, `session_required`, `impersonating`), refused by the credential admin guard (`forbidden`, the caller's own account included, `protected_role`, `escalation`), or an `authn.password.invite` hook refused it (`action_refused` with its `code`)
   * @response 404 User not found, or the PasswordService hands out no links (`not_found`)
   */
  @Post(':user/invite')
  @UsersRateLimit('security')
  @Access('users:update')
  public async inviteUser(@CurrentPrincipal() caller: Principal, @Param() user: string, @Body() data: InviteUserDto, @Req() req: Request) {
    const by = userActor(caller);
    const passwords = this.Passwords;
    if (!passwords?.inviteLink) {
      throw withProblemFields(new ResourceNotFound('the invite route is off: the PasswordService hands out no invitation links'), { error: 'not_found' });
    }
    const inviteLink = passwords.inviteLink.bind(passwords);

    const stale = await freshAuthRefusal(req, this);
    if (stale) {
      return stale;
    }
    const target = await userRowFor(by, 'users:update', () => userModel().query().where('Uuid', user).first());

    const link = await withCredentialAdmin(this.CredentialAdmin, by, target.Uuid, 'password-reset', () =>
      asActionRefusal(['authn.password.invite'], () => inviteLink(userRef(target.Uuid), { now: new Date(), purpose: 'request', ...auditClient(req) }, { actor: { type: by.type, id: by.id }, mail: data?.mail === true })),
    );

    return new Ok(link, { Headers: [NO_STORE] });
  }

  /**
   * Restore a deleted user (admin)
   * Clears `DeletedAt` on a soft-deleted account. The account keeps its previous
   * `IsActive` state — restoring is not activating. Any caller that may delete every user may restore, an API key or a
   * service included, as for activate and unban.
   * @security cookieAuth
   * @param uuid User UUID path parameter
   * @response 200 User restored
   * @response 400 User is not deleted
   * @response 401 Unauthorized — no signed-in principal
   * @response 403 Forbidden — no `users:delete` on every user, or a `users.restore` hook refused it (`action_refused` with its `code`)
   * @response 404 User not found
   */
  @Patch(':uuid/restore')
  @UsersRateLimit('security')
  @Access('users:delete')
  public async restoreUser(@CurrentPrincipal() caller: Principal, @Param() uuid: string) {
    // withDeleted: every model query filters soft-deleted rows out by default, and that is the one row this route exists for.
    const user = await everyUserRow(caller, 'users:delete', () => userModel().query().withDeleted().where('Uuid', uuid).first());

    await asActionRefusal(['users.restore'], () => restoreUser(user, caller));

    return new Ok();
  }

  /**
   * Runs `work`, answering rbac's {@link UserAlreadyExists} as a 409.
   *
   * `parameter` names the taken fields, one ajv-style entry each, so that a form can mark the input.
   */
  protected async asDuplicateResponse<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof UserAlreadyExists)) {
        throw err;
      }

      const clashes = (err.data as { fields?: string[] })?.fields ?? [];

      throw withProblemFields(new ResourceDuplicated(err.message), {
        parameter: clashes.map((field) => ({
          instancePath: `/${field}`,
          keyword: 'duplicate',
          params: { field },
          message: `${field} already in use`,
        })),
      });
    }
  }
}
