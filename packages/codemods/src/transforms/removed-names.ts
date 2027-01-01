import { SyntaxKind, type Node } from 'ts-morph';
import type { Transform } from '../index.js';
import { insertNotes } from './notes.js';

/** The import names of docs/codemods/04-removed-names.md, which says what to write instead. */
const REMOVED_NAMES: Record<string, string> = {
  '@spinajs/authn-orm': 'MfaKey decryptMfaSecret encryptMfaSecret mfaKeyFrom',
  '@spinajs/authn-orm/cipher': 'MfaKey decryptMfaSecret encryptMfaSecret mfaKeyFrom',
  '@spinajs/authn-totp': 'MfaEncryptionKeyOptions MfaKeyRing mfaKeyRingFrom',
  '@spinajs/cli': 'CommanderArgument ExecutableCommandOptions Help HookEvent OptionValueSource OptionValues OutputConfiguration ParseOptions createArgument createCommand createOption',
  '@spinajs/configuration': 'IFrameworkVersion _cfg _service merge mergeArrays service',
  '@spinajs/configuration-common': 'IFrameworkVersion',
  '@spinajs/di': '_resolve uniqBy',
  '@spinajs/email': 'BlackHoleEmailTransport _emailDeferred _emailSend',
  '@spinajs/email-verification': 'LruCache withTimeout',
  '@spinajs/fs': '_append _copy _dirExists _download _exists _fileHash _fileInfo _fs _hash _isDir _isOfMimetype _isOfType _list _mkdir _move _read _readFile _rename _rm _stat _unzip _upload _write _zip',
  '@spinajs/http': 'UuidVersion markStage toErrorDescriptor',
  '@spinajs/orm': 'DeleteChunkedOptions ForwardBelongsTo IForwardReference IN_CHUNK ITransaction JoinQueryCompiler NonFunctionPropertyNames PartialModel PurgeBatchOptions SCHEMA_SYMBOL SelectQueryBuilderC _delete _descriptor _getEntity _insert _insertOrUpdate _update bumpVersionRow deleteChunked deleteModel forwardRef getEntity insertChunked insertOrUpdateModel purgeBatch updateModel whereInGroups',
  '@spinajs/orm-postgres': 'PostgresJsonValueConverter PostgresOnDuplicateQueryCompiler toPositionalParameters',
  '@spinajs/orm-sql': 'escapeQualifiedIdentifier',
  '@spinajs/orm-sqlite': 'SqliteOnDuplicateQueryCompiler SqliteOrderByCompiler',
  '@spinajs/queue': '_ev',
  '@spinajs/reflection': 'TypescriptCompiler',
  '@spinajs/users': '_get_user _get_user_meta _get_users_by_role _set_user_meta _user _user_email _user_ev _user_unsafe _user_update getUserUnsafe',
  '@spinajs/util': 'ChainStep CopyPlainDataOptions DeepEqualOptions DeepMergeOptions _all _batch _catch _catchException _catchFilter _catchValue _chain _contains_key _either _fallback _filter _finally _glob_match _is_instance_of _is_map _map _max _min _one_of _or_else _pipe _race _reduce _sequence _tap _tapError _to_array _to_float _to_upper _unless _use _when _zip allMaybe assert assertArray assertNonEmptyString assertNonNil assertNonNull assertNumber assertObject assertString copyPlainData deepEqual deepMerge describeValue groupBy isFunction nextTick reachable tryGetHashSync',
};

const REMOVED = new Map(Object.entries(REMOVED_NAMES).map(([from, names]) => [from, new Set(names.split(' '))]));

/** Hooks that nothing calls any more, by class: an old override still compiles. */
const MOVED_HOOKS = new Map([
  ['RedisSessionStore', { hooks: ['createClient'], instead: 'move it to a subclass of RedisSessionConnection' }],
  ['RedisEmailVerificationStore', { hooks: ['createClient', 'clientOptions'], instead: 'move it to a subclass of RedisEmailVerificationConnection' }],
  ['DynamoDbSessionProvider', { hooks: ['checkSessionTable', 'createSessionTable'], instead: 'create the table yourself and set createTable to false' }],
]);

export const removedNames: Transform = {
  name: 'removed-names',
  description: 'Adds a TODO above an import of a name listed in docs/codemods/04-removed-names.md, and above an override that 4.0 no longer calls',
  apply(_project, file, report) {
    const notes: Array<{ node: Node; note: string }> = file.getImportDeclarations().flatMap((node) => {
      const from = node.getModuleSpecifierValue();
      const gone = node.getNamedImports().map((s) => s.getName()).filter((name) => REMOVED.get(from)?.has(name));
      if (gone.length === 0) return [];
      report?.(node, `not in ${from} any more: ${gone.join(', ')}; see docs/codemods/04-removed-names.md`);
      return [{ node, note: `// TODO(spinajs-4): imports a name ${from} no longer has, see docs/codemods/04-removed-names.md` }];
    });
    for (const cls of file.getDescendantsOfKind(SyntaxKind.ClassDeclaration)) {
      const base = cls.getExtends()?.getExpression().getText() ?? '';
      const moved = MOVED_HOOKS.get(base);
      for (const hook of moved?.hooks ?? []) {
        const node = cls.getInstanceMethod(hook);
        if (!node) continue;
        const text = `${base} no longer calls ${hook}(): ${moved?.instead}, see docs/codemods/04-removed-names.md#members`;
        report?.(node, text);
        notes.push({ node, note: `// TODO(spinajs-4): ${text}` });
      }
    }
    return insertNotes(file, notes);
  },
};
