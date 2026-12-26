import type { ImportDeclaration } from 'ts-morph';
import type { Transform } from '../index.js';
import { insertNotes } from './notes.js';

const ACTION = 'an async function with await';
const TRY = 'try / catch / finally';
const FS_STEP = 'the function without the underscore';
const COMMANDER = 'the same name of commander';

/** Names 3.x exported and 4.0 does not, by package, with what to write instead. */
const REMOVED_NAMES: Record<string, Record<string, string>> = {
  cli: {
    CommanderArgument: 'Argument of commander',
    ExecutableCommandOptions: COMMANDER,
    Help: COMMANDER,
    HookEvent: COMMANDER,
    OptionValueSource: COMMANDER,
    OptionValues: COMMANDER,
    OutputConfiguration: COMMANDER,
    ParseOptions: COMMANDER,
    createArgument: COMMANDER,
    createCommand: COMMANDER,
    createOption: COMMANDER,
  },
  configuration: {
    IFrameworkVersion: 'a type of your own',
    _cfg: '() => cfg(path)',
    _service: 'resolveNamedService',
    merge: "mergeConfig(to, from, 'concat')",
    mergeArrays: "mergeConfig(target, source, 'concat')",
    service: 'resolveNamedService',
  },
  'configuration-common': { IFrameworkVersion: 'a type of your own' },
  di: { _resolve: '() => DI.resolve(Type)', uniqBy: 'uniqueBy of @spinajs/util' },
  email: { BlackHoleEmailTransport: 'BlackHoleEmailSender, in the configuration too', _emailDeferred: 'emailDeferred', _emailSend: 'emailSend' },
  fs: {
    _append: FS_STEP,
    _copy: FS_STEP,
    _dirExists: FS_STEP,
    _download: FS_STEP,
    _exists: '() => exists(path)',
    _fileHash: FS_STEP,
    _fileInfo: FS_STEP,
    _fs: 'getFs(name)',
    _hash: FS_STEP,
    _isDir: FS_STEP,
    _isOfMimetype: '() => isOfMimetype(path, mimetype)',
    _isOfType: '() => isOfType(path, extension)',
    _list: FS_STEP,
    _mkdir: FS_STEP,
    _move: FS_STEP,
    _read: FS_STEP,
    _readFile: '() => readFile(path)',
    _rename: FS_STEP,
    _rm: FS_STEP,
    _stat: FS_STEP,
    _unzip: FS_STEP,
    _upload: FS_STEP,
    _write: FS_STEP,
    _zip: FS_STEP,
  },
  http: { UuidVersion: 'nothing, @Uuid() has no version', markStage: 'nothing', toErrorDescriptor: 'http.errors.handlers' },
  orm: {
    DeleteChunkedOptions: 'nothing',
    ForwardBelongsTo: "@BelongsTo('ClassName')",
    IForwardReference: 'nothing',
    IN_CHUNK: 'the number 1000',
    ITransaction: 'nothing',
    JoinQueryCompiler: 'nothing',
    NonFunctionPropertyNames: 'nothing',
    PartialModel: 'nothing',
    PurgeBatchOptions: 'nothing',
    SCHEMA_SYMBOL: 'nothing',
    SelectQueryBuilderC: 'SelectQueryBuilder',
    _delete: 'model.destroy()',
    _descriptor: 'extractModelDescriptor',
    _getEntity: 'Model.get(id)',
    _insert: 'insertModel(model)',
    _insertOrUpdate: 'model.insertOrUpdate()',
    _update: 'model.update(data)',
    bumpVersionRow: 'an insert with orIgnore() and an update with increment()',
    deleteChunked: 'a delete query for each part of chunk()',
    deleteModel: 'model.destroy()',
    forwardRef: "@BelongsTo('ClassName')",
    getEntity: 'Model.get(id)',
    insertChunked: 'driver.insert().into(table).values(rows)',
    insertOrUpdateModel: 'model.insertOrUpdate()',
    purgeBatch: 'a select of the keys and a delete',
    updateModel: 'model.update(data)',
    whereInGroups: 'query.whereAny()',
  },
  'orm-postgres': { PostgresJsonValueConverter: 'JsonValueConverter of @spinajs/orm', toPositionalParameters: '$1, $2 in the statement' },
  'orm-sql': { escapeQualifiedIdentifier: 'quoteQualified() of IdentifierQuoter' },
  queue: { _ev: '() => ev(message)' },
  reflection: { TypescriptCompiler: 'ts.createSourceFile of typescript' },
  users: {
    _get_user: 'getUser',
    _get_user_meta: 'getUserMeta',
    _get_users_by_role: 'getUsersByRole',
    _set_user_meta: 'setUserMeta',
    _user: 'getUser',
    _user_email: 'sendUserEmail',
    _user_ev: 'ev of @spinajs/queue',
    _user_unsafe: 'loadUserAsSystem',
    _user_update: 'updateUser',
    getUserUnsafe: 'loadUserAsSystem',
  },
  util: {
    ChainStep: 'nothing',
    CopyPlainDataOptions: 'nothing',
    DeepEqualOptions: 'nothing',
    DeepMergeOptions: 'nothing',
    _all: 'Promise.all',
    _batch: 'chunk(list, n)',
    _catch: TRY,
    _catchException: TRY,
    _catchFilter: TRY,
    _catchValue: TRY,
    _chain: ACTION,
    _contains_key: '_custom',
    _either: 'if',
    _fallback: TRY,
    _filter: 'Promise.all and filter',
    _finally: TRY,
    _glob_match: '_reg_match',
    _is_instance_of: '_custom',
    _is_map: '_custom',
    _map: 'Promise.all',
    _max: '_lte inside _is_number',
    _min: '_gte inside _is_number',
    _one_of: '_contains',
    _or_else: '??',
    _pipe: ACTION,
    _race: 'Promise.race',
    _reduce: 'for ... of with await',
    _sequence: 'for ... of with await',
    _tap: ACTION,
    _tapError: TRY,
    _to_array: 'toArray',
    _to_float: '_convert',
    _to_upper: '_convert',
    _unless: 'if',
    _use: ACTION,
    _when: 'if',
    _zip: 'Promise.all',
    allMaybe: 'Promise.all',
    assert: 'if and throw',
    assertArray: 'if and throw',
    assertNonEmptyString: 'if and throw',
    assertNonNil: 'if and throw',
    assertNonNull: 'if and throw',
    assertNumber: 'if and throw',
    assertObject: 'if and throw',
    assertString: 'if and throw',
    copyPlainData: 'structuredClone',
    deepEqual: 'isDeepStrictEqual of node:util',
    deepMerge: 'mergeWith of lodash',
    describeValue: 'a function of your own',
    groupBy: 'Map.groupBy',
    isFunction: "typeof value === 'function'",
    nextTick: 'setImmediate of node:timers/promises',
    reachable: 'a function of your own',
    tryGetHashSync: 'getOrInsert',
  },
};

const INSTEAD = new Map<string, string>(
  Object.entries(REMOVED_NAMES).flatMap(([pkg, names]) => Object.entries(names).map(([name, instead]): [string, string] => [`@spinajs/${pkg} ${name}`, instead])),
);

function noteOf(declaration: ImportDeclaration): string | undefined {
  const from = declaration.getModuleSpecifierValue();
  const found = declaration.getNamedImports().flatMap((specifier) => {
    const name = specifier.getName();
    const instead = INSTEAD.get(`${from} ${name}`);
    return instead ? [`${name} -> ${instead}`] : [];
  });
  return found.length === 0 ? undefined : `not in ${from} any more: ${found.join(', ')}; replace by hand, see docs/codemods/04-removed-names.md`;
}

export const removedNames: Transform = {
  name: 'removed-names',
  description: 'Adds a TODO above an import of a name that 4.0 removed',
  apply(_project, file, report) {
    const notes = file.getImportDeclarations().flatMap((node) => {
      const message = noteOf(node);
      if (message === undefined) return [];
      report?.(node, message);
      return [{ node, note: `// TODO(spinajs-4): ${message}` }];
    });
    return insertNotes(file, notes);
  },
};
