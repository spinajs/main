import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/no-module-state.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('no-module-state', rule, {
  valid: [
    'class A { private readonly compiled = new WeakMap<object, Fn>(); }',
    // fixed values
    "const KINDS = new Set(['a', 'b']); const LIMIT = 5;",
    'function f() { let count = 0; const seen = new Set(); return [count, seen]; }',
    // never written
    'const NONE: Validators = new Map(); export const validators = () => current.getStore() ?? NONE;',
    'export const ROLES = new Set(["guest"]); export const W3C = new W3CTraceContextPropagator(); const KEYS = [1, 2]; const f = () => KEYS.map(String);',
    // filled while the module loads
    'const CODES = { bold: 1 }; COLORS.forEach((c, i) => { CODES[c] = 30 + i; });',
    'const PART = /a/y; function next(text) { PART.lastIndex = 0; return PART.exec(text); }',
    // no state of its own
    'class NoFaults { check() { return this.limit; } } const NO_FAULTS = new NoFaults();',
    'class A { static readonly Name = "a"; static names() { return A.Name; } count = 0; add() { this.count += 1; } }',
  ],
  invalid: [
    { code: 'let ajv: AjvLike | undefined;', errors: [{ messageId: 'state' }] },
    { code: 'const compiled = new WeakMap<object, Fn>(); function keep(k, fn) { compiled.set(k, fn); }', errors: [{ messageId: 'state' }] },
    { code: 'export const cache = new Map();', errors: [{ messageId: 'state' }] },
    { code: 'const sources: ParentSource[] = []; export function add(s) { sources.push(s); }', errors: [{ messageId: 'state' }] },
    { code: 'const cronCache = new BoundedMap<string, CronTime>(100); function parse(s) { cronCache.set(s, 1); }', errors: [{ messageId: 'state' }] },
    { code: 'export const serializers = new Map([["error", fn]]); export function register(f, fn) { serializers.set(f, fn); }', errors: [{ messageId: 'state' }] },
    { code: 'class Logs { static Loggers = new Map(); static Warned = false; create(n) { Logs.Loggers.set(n, this); } static warn() { this.Warned = true; } }', errors: [{ messageId: 'state' }, { messageId: 'state' }] },
    { code: 'class AuditSealer { heads = new Map(); run(k) { this.heads.set(k, 1); } } const sealer = new AuditSealer();', errors: [{ messageId: 'instance', data: { name: 'AuditSealer' } }] },
    { code: 'class PerfImpl { start() {} } export const Perf = new PerfImpl();', errors: [{ messageId: 'instance', data: { name: 'PerfImpl' } }] },
  ],
});
