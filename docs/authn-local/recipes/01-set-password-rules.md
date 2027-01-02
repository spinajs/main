# Set the rules every new password must pass

Every password that `@spinajs/authn-local` stores goes through `LocalPasswordPolicy` first: on change, set, reset, invite and account creation. Set the length and a pattern from config, refuse words tied to your company together with breached passwords, and check passwords yourself before you create accounts.

## When to use

- Your security policy asks for longer passwords, a digit, or a symbol.
- Passwords with the company or product name, or ones that appeared in a breach, must be refused.
- A bulk import or a sign-up form should report weak passwords before any account exists.

## What you need

- Packages: `@spinajs/authn-local`, `@spinajs/authn`, `@spinajs/di`.
- A booted app with a `PasswordService`, as on [the package page](../README.md#quick-start). `@spinajs/users` checks the policy in `create()` too.
- Outbound HTTPS to `api.pwnedpasswords.com` outside development and test, or a mirror of it.

## Steps

1. Set the length bounds, the rule and the text clients show. The rule is a JSON schema for the password string; put the character requirement in a top-level `pattern`, so `GET /auth/password/policy` hands it to clients. Keep `generator.characters` able to satisfy the rule.

```ts
// config/authn.ts in your app
export default {
  authn: {
    local: {
      policy: {
        minLength: 12,
        rule: { type: 'string', pattern: '[0-9]' },
        description: 'At least 12 characters, with at least one digit. Avoid the company name.',
        blocklist: 'AcmePasswordBlocklist',
      },
      generator: { length: 20 },
    },
  },
};
```

2. Write the blocklist. Only one blocklist is named at a time, so extend `HibpPasswordBlocklist` and call `super.isBlocked()` to keep the breach check behind your own list. Register it under `PasswordBlocklist`; the policy finds it by class name.

```ts sample
import { Injectable } from '@spinajs/di';
import type { PasswordPolicyContext } from '@spinajs/authn';
import { HibpPasswordBlocklist, PasswordBlocklist } from '@spinajs/authn-local';

const COMPANY_WORDS = ['acme', 'roadrunner', 'rocketsled'];

/** Refuses passwords built on company words, then asks Have I Been Pwned about the rest. */
@Injectable(PasswordBlocklist)
export class AcmePasswordBlocklist extends HibpPasswordBlocklist {
  public async isBlocked(password: string, ctx?: PasswordPolicyContext): Promise<boolean> {
    const lower = password.toLowerCase();
    if (COMPANY_WORDS.some((word) => lower.includes(word))) {
      return true;
    }
    return super.isBlocked(password, ctx);
  }
}
```

3. Import the module with the blocklist before the app boots. `LocalPasswordPolicy` is built with that blocklist at boot, so a typo fails the start, not the first password change.
4. Check passwords before you create accounts. `PasswordService.check()` runs the same rules as every flow that sets a password. Pass the login and email, so the similarity rule can refuse `anna.kowalska2024` for the login `anna.kowalska`.

```ts sample
import { DI } from '@spinajs/di';
import { PasswordService } from '@spinajs/authn';
import type { PasswordViolation } from '@spinajs/authn';

export interface ImportRow {
  readonly login: string;
  readonly email: string;
  readonly password: string;
}

export interface RejectedRow {
  readonly login: string;
  readonly violations: readonly PasswordViolation[];
}

/** Validates a whole import file first, so a bad row does not leave half of the accounts created. */
export async function rejectedRows(rows: readonly ImportRow[]): Promise<RejectedRow[]> {
  const passwords = await DI.resolve(PasswordService);
  const rejected: RejectedRow[] = [];

  for (const row of rows) {
    const violations = await passwords.check(row.password, { login: row.login, email: row.email });
    if (violations.length > 0) {
      rejected.push({ login: row.login, violations });
    }
  }
  return rejected;
}
```

5. Show the rules in your forms. `GET /auth/password/policy` of [`@spinajs/authn-http`](../../authn-http/12-password-routes.md) answers `{ minLength, maxLength, pattern?, description? }` without a session; server code reads the same from `PasswordService.policy()`. A refused change or reset answers 400 `password_rejected` with the `violations`.

## How it works

`check()` runs, in order: a hard cap of 1024 code points, the length bounds (`too_short`, `too_long`), the JSON schema rule (`rule`), the similarity rule when a context is passed (`similar_to_identifier`), then the blocklist (`blocklisted`). It answers every violation at once; an empty list means the password is acceptable. Lengths count code points, and passwords are never trimmed or normalised.

The policy never runs at login. A login accepts 8 to 128 code points whatever `minLength` says, so raising `minLength` does not lock anyone out; it applies to the next password each user sets.

`HibpPasswordBlocklist` sends only the first five characters of the password's SHA-1 (k-anonymity) and fails open: a timeout or an error lets the password through with a warning on the `authn-local` log.

See [Password policy](../03-password-policy.md) and [Password blocklist](../04-password-blocklist.md) for every key and step.

## Variations

- **A rule in code.** Subclass `LocalPasswordPolicy`, override the protected `checkSync()` and register it with `DI.register(MyPolicy).as(LocalPasswordPolicy)`. A rule there also gates `generate()`. See [Policy: custom implementation](../03-password-policy.md#policy-custom-implementation).
- **Keep the breach check inside your network.** Point `authn.local.hibp.url` at a mirror of the range API, and tune `authn.local.hibp.timeoutMs` (default `2000`).
- **No breach check.** The shipped config names `HibpPasswordBlocklist` outside development and test, and nothing in them. Set `authn.local.policy.blocklist: null` to turn it off, or name it in development to try it.
- **Temporary passwords.** `LocalPasswordPolicy.generate()` draws a password that passes the bounds and the rule; `spinajs authn:password <login> --generate` sets one from the shell. See [CLI commands](../10-cli-commands.md).
- **Allow passwords close to the login.** `authn.local.policy.similarity: false` drops the `similar_to_identifier` rule.

## Pitfalls

- **A rule the generator cannot meet.** A pattern that needs a symbol, with the default letters-and-digits pool, makes `generate()` throw `UnexpectedServerError` after 10 draws. Add a symbol group to `authn.local.generator.characters`.
- **A blocklist registered but not named,** or named after a minifier renamed the class, never runs or fails the boot. Keep class names in production builds.
- **`check(password)` without a context** skips the similarity rule. Pass the identifiers the account will have.
- **An `isBlocked()` that throws** fails the change or reset that called it. Catch errors of your own remote calls and decide whether to fail open.

## See also

- [Password policy](../03-password-policy.md)
- [Password blocklist](../04-password-blocklist.md)
- [Password routes](../../authn-http/12-password-routes.md)
- [Create user accounts and invite people](../../users/recipes/01-create-and-invite-users.md)
