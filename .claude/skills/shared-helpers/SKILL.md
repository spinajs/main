---
name: shared-helpers
description: Use before writing a small helper in a package (type guard, string, array, object, date, JSON, crypto, async or error helper), when replacing a local copy with a shared helper, or when adding a helper to @spinajs/util.
---

# Shared helpers

Look for the helper before writing it: `graphify query "<what it does>"`, then `docs/util/`. Prefer a built-in
(`Object.hasOwn`, `structuredClone`, `toSorted`, `Number.isSafeInteger`).

| Kind | Import |
| --- | --- |
| Guards, objects, strings, arrays, JSON, dates, durations, IP/CIDR, env, async, `sleep`, `TimeSpan`, `filePathOfUrl`, `importIfInstalled`, `@SystemTask` | `@spinajs/util` |
| Checks of an argument: `_check_arg` with `_is_string`, `_max_length`, `_between` and others (`docs/util/01-argument-validation.md`), not a schema compiled for one value | `@spinajs/util` |
| Hashes, HMAC, base64url, random tokens, constant-time compare, `signWebhook`, `postSignedWebhook`, encryption with key rotation (`cipherKeyRingFrom`) | `@spinajs/util/crypto` (Node only) |
| Error message, class, code, crash checks (`errorMessage`, `errorClassOf`, `errorCode`, `isCrash`) | `@spinajs/exceptions` |
| Class name of a value or a class: `getTypeName` | `@spinajs/di` |
| `isModelClass`, `rowsAffected`, `toSingleLine` | `@spinajs/orm` |
| `lib/` paths in `config/*.ts` | `packageLibDir` / `packageLibDirs`, not a local `dir()` |

The lint rule `repo/no-helper-copies` rejects the usual form of a copy of `errorMessage`. Nothing finds the others, such
as a copy under another name or one split into two functions: when you write or review a file, look up every local
function in it, not only the changed ones.

## Adding one

Needed by two or more packages and free of one package's domain: add it to util (error helpers to exceptions, model
helpers to orm), in the module of its kind, in its own PR with tests, a `docs/util/` section and a changeset.
An export that no other package uses stays only when a guide or a recipe shows it in use and neither Node, nor the
library below, nor another SpinaJS export does the same.
Never export a private helper from a feature package for another to import. A package without util gets it in
`dependencies` at the pinned version plus a tsconfig `references` entry.

## Replacing a local copy

Compare it with the shared one for every input its callers can pass:
1. Same, or differs only for inputs that cannot reach it, or only in log/error text: swap, say so in the commit.
2. Differs in anything stored, hashed, signed, on the wire, used for authorization, or public: leave it, or first
   add a test pinning the old output and keep that test.

Never edit migrations or stored hashes and canonical forms to remove a copy.

Leave no alias, wrapper or re-export of the shared helper behind, public or internal: delete the old name and switch
every importer (other packages, tests, docs samples) in the same PR. When the removed export was released, the
changeset is `major` and names the import to use instead. Delete tests whose only subject was the copy.

No util in browser code (`client`, browser entries of `configuration-common`, `log-common`, `http-socket-common`)
or in `exceptions`.

## Traps

- `isPlainObject` accepts class instances; prototype check: `isStrictPlainObject`; arrays too: `isObjectLike`.
- To copy data that holds a model or a function: `deepCopy` shares those. `structuredClone` loses the prototype and refuses
  the function; `frozenCopy` makes plain objects of class instances, `Map`s and `Set`s.
- `quote` JSON-quotes strings only. `compareStrings` is code-unit order, not locale.
- `getTypeName` throws on `null`, `undefined` and an object without a `constructor` (`Object.create(null)`), and returns a
  string as it is, so the content of an `unknown` value can land in an error text.
- `errorMessage` gives `[object Object]` for non-Error objects. `onceAsync` does not cache a rejection.
- `truncate` counts the suffix. `decodeB64url` returns `null`, never throws.
