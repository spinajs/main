# Response contracts

Contract testing checks every JSON body the server sends against a schema and reports the ones that differ. It is a test mode: `@spinajs/testing` turns it on and supplies the schemas the compiler derived from your actions. Read [Contract tests](../testing/02-contract-tests.md) to use it. This page describes the part inside `@spinajs/http`, for a test harness of your own.

## How it works

1. The reply pipeline calls `guardResponseContract(res, container, route?)` for every reply, after the last `onAfter`.
2. Nothing is checked unless `http.contractTesting.enabled` is `true` and a validator is registered as `CONTRACT_VALIDATOR` in the container that serves the request.
3. When the reply calls `res.json(body)`, the body is copied through JSON and checked. A [problem document](11-error-handling.md#problem-bodies) goes to `checkSchema()` with `PROBLEM_DETAILS_SCHEMA`. Any other body goes to `checkResponse()` with the controller, the handler and the status.
4. A body with errors is recorded in `CONTRACT_VIOLATIONS`, when one is registered, and logged at `error`.
5. In `throw` mode the request then fails with `ResponseContractViolation`, answered as 500. A broken problem document is only recorded.

Replies that do not use `res.json` are not checked: files, streams, HTML, XML and empty bodies.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `http.contractTesting.enabled` | `boolean` | `false` | `true`, `false` | Checks reply bodies. Leave it off in production. |
| `http.contractTesting.mode` | `string` | `'throw'` | `'throw'`, `'log'` | `throw`: a body that breaks its schema answers 500. `log`: the body is sent and the violation recorded. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ContractValidator` | Value under `CONTRACT_VALIDATOR` | none | `manifestContractValidator(manifest)` of `@spinajs/testing` | Register an object with `checkResponse(route, body, status?)` and `checkSchema(schema, body)`. Return `null` when the body is fine or has no schema, else the list of errors (`ContractErrors`). |
| `ContractViolations` | Value under `CONTRACT_VIOLATIONS` | none | `ContractViolationLog` of `@spinajs/testing` | Register an object with `count`, `list` and `record(violation)`. |

`ContractRoute` is `{ controller, handler }`: the class name and the method name. `ContractViolation` adds `kind` (`'response'` or `'problem'`), `status` and `errors`.

### `ContractValidator`: custom implementation

Check that no reply of the app carries a password hash, whatever its schema says:

```ts sample
import { DI } from '@spinajs/di';
import { CONTRACT_VALIDATOR, CONTRACT_VIOLATIONS } from '@spinajs/http';
import type { ContractValidator, ContractViolation, ContractViolations } from '@spinajs/http';

const noPasswords: ContractValidator = {
  checkResponse: (_route, body) => (JSON.stringify(body).includes('"passwordHash"') ? [{ message: 'the body holds passwordHash' }] : null),
  checkSchema: () => null,
};

class Violations implements ContractViolations {
  public readonly list: ContractViolation[] = [];

  public get count() {
    return this.list.length;
  }

  public record(violation: ContractViolation) {
    this.list.push(violation);
  }
}

export const violations = new Violations();

// Before the server resolves, with http.contractTesting: { enabled: true, mode: 'log' }.
DI.register(noPasswords).asValue(CONTRACT_VALIDATOR.key);
DI.register(violations).asValue(CONTRACT_VIOLATIONS.key);
```

## Related

- [Contract tests](../testing/02-contract-tests.md): `createTestApp({ contractTesting })` and `installContractTesting()`.
- [Error handling](11-error-handling.md#problem-bodies): the problem document.
- [Responses](10-responses.md): what `res.json` sends.
