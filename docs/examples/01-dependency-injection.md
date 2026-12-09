# Dependency injection

A service that depends on an abstract class, and the container that hands it the registered implementation. Packages: `@spinajs/di`.

## The code

```ts sample title="src/services/password-hasher.ts"
import { randomBytes, scryptSync } from 'node:crypto';
import { Injectable } from '@spinajs/di';

export abstract class PasswordHasher {
  public abstract hash(password: string): string;
}

@Injectable(PasswordHasher)
export class ScryptHasher extends PasswordHasher {
  public hash(password: string): string {
    const salt = randomBytes(16).toString('hex');
    return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
  }
}
```

```ts sample title="src/services/signup.ts"
import { Autoinject, Injectable } from '@spinajs/di';
import { PasswordHasher } from './password-hasher.js';

@Injectable()
export class SignupService {
  @Autoinject()
  protected Hasher: PasswordHasher;

  public signup(email: string, password: string) {
    return { email, passwordHash: this.Hasher.hash(password) };
  }
}
```

```ts sample title="src/index.ts"
import { DI } from '@spinajs/di';
import './services/password-hasher.js';
import { SignupService } from './services/signup.js';

const signup = await DI.resolve(SignupService);
console.log(signup.signup('ada@example.com', 'correct horse battery staple'));
```

## What happens

1. Importing `password-hasher.ts` runs `@Injectable(PasswordHasher)`: the root container registers `ScryptHasher` under the key `PasswordHasher` and under its own name.
2. `DI.resolve(SignupService)` builds `SignupService`. Its `@Autoinject()` property has the declared type `PasswordHasher`, so the container resolves that key.
3. The last registration under `PasswordHasher` wins: `ScryptHasher` is built once (singleton by default) and assigned to `Hasher`.
4. To use another hasher, register it under the same key after the default is imported and before the first resolve: `DI.register(Argon2Hasher).as(PasswordHasher)`.

## Next

- [`@spinajs/di`](../di/README.md): lifetimes, factories, child containers and named services.
- [Configuration](02-configuration.md): inject config values into the same services.
