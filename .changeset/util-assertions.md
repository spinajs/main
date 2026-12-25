---
"@spinajs/util": major
"@spinajs/authz-fs": patch
---

The `assert` functions and nine argument checks that repeat another check are removed. Migration:

- `assert(ok, 'text')` becomes `if (!ok) throw new InvalidOperation('text')`; `assertNonNull`, `assertNonNil`, `assertString`, `assertNonEmptyString`, `assertNumber`, `assertArray` and `assertObject` become an `if` that throws `InvalidArgument` (it narrows the type too), or `_check_arg(_is_string())(value, 'name')` and the like. `assertNumber` refused `NaN`: use `_is_number(_non_NaN())`. `assertNonNil` is `_non_null(), _non_undefined()`, not `_non_nil()`, which also refuses `''`, `[]`, `{}` and a `Date`. Do not use `node:assert` in their place: it throws another error class.
- `_min(n)` and `_max(n)` become `_gte(n)` and `_lte(n)` inside `_is_number()`; alone these let a text value pass.
- `_one_of(list)` becomes `_contains(list)`, `_glob_match('*.ts')` becomes `_reg_match(/^.*\.ts$/)`.
- `_is_map()` and `_is_instance_of(C)` become `_custom((v) => v instanceof Map)` and `_custom((v) => v instanceof C)`. `_contains_key(k)` becomes `_is_object(_custom((v) => (v instanceof Map ? v.has(k) : Object.hasOwn(v, k))))`; values that are not objects passed `_contains_key`, and are refused now. `_custom` fails with `CUSTOM_VALIDATION_FAILED` (before: `TYPE_MISMATCH`, `MISSING_KEY`); pass an `InvalidArgument` as its second argument to keep a code.
- `_to_upper()` becomes `_convert((v) => (typeof v === 'string' ? v.toUpperCase() : v))`. `_to_float()` becomes `_convert(Number.parseFloat)` with `_non_NaN()` after it; its error code changes from `PARSE_ERROR` to `NAN_VALUE`.

The package no longer depends on `glob-to-regexp`.
