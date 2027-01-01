import { DateTime } from 'luxon';
import { ModelBase, Primary, Connection, Model, CreatedAt, SoftDelete, HasMany, Hidden, DateTime as DT, QueryScope, Sortable, ISelectQueryBuilder, IWhereBuilder, MetadataRelation, IDehydrateOptions, ModelDataWithRelationData } from '@spinajs/orm';
import { UserMetadataBase } from './UserMetadata.js';
import { globalRoleHoldersQuery, globalRolesOf } from '../role-assignments.js';
import { MetadataNotPopulated } from '../exceptions.js';
import { v4 as uuidv4 } from 'uuid';
import { _check_arg, _gt, _is_array_of, _non_nil, _is_email, _non_empty, _trim, _is_number, _or, _is_string, _to_int, _default, _is_uuid, _max_length, _min_length, _is_object } from '@spinajs/util';
import _ from 'lodash';

// Without a role nobody matches, and `whereNotGlobalRole()` would list every user.
function roleNames(roles: string | string[]): string[] {
  const names: string[] = _check_arg(_non_empty(), _is_array_of(_is_string(_trim(), _non_empty())))([roles].flat(), 'roles');
  return names;
}

export class UserQueryScopes implements QueryScope {
  /**
   *
   * Finds users with specified metadata key and value. If user has more metadata and one of them is matching it will be included as well
   *
   * @param key metada key
   * @param value metadata value
   * @returns
   */
  public whereMetadata<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, key: string, value: any): B {
    const k = _check_arg(_or(_is_object(_non_nil()), _is_string(_trim(), _non_empty())))(key, 'key');
    const v = _check_arg(_non_nil())(value, 'value');

    return this.whereExist('Metadata', function () {
      this.where('Key', k);
      this.where('Value', v);
    });
  }

  public whereUser<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, userOrEmail: User | string): B {
    const u: User | string = _check_arg(_or(_is_object(_non_nil()), _is_string(_trim(), _non_empty())))(userOrEmail, 'userOrEmail');

    return this.where('Email', u instanceof User ? u.Email : u);
  }

  public async checkIsBanned(this: ISelectQueryBuilder<User[]> & UserQueryScopes) {
    const banned = await this.clearColumns()
      .whereExist<UserMetadataBase>('Metadata', function () {
        this.where('Key', USER_COMMON_METADATA.USER_BAN_IS_BANNED);
        this.where('Value', 'true');
      })
      .selectCount();

    return banned > 0;
  }

  public async checkIsActive(this: ISelectQueryBuilder<User[]> & UserQueryScopes) {
    const active = await this.clearColumns().where('IsActive', true).selectCount();
    return active > 0;
  }

  public notDeleted<B extends IWhereBuilder<User> & UserQueryScopes>(this: B): B {
    return this.where({
      DeletedAt: null,
    });
  }

  /**
   * Fetch users that are active and not deleted. Banned users are not excluded: the ban lives in metadata.
   */
  public isActiveUser<B extends IWhereBuilder<User> & UserQueryScopes>(this: B): B {
    return this.where({
      IsActive: true,
      DeletedAt: null,
    });
  }

  /** Users holding any of `roles` as a live GLOBAL assignment; subject sets are not expanded. */
  public whereGlobalRole<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, roles: string | string[]): B {
    return this.whereIn('Uuid', globalRoleHoldersQuery(User.query().Driver, roleNames(roles)));
  }

  /** Users holding none of `roles` as a live GLOBAL assignment; subject sets are not expanded. */
  public whereNotGlobalRole<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, roles: string | string[]): B {
    return this.whereNotIn('Uuid', globalRoleHoldersQuery(User.query().Driver, roleNames(roles)));
  }

  public whereEmail<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, email: string): B {
    email = _check_arg(_trim(), _non_empty(), _is_email())(email, 'email');

    return this.where({
      Email: email,
    });
  }

  public whereLogin<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, login: string): B {
    login = _check_arg(_trim(), _non_empty())(login, 'login');

    return this.where({
      Login: login,
    });
  }

  public whereUuid<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, uuid: string): B {
    uuid = _check_arg(_trim(), _is_uuid())(uuid, 'uuid');

    return this.where({
      Uuid: uuid,
    });
  }

  /**
   * Tries to get user by ONE OF:
   *  - UUID
   *  - EMAIL
   *  - LOGIN
   *  - ID
   *
   * @param identifier - login ,email, uuid or id
   * @returns
   */
  public whereAnything<B extends IWhereBuilder<User> & UserQueryScopes>(this: B, identifier: string | number): B {
    identifier = _check_arg(_or(_is_number(_gt(0)), _is_string(_trim(), _non_empty())))(identifier, 'identifier');

    // NOTE: `_to_int()` used to sit in the check list above, and parseInt()
    // happily turns "9f8e7d6c-…" into 9 — so every uuid ( or login ) starting
    // with a digit was looked up as an Id and simply not found. Only a string
    // that is a number END TO END may be treated as an id.
    const id = typeof identifier === 'number' ? identifier : /^\d+$/.test(identifier) ? Number.parseInt(identifier, 10) : null;

    if (id !== null) {
      return this.where('Id', id);
    }

    // a group: a bare OR would also match users the other conditions of the query exclude
    return this.where(function () {
      const key = String(identifier);
      this.where('Uuid', key).orWhere('Email', key).orWhere('Login', key);
    });
  }
}

/**
 * Common user metadata keys
 */
export enum USER_COMMON_METADATA {
  /** BAN RELATED META KEYS  */
  USER_BAN_IS_BANNED = 'user:ban:is_banned',
  USER_BAN_START_DATE = 'user:ban:start_date',
  USER_BAN_DURATION = 'user:ban:duration',
  USER_BAN_REASON = 'user:ban:reason',

  /** USER GENERAL INFO */

  USER_AVATAR = 'user:avatar',
  USER_PHONE = 'user:phone',
  USER_NEWSLETTER_ENABLED = 'user:newsletter:enabled',

  /** 2fa token */

  USER_2FA_TOKEN = 'user:2fa:token',

  /** Reset password */

  // is reset password in progress
  USER_PWD_RESET = 'user:pwd:reset',
  // start date of reset password
  USER_PWD_RESET_START_DATE = 'user:pwd_reset:start_date',
  // wait time for reset password
  USER_PWD_RESET_WAIT_TIME = 'user:pwd_reset:wait_time',
  // reset password token
  USER_PWD_RESET_TOKEN = 'user:pwd_reset:token',
  // reset password last succesyfull  attempt
  USER_PWD_RESET_LAST_ATTEMPT = 'user:pwd_reset:last_attempt',

  /**
   * Set by `create()` on an account created without a password, burned when the
   * invite is redeemed. It marks an account that has never been activated and is
   * waiting for its owner to set the first password — which is the only case where a
   * reset may touch an inactive user.
   */
  USER_INVITE_PENDING = 'user:invite:pending',

  /** The address `requestEmailChange()` was asked for, until a link mailed there confirms it. */
  USER_EMAIL_PENDING = 'user:email:pending',

  /** Login throttling */

  // consecutive failed login attempts since the last success
  USER_LOGIN_ATTEMPTS = 'user:login:attempts',
  // ISO instant until which authentication is refused for this account
  USER_LOGIN_LOCKED_UNTIL = 'user:login:locked_until',
}

/**
 * Metadata that decides whether somebody gets INTO an account, and therefore must
 * never travel out of one — not to the account owner and not to an administrator
 * reading the record through the API.
 *
 * `user:pwd_reset:token` is the sharp one: it is a bearer credential for
 * `POST /auth/password/reset`, and the reset can be requested for anybody without
 * being logged in at all. Handing it back in a user payload turns "read a user"
 * into "take over that user". Ban and lockout state are here for a smaller reason
 * — they tell an attacker exactly how much of the throttle they have burned.
 *
 * Applied to {@link UserMetadataBase._hiddenKeys} by the rbac bootstrapper, so it
 * covers every `dehydrateWithRelations` in every package. Keys that a client
 * legitimately needs ( avatar, phone, ... ) are deliberately absent.
 */
export const USER_SECURITY_METADATA_KEYS: string[] = [USER_COMMON_METADATA.USER_2FA_TOKEN, USER_COMMON_METADATA.USER_PWD_RESET, USER_COMMON_METADATA.USER_PWD_RESET_TOKEN, USER_COMMON_METADATA.USER_PWD_RESET_START_DATE, USER_COMMON_METADATA.USER_PWD_RESET_WAIT_TIME, USER_COMMON_METADATA.USER_PWD_RESET_LAST_ATTEMPT, USER_COMMON_METADATA.USER_INVITE_PENDING, USER_COMMON_METADATA.USER_EMAIL_PENDING, USER_COMMON_METADATA.USER_BAN_IS_BANNED, USER_COMMON_METADATA.USER_BAN_START_DATE, USER_COMMON_METADATA.USER_BAN_DURATION, USER_COMMON_METADATA.USER_BAN_REASON, USER_COMMON_METADATA.USER_LOGIN_ATTEMPTS, USER_COMMON_METADATA.USER_LOGIN_LOCKED_UNTIL];

/**
 * Key prefixes of account security state (2FA secrets, reset and invite tokens, throttle and ban
 * state, a pending email change). The generic metadata API neither writes nor shows a key under them (design A12).
 */
export const USER_RESERVED_METADATA_PREFIXES: readonly string[] = Object.freeze(['2fa:', 'user:2fa:', 'user:pwd_reset:', 'user:pwd:', 'user:login:', 'user:ban:', 'user:invite:', 'user:email:']);

/**
 * Whether a metadata key falls under {@link USER_RESERVED_METADATA_PREFIXES}.
 *
 * The database compares keys by its collation. MySQL's default ones ignore case, width,
 * accents and invisible characters, so `2FA:Token`, `２fa:token` or `2fá:token` address the
 * `2fa:token` row. The key is folded the same way before the prefix check. A collation may
 * fold more than this; callers that address stored rows check the stored key as well.
 */
export function isReservedMetadataKey(key: string): boolean {
  const folded = String(key)
    .normalize('NFKD')
    .replace(/[\p{M}\p{Default_Ignorable_Code_Point}]/gu, '')
    .trim()
    .toLowerCase();
  return USER_RESERVED_METADATA_PREFIXES.some((prefix) => folded.startsWith(prefix));
}

/**
 * `users.Password` of an account that has no password yet (an invited one). The column is NOT NULL and the
 * ORM refuses an empty string there; no hash starts with '!', like authn-local's '!expired' marker.
 */
export const NO_PASSWORD = '!none';

/** Login of the framework's system account. */
export const SYSTEM_LOGIN = '__system__';

/**
 * Logins of the form `__name__` belong to accounts the framework seeds, so `create()` refuses them: a user who
 * registered `__system__` would otherwise be the system account. NFKC folds the full-width underscore a database
 * collation may treat as `_`.
 */
export function isReservedLogin(login: string): boolean {
  return /^__.*__$/s.test(String(login).normalize('NFKC'));
}

/**
 * Base model for users used by auth and ACL system
 *
 * To add / extend fields simply extend this model and register as default user model in ACL service
 */
@Connection('default')
@Model('users')
export class UserBase extends ModelBase<UserBase> {
  public static readonly _queryScopes: UserQueryScopes = new UserQueryScopes();

  public constructor(data?: Partial<User>) {
    super(data);

    this.Uuid = _check_arg(_default(uuidv4()))(this.Uuid, 'uuid');
  }

  /**
   * Hidden so the internal row id never leaves the process: it would let a client predict user
   * ids and count the users. `Uuid` is what identifies a user to the outside world.
   */
  @Primary()
  @Hidden()
  public Id!: number;

  @Sortable()
  public Uuid!: string;

  @Sortable()
  public Email!: string;

  /**
   * Hashed password for user. Never dehydrated, and never advertised on a response schema.
   */
  @Hidden()
  public Password!: string;

  /**
   * Displayed name ( for others to see )
   */
  @Sortable()
  public Login!: string;

  /**
   * User creation date
   */
  @CreatedAt()
  @Sortable()
  public CreatedAt!: DateTime<true>;

  /**
   * Registration date. User is registered when clicked confirmation link sended to provided email.
   */
  @DT()
  public RegisteredAt!: DateTime<true>;

  /**
   * When the current password was set (`UserPasswordStateHook`, after authn-local's flows); null: none recorded. Hidden like
   * `Password`: credential state, not profile data.
   */
  @DT()
  @Hidden()
  public PasswordSetAt!: DateTime;

  /**
   * When the owner proved the address `Email` reached them (a verify link or a mailed invite), or an administrator vouched for it
   * with an invitation link; null: not verified.
   */
  @DT({ nullable: true })
  public EmailVerifiedAt!: DateTime | null;

  /**
   * User deletion date
   */
  @SoftDelete({ nullable: true })
  @Sortable()
  public DeletedAt!: DateTime | null;

  @DT()
  @Sortable()
  public LastLoginAt!: DateTime;

  /**
   * Account is fully active (eg. passed registration)
   * Do not use it to ban users, active user still can have banned status
   */
  @Sortable()
  public IsActive!: boolean;

  /**
   * User additional information. Can be anything
   *
   * We use unsafe model couse its relation. It will only load meta related
   * to owner user anyway
   */
  @HasMany(UserMetadataBase, {
    foreignKey: 'user_id',
  })
  public Metadata!: MetadataRelation<UserMetadataBase, User>;

  public get IsBanned(): boolean {
    if (this.Metadata[USER_COMMON_METADATA.USER_BAN_IS_BANNED] !== true) {
      return false;
    }

    const start = this.Metadata[USER_COMMON_METADATA.USER_BAN_START_DATE];
    const duration = this.Metadata[USER_COMMON_METADATA.USER_BAN_DURATION];

    // no start/duration recorded -> treat as a permanent ban
    if (!start || duration === null || duration === undefined) {
      return true;
    }

    const startDt = start instanceof DateTime ? start : DateTime.fromISO(String(start));
    if (!startDt.isValid) {
      return true;
    }

    // ban is still active only until start + duration (seconds) elapses
    return startDt.plus({ seconds: Number(duration) }) > DateTime.now();
  }

  /**
   * Whether the account may act: not deleted, active and not banned.
   * @throws MetadataNotPopulated for an active user read without `Metadata`: it would pass as not banned
   */
  public canAct(): boolean {
    if (this.DeletedAt || !this.IsActive) {
      return false;
    }

    if (this.Metadata?.Populated !== true) {
      throw new MetadataNotPopulated('User metadata not loaded', { user: this.Uuid });
    }

    return !this.IsBanned;
  }

  /** Roles assigned to this user itself at GLOBAL now; subject sets are not expanded. Read on every call. */
  public globalRoles(): Promise<string[]> {
    return globalRolesOf(this.Uuid);
  }

  public dehydrateWithRelations(options?: IDehydrateOptions): ModelDataWithRelationData<this> {
    const base = super.dehydrateWithRelations(options) as any as ModelDataWithRelationData<UserBase>;

    // Every reserved prefix, fail safe, plus what an application adds to _hiddenKeys. This hides 2fa:enabled too:
    // MFA status comes from authn's MFA routes.
    if (base.Metadata) {
      base.Metadata = base.Metadata.filter((m) => !isReservedMetadataKey(m.Key) && !UserMetadataBase._hiddenKeys.includes(m.Key)) as any;
    }

    return base as any;
  }

  // this.query(), not UserBase.query(): the receiver class must build the query so subclasses registered as RbacUserModel are honoured
  public static getByLogin(login: string) {
    login = _check_arg(_trim(), _non_empty())(login, 'login');

    return this.query().whereLogin(login).first();
  }

  public static getByEmail(email: string) {
    email = _check_arg(_trim(), _non_empty(), _is_email())(email, 'email');

    return this.query().whereEmail(email).first();
  }

  public static getByUuid(uuid: string) {
    uuid = _check_arg(_trim(), _is_uuid())(uuid, 'uuid');

    return this.query().whereUuid(uuid).first();
  }

  /**
   * Tries to get user by any identifier
   *
   * @param identifier login, email, id or uuid
   * @returns
   */
  public static getByAnything(identifier: string | number) {
    return this.query().whereAnything(identifier).first();
  }
}

/**
 * Class defined for ORM resource support
 */
@Connection('default')
@Model('users')
export class User extends UserBase {}
