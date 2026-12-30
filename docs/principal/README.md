# `@spinajs/principal`

The contracts for "who is calling": the `Principal` type, references to principals and resources, and helpers to compare them and write them as keys. Authentication, authorization, audit and tenancy share these types. The package has no dependencies.

## Install

```sh
npm install @spinajs/principal
```

An application that uses `@spinajs/authn` or `@spinajs/authz` has the package already, and can import most of these names from `@spinajs/authn/contracts` or `@spinajs/authz`. Install it in a package that needs the types but no engine.

## Features

| Feature | What it does |
| --- | --- |
| [Types](#types) | `Principal`, `PrincipalRef`, `ResourceRef`, `Ceiling`, `AuthnFacts` |
| [Constant principals](#constant-principals) | `SYSTEM` and `UNATTENDED`, for code that runs without a caller |
| [Keys](#keys-and-comparison) | `principalKey()`, `parsePrincipalKey()`, `sameRef()`, `ceilingHash()` |
| [Restrictions](#restrictions) | `principalRestrictions()`, `principalAuthority()`: what limits a principal, and a key that holds it |
| [Guards](#guards) | `isPrincipal()` and four more, to check a value that came from outside |

## Quick start

Store who started a job, and read it back:

```ts sample
import { parsePrincipalKey, principalKey } from '@spinajs/principal';
import type { Principal, PrincipalRef } from '@spinajs/principal';

export function gatewayPrincipal(userId: string): Principal {
  return { type: 'user', id: userId, authenticated: true, source: 'gateway', attributes: {} };
}

export const startedBy: string = principalKey(gatewayPrincipal('42'));
// 'user:42'

export const starter: PrincipalRef | undefined = parsePrincipalKey(startedBy);
// { type: 'user', id: '42' }
```

## Not in this package

- Building the principal of a request: [Principal and authorization](../authn/07-principal-and-authz.md) of `@spinajs/authn`, or your own code as in [Installing authz without authn](../authz/14-installing-without-authn.md).
- The current principal of the running code: `currentPrincipal()` of [`@spinajs/authz`](../authz/README.md).

## Types

| Type | Holds |
| --- | --- |
| `Principal` | `type`, `id`, `authenticated`, `source` and `attributes`; optional session, delegation and limits |
| `PrincipalRef` | `{ type, id }` of a principal |
| `ResourceRef` | `{ type, id }` of a resource |
| `Ceiling` | An upper limit on what the principal may do, such as the scopes of a token |
| `AuthnFacts` | How the principal signed in: methods, level, time |
| `IAuthnPrincipalStorage` | The part of the request storage that holds the principal |

The fields of `Principal` are described in [Principal and authorization](../authn/07-principal-and-authz.md#the-principal).

## Constant principals

| Constant | Use it for |
| --- | --- |
| `SYSTEM` | Code that acts for the application itself; `@spinajs/authz` allows it everything |
| `UNATTENDED` | Code that runs with no caller, such as a timer; `@spinajs/authz` denies it everything |

Both are frozen and recognised by identity: compare with `===`. A copy, or an object with the same fields, is not `SYSTEM`: a permission check [denies it](../authz/01-check-flow.md#important-behaviour).

## Keys and comparison

| Function | Answers |
| --- | --- |
| `principalKey(ref)` | `<type>:<id>`, with `%` and `:` escaped in the type |
| `parsePrincipalKey(key)` | The reference, or `undefined` when the text is no key |
| `sameRef(a, b)` | Whether two principal references are the same type and id |
| `ceilingHash(ceiling)` | A text equal for equal ceilings; order and duplicates do not count |

`ceilingHash(undefined)` is `''`. In a ceiling, an absent field limits nothing and an empty list allows nothing, so the two have different hashes.

## Restrictions

A type and an id do not say everything about a caller: a scoped token, a delegated agent and an impersonated session can all be `user:42`.

| Function | Answers |
| --- | --- |
| `principalRestrictions(principal)` | Which of `'ceiling'`, `'delegation'`, `'impersonation'` and `'companions'` the principal has; `[]` for none |
| `principalAuthority(principal, delegateKey)` | The key of the principal and each of these restrictions, as the parts of your own key |

Refuse a principal whose restrictions your code cannot carry. Without them it would act with more rights:

```ts sample
import { principalKey, principalRestrictions } from '@spinajs/principal';
import type { Principal } from '@spinajs/principal';

export function ownerOf(principal: Principal): string {
  const restrictions = principalRestrictions(principal);
  if (restrictions.length > 0) throw new Error(`cannot store a principal with ${restrictions.join(', ')}`);
  return principalKey(principal);
}
```

Use `principalAuthority()` for a key under which something is stored per caller. The second argument writes the principal a delegate acts for; pass your own function again:

```ts sample
import { principalAuthority } from '@spinajs/principal';
import type { Principal } from '@spinajs/principal';

export function callerKey(principal: Principal): string {
  return JSON.stringify(principalAuthority(principal, callerKey));
}
```

`delegation` counts only with `onBehalfOf`, and an empty `companions` list is no restriction. The type `'link'` is not one either: a share link is recognised by its type.

## Guards

`isPrincipal`, `isPrincipalRef`, `isResourceRef`, `isCeiling` and `isAuthnFacts` check a value of unknown shape, such as a job payload:

```ts sample
import { isPrincipalRef, principalKey } from '@spinajs/principal';

export function ownerKey(payload: { owner?: unknown }): string | undefined {
  return isPrincipalRef(payload.owner) ? principalKey(payload.owner) : undefined;
}
```

`isPrincipal` checks the fields that say who acts and under which limits. It does not check `source`, `attributes` or `identity`. A guard checks the shape only: never treat a principal from outside as signed in because it passes.

## Related packages

- [`@spinajs/authn`](../authn/02-contracts-and-packages.md): builds principals from sessions, tokens and passwords.
- [`@spinajs/authz`](../authz/README.md): decides what a principal may do.
