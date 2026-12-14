# Check what your policy guarantees

Tests check the cases you thought of. An assertion states a rule about every case: "only accountants approve invoices", "the public never updates anything". `spinajs authz:verify` checks each rule against the compiled policy and answers whether it holds, with a proof or a counterexample.

## When to use

- A security rule must hold whatever roles, groups and rows the database holds.
- You add roles, relations or policies and want to know that an old guarantee still holds.
- A reviewer asks "can a clerk ever approve an invoice?" and you want an answer, not an opinion.

## What you need

- Packages: `@spinajs/authz-verify` and `z3-solver` as development dependencies, `@spinajs/cli` for the command, `@spinajs/authz-orm` for `spinajs authz:compile`.
- A policy built from your models: RBAC roles ([`@spinajs/authz-rbac`](../../authz-rbac/README.md#what-it-compiles-to)), ReBAC relations ([`@spinajs/authz-rebac`](../../authz-rebac/README.md#what-it-compiles-to)), ABAC policies ([`@spinajs/authz-abac`](../../authz-abac/README.md)). They compile to one policy IR ([`@spinajs/authz-ir`](../../authz-ir/README.md)).

```bash
npm install --save-dev @spinajs/authz-verify z3-solver
```

## Steps

The examples use an invoices policy: clerks hold a role on `$global`, accountants hold one on an org (directly or through a group), invoices lie under projects under orgs. Accountants read and approve the invoices of their org. A clerk reads only the invoices they wrote. `invoice:update` is `invoice:approve` minus frozen invoices.

1. Compile the policy into `authz.ir.json`. The command boots the app's `AuthzService`, so it needs the app's configuration and database ([`spinajs authz:compile`](../../authz-orm/09-policy-versions.md#spinajs-authzcompile)).

```bash
npx spinajs authz:compile
```

2. Write the assertions module. Its default export is `defineAssertions(...)`: the callback gets the five assertion kinds and returns a list.

```ts sample
import { defineAssertions } from '@spinajs/authz-verify';

export default defineAssertions(({ implies, onlyVia, never }) => [
  // Whoever may approve an invoice may also read it.
  implies('invoice:approve', 'invoice:read'),
  // Every way to approve goes through the accountant role on an org.
  onlyVia('invoice:approve', ['role:accountant@org']),
  // Anonymous callers never update anything.
  never({ holder: 'public', permission: '*:update' }),
  never({ holder: 'role:clerk', permission: 'invoice:approve' }),
]);
```

3. Make the module loadable by Node. The command imports `authz.assertions.js` from the current folder. Either write the file as plain JavaScript under that name, or keep `authz.assertions.ts` with your sources and pass the compiled file with `-a`.

4. Run the verifier.

```bash
npx spinajs authz:verify -a lib/authz.assertions.js
```

```text
warn AZV007 implies(invoice:approve, invoice:read)           holds only up to k=3 (not proven)
ok   AZV004 implies(invoice:approve, invoice:read)           holds for principals without a ceiling: a ceiling whose permissions list invoice:approve and not invoice:read denies invoice:read where invoice:approve stays allowed (implies(a, b, { narrowed: true }) checks it)
ok   AZV002 onlyVia(invoice:approve, [role:accountant@org])  holds (exact)
ok   AZV002 never(public, *:update)                          holds (exact)
ok   AZV002 never(role:clerk, invoice:approve)               holds (exact)
0 error(s), 1 warning(s), 4 info
```

5. Read each line by its code. The command exits 1 when a line is `fail`.

| Code | Read it as |
| --- | --- |
| `AZV002` `holds (exact)` | Proven for every data set. |
| `AZV007` `holds only up to k=3 (not proven)` | No counterexample with up to 3 objects per type. A larger one can still exist. |
| `AZV001` `violated` | A counterexample follows on the next line: [Read a counterexample](03-read-a-counterexample.md). |
| `AZV003` | Not decided, or the verdict depends on a part of the policy the analysis cannot see. The message says which. |
| `AZV004` | `implies` holds, but only for principals without a ceiling. |
| `AZV005`, `AZV006` | The assertion names a holder, permission or type the policy does not have, usually a typo. |

## Choose the assertion

| You want to say | Write |
| --- | --- |
| Whoever may do A on a resource may also do B on it | `implies('invoice:approve', 'invoice:read')` |
| Nobody may do both A and B on the same resource (separation of duties) | `separated('invoice:approve', 'invoice:pay')` |
| Only these roles or relations lead to a permission | `onlyVia('invoice:approve', ['role:accountant@org'])` |
| A holder never reaches a permission (a glob is allowed here) | `never({ holder: 'public', permission: '*:update' })` |
| A principal with grants in one tenant reaches nothing in another | `isolated('tenant', { except: ['role:support'] })` |

Holders are strings: `public`, `role:<role>`, `role:<role>@<type>`, `<type>#<relation>` for a stored relation, `anyone:<type>#<permission>` for an ABAC policy that admits every principal. The full rules are in [Holder names](../01-assertions.md#holder-names).

## How it works

- The exact engine reads the policy as paths from a permission to a holder. It proves unions, computed relations and parent links for every data set (`holds (exact)`). A violation comes with a witness that the reference evaluator of `@spinajs/authz-ir` runs again before it is reported.
- A path through an intersection, an exclusion, a caveat or a priority goes to the bounded engine. It asks `z3-solver` for a data set with at most `k` objects per type that breaks the assertion. Above, `invoice:read` has a clerk-and-owner intersection, so `implies` lands there.
- Both engines fail closed: what neither decides is `AZV003` with the reason, never `holds`.

The details are in [Engines and verdicts](../02-engines-and-verdicts.md).

## Variations

- **Search deeper.** `-k 5` searches up to 5 objects per type. Time and memory grow between k² and k³, and the cap is 64 ([`authz:verify`](../../cli/08-command-reference.md#authzverify)).
- **Cover ceilings.** `implies(a, b, { narrowed: true })` also checks principals with a ceiling. On the invoices policy it is violated: a ceiling that lists `invoice:approve` and not `invoice:read` leaves an accountant able to approve and unable to read.
- **Tenants get a default.** When the policy keeps subject sets inside tenants (`authz.rbac.setsWithin: ['tenant']`) and the set has no `isolated` assertion of type `tenant`, the verifier adds `isolated('tenant', { except: ['public'] })` ([Default assertions](../02-engines-and-verdicts.md#default-assertions)).
- **Include the stored policy.** `authz.ir.json` holds DB-stored rules and policies as opaque placeholders. `npx spinajs authz:compile --live -o live.ir.json` compiles stored ABAC policies in; pass it with `--ir live.ir.json`.

## Pitfalls

- **A typo is not a proof.** A misspelt permission or holder would match nothing and read as `holds`. The verifier reports it as `AZV006` or `AZV005` instead; keep those as errors ([A misspelt permission](../01-assertions.md#a-misspelt-permission)).
- **Names are case-sensitive**, as in the permission registry. `never` takes a glob (`*:update`); the other kinds take exact names.
- **Without `z3-solver`** everything the bounded engine decides is `AZV090`, a warning that passes the default run. Add `--require-solver` where the solver must be present.
- **Opaque parts hide grants.** RBAC rules, condition functions and models without `toIR` are opaque. A verdict over them warns `depends on opaque` (`AZV003`); do not read it as a full proof.

## See also

- [Assertions](../01-assertions.md)
- [Engines and verdicts](../02-engines-and-verdicts.md)
- [The command](../03-cli.md)
- [Verify the policy in CI](02-verify-the-policy-in-ci.md)
