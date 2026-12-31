# Removed names

This page lists names of 3.x that Node, a library or another SpinaJS function replaces. It is not every name that is gone: others moved or went with their feature, and the compiler finds those. The transform [`removed-names`](02-v4-transforms.md#removed-names) writes a TODO above each import of one; you change the code by hand.

The compiler does not find a name in a configuration file: see [Names in configuration files](#names-in-configuration-files).

## `@spinajs/util`

| Removed | Write instead |
| --- | --- |
| `_chain`, `_pipe`, `_use`, `_tap`, type `ChainStep` | An `async` function that awaits each step |
| `_map`, `_zip`, `_all`, `_filter` | `await Promise.all(list.map((x) => step(x)))`, then `filter()` for `_filter` |
| `_race` | `Promise.race([...])` |
| `_reduce`, `_sequence` | `for ... of` with `await` |
| `_batch(n)` | `chunk(list, n)` |
| `_catch`, `_catchFilter`, `_catchValue`, `_catchException`, `_fallback`, `_tapError`, `_finally` | `try` / `catch` / `finally`. Await inside `try`: `return await load()` |
| `_either`, `_when`, `_unless` | `if`. Await an async condition: `if (await isAllowed(user))` |
| `_or_else(d)` | `?? d`; for a function that makes the default `?? (await fn())` |
| `_to_array()` | `toArray(v)`; it returns `[]` for `null` and `undefined` |
| `assert(ok, text)` | `if (!ok) throw new InvalidOperation(text)` |
| `assertNonNull`, `assertNonNil`, `assertString`, `assertNonEmptyString`, `assertNumber`, `assertArray`, `assertObject` | `if (...) throw new InvalidArgument(...)`, or `_check_arg(...)`. Not `node:assert`, which throws another error class |
| `_min(n)`, `_max(n)` | `_is_number(_gte(n))`, `_is_number(_lte(n))`; `_gte` alone lets a text pass |
| `_one_of(list)` | `_contains(list)` |
| `_glob_match('*.ts')` | `_reg_match(/^.*\.ts$/)` |
| `_is_map`, `_is_instance_of`, `_contains_key` | `_custom((v) => v instanceof Map)` and the like |
| `_to_upper`, `_to_float` | `_convert((v) => ...)`, for a number with `_non_NaN()` after it |
| `deepEqual(a, b)`, type `DeepEqualOptions` | `isDeepStrictEqual(a, b)` of `node:util` |
| `copyPlainData(v)`, type `CopyPlainDataOptions` | `structuredClone(v)`. Check untrusted input first with `unsafeKeyIn(v)` |
| `deepMerge(a, b)`, type `DeepMergeOptions` | `mergeWith` of lodash with a customizer. `_.merge` changes `a` and mixes arrays by position |
| `groupBy(rows, f)` | `Map.groupBy(rows, f)`; needs `"lib": ["ES2024"]` in `tsconfig.json` |
| `tryGetHashSync(map, key, make)` | `getOrInsert(map, key, make)` |
| `nextTick()` | `await setImmediate()` of `node:timers/promises` |
| `isFunction(v)` | `typeof v === 'function'` |
| `allMaybe(values)` | `await Promise.all(values)` |
| `reachable`, `describeValue` | A function of your own |

## `@spinajs/fs`

Every function with an underscore is gone. Most take the same arguments without it: `_read`, `_write`, `_append`, `_copy`, `_move`, `_rename`, `_rm`, `_mkdir`, `_list`, `_stat`, `_dirExists`, `_isDir`, `_download`, `_upload`, `_hash`, `_fileHash`, `_fileInfo`, `_zip`, `_unzip`.

| Removed | Write instead |
| --- | --- |
| `_fs(name)()` | `getFs(name)` |
| `_exists(...)()`, `_isOfType(...)()`, `_isOfMimetype(...)()`, `_readFile(...)()` | `exists(...)`, `isOfType(...)`, `isOfMimetype(...)`, `readFile(...)` |

## `@spinajs/orm`

| Removed | Write instead |
| --- | --- |
| `getEntity(id, User)`, `_getEntity` | `User.get(id)`; for a model `model.fresh()` |
| `updateModel`, `_update` | `model.update(data)`; it returns the result, not the model |
| `insertOrUpdateModel`, `_insertOrUpdate` | `model.insertOrUpdate()` |
| `deleteModel`, `_delete` | `model.destroy()`; it does not throw when the row is already gone |
| `_insert()(model)` | `insertModel(model)` |
| `insertChunked(driver, table, rows)` | `driver.insert().into(table).values(rows)`; it refuses an empty list |
| `deleteChunked`, `DeleteChunkedOptions`, `IN_CHUNK` | A loop over `chunk(values, 1000)` with one delete query each |
| `whereInGroups` | `query.whereAny(...)` with one branch per group |
| `purgeBatch`, `PurgeBatchOptions` | A select of the keys with `take(limit)`, then a delete with the same condition |
| `bumpVersionRow` | An insert with `orIgnore()`, then an update with `increment(column)` |
| `@ForwardBelongsTo`, `forwardRef`, `IForwardReference` | `@BelongsTo('User')` with the name of the class |
| `_descriptor(model)` | `extractModelDescriptor(model)` |
| `SelectQueryBuilderC` | `SelectQueryBuilder` |
| `JoinQueryCompiler`, `ITransaction`, `SCHEMA_SYMBOL`, `PartialModel`, `NonFunctionPropertyNames` | Nothing; they had no effect |

## Other packages

| Package | Removed | Write instead |
| --- | --- | --- |
| `cli` | `CommanderArgument` | `Argument` of `commander` |
| `cli` | `Help`, `createCommand`, `createOption`, `createArgument`, types `ExecutableCommandOptions`, `OptionValues`, `OptionValueSource`, `HookEvent`, `OutputConfiguration`, `ParseOptions` | The same name of `commander`; add it to your dependencies |
| `configuration` | `_cfg(path)` | `() => cfg(path)` |
| `configuration` | `service`, `_service` | `resolveNamedService(DI.RootContainer, path, Type)`; the value at `path` must be a string |
| `configuration` | `merge(to, from)`, `mergeArrays` | `mergeConfig(to, from, 'concat')`; it keeps equal array items |
| `configuration`, `configuration-common` | `IFrameworkVersion` | A type of your own |
| `di` | `_resolve(Type)` | `() => DI.resolve(Type)` |
| `di` | `uniqBy(list, comparator)` | `uniqueBy(list, key)` of `@spinajs/util` |
| `email` | `_emailSend`, `_emailDeferred` | `emailSend`, `emailDeferred` |
| `email` | `BlackHoleEmailTransport` | `BlackHoleEmailSender` |
| `email-verification` | `LruCache` | `LruTtlCache` of `@spinajs/util`: `new LruTtlCache({ maxEntries })`, `set(key, value, { ttlMs })` |
| `email-verification` | `withTimeout` | `withTimeout` of `@spinajs/util`, with the same arguments |
| `http` | `UuidVersion` | Nothing; `@Uuid()` accepts every version |
| `http` | `markStage`, `toErrorDescriptor` | Nothing; list an error handler in `http.errors.handlers` |
| `orm-postgres` | `toPositionalParameters` | `$1`, `$2` in the statement |
| `orm-postgres` | `PostgresJsonValueConverter` | `JsonValueConverter` of `@spinajs/orm` |
| `orm-postgres`, `orm-sqlite` | `PostgresOnDuplicateQueryCompiler`, `SqliteOnDuplicateQueryCompiler` | `SqlOnConflictQueryCompiler` of `@spinajs/orm-sql` |
| `orm-sql` | `escapeQualifiedIdentifier(name)` | `quoteQualified(name)` of the connection's `IdentifierQuoter` |
| `orm-sqlite` | `SqliteOrderByCompiler` | `SqlOrderByQueryCompiler` of `@spinajs/orm-sql` |
| `queue` | `_ev(message)` | `() => ev(message)` |
| `reflection` | `TypescriptCompiler` | `ts.createSourceFile()` of `typescript` |
| `users` | `_user`, `_get_user` | `getUser(id)` |
| `users` | `_get_users_by_role`, `_user_update`, `_user_email`, `_get_user_meta`, `_set_user_meta` | `getUsersByRole`, `updateUser`, `sendUserEmail`, `getUserMeta`, `setUserMeta`; the user is the first argument |
| `users` | `_user_ev(Event)(user)` | `ev(new Event(user))` of `@spinajs/queue` |
| `users` | `getUserUnsafe`, `_user_unsafe` | `loadUserAsSystem(uuid, reason)`. It takes only a uuid and returns `undefined` for no user, where the old function threw. For an id, a login or an email: `runAsSystem(reason, () => getUser(identifier))`. The compiler does not find an id or a login passed as text |

## Members

The compiler finds these, except an override in a subclass of one of these stores. It can still compile, but nothing calls it: the store connects with the plain options, or creates its table without your changes. The transform marks these overrides, and none of the other members.

- `RedisSessionStore`: `createClient()`
- `RedisEmailVerificationStore`: `createClient()`, `clientOptions()`
- `DynamoDbSessionProvider`: `checkSessionTable()`, `createSessionTable()`

| Removed | Write instead |
| --- | --- |
| `getSignedUrl(path, until)` of a file provider | `signedUrl(path, { until })` |
| `ValidationFailed.getExpectedSchema()` | `schema` |
| `createClient()`, `clientOptions()`, `Client`, `run()`, `exec()` of `RedisEmailVerificationStore` | A [subclass of `RedisEmailVerificationConnection`](../email-verification-redis/recipes/01-share-verdicts-and-lists-across-instances.md#variations) for the first two; `Connection.run()`, `Connection.transaction()`. The compiler may miss an old `createClient()` or `clientOptions()`: nothing calls it any more |
| Assigning `StrictValidator` in a subclass of `DataValidator` | Override `createAjv(options)` |
| `InternalType` of a route, `RouteType.FILE`, the second argument of `@Uuid()` | `Type`, `RouteType.GET`, nothing |
| `comment()`, `charset()` of a table in a migration | Delete the call; it had no effect |
| `DefaultMigrationService.applied()` | `status(units)` |
| `IdentityMap.has()`, `Size`, `clear()` | `get(model, pk) !== undefined`; a new map |
| `joinMode` of `@HasManyToMany`, `IRelationDescriptor.JoinMode` | Nothing; delete it |
| `createClient()`, `RedisConfig`, `exec()` of `RedisSessionStore` | [`createClient()` of `RedisSessionConnection`](../session-provider-redis/03-extending-the-redis-store.md#redis-connection-redissessionconnection), its `Options`, `Connection.transaction()` |
| `checkSessionTable()`, `createSessionTable()` of `DynamoDbSessionProvider` | Create the table with infrastructure code and set [`authn.session.aws.createTable`](../session-provider-dynamodb/02-client-and-table-provisioning.md) to `false` |
| `createTable()` of `DynamoDbEmailVerificationStore` | The same with `emailVerification.dynamodb.createTable`. The compiler does not find an old override: nothing calls it any more |
| `scanSessionKeys()` of `RedisSessionStore` | `scanStream()` of ioredis on `Client`; override `keyPatterns()` to change what `truncate()` deletes. The compiler misses an old override |
| `expirationEquals()` of `RedisSessionStore` | `sameInstant()` of `@spinajs/util`. The compiler misses an old override; `touch()` compares in `SessionProvider` |
| `instant()` of `RedisSessionStore`, the parameter `lenient` of its `toSession()` and of `toSession()` of `DbSessionStore` | [`StoredSessionReader`](../authn-session/05-writing-a-session-store.md#damaged-rows) of `@spinajs/authn-session`. The compiler misses an old override |
| `SubjectSet.IsEmpty`, `SingleRelation.Orm` | The lists of the set; inject `Orm` |
| An override of `matching()` of `DbSessionStore` that ends more sessions | Override [`deleteBySubject()`](../session-provider-db/03-extending-the-session-store.md#session-store-subclass-dbsessionstore). The compiler does not find this one: `matching()` still exists, but only `listBySubject()` calls it |

## Names in configuration files

- `BlackHoleEmailTransport` as `service` of an entry in `email.connections`: write `BlackHoleEmailSender`. The old name stops the start with `Service BlackHoleEmailTransport is not registered in DI container`.
- `DefaultConnection` in one entry of `db.Connections`: delete it. It had no effect and is ignored. The key `db.DefaultConnection` stays.
- `emailVerification.orm.connection`: delete it and write its value as `db: { Aliases: { 'email-verification-connection': 'main' } }`. The old key stops the start with `emailVerification.orm.connection must NOT be valid`.
- `QueueChangeBus` as `authz.bus.service`: write `MessageBusChangeBus` and import [`@spinajs/authz-cache`](../authz-cache/README.md) with `@spinajs/cache-redis` or `@spinajs/cache-orm` (and its migration), as in [Drop cached decisions on every process](../authz-cache/recipes/01-drop-cached-decisions-on-every-process.md). The old name stops the boot of the authz domains with `authz.bus.service names "QueueChangeBus", but no ChangeBus class of that name is registered`.
- `authz.bus.topic` and `queue.routing.AuthzChangeEvent`: delete them and set the bus as above. An old key stops the start with `authz.bus.topic must NOT be valid` or `queue.routing.AuthzChangeEvent must NOT be valid`.
- No `authz.bus.service`, `@spinajs/authz-queue` imported and more than one process: nothing stops the start, but a change of access now stays in its process. Set the bus as above.

## Related

- [The 4.0 transforms](02-v4-transforms.md)
- [Run the upgrade](01-run-the-upgrade.md)
