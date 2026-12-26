# Extending generated types

The generated file is build output: it starts with `Do not edit`, and the next `spinajs generate:client` overwrites it. Put your code in files next to it.

Generated DTOs are `interface`s (`UserDto`, `CreateUserDto`), because the client receives plain JSON: no class, no methods, and a date is the string the server sent. Add behaviour in one of these ways.

## A class merged with the DTO interface

The interface supplies the fields, the class the behaviour:

```ts sample
import { fromClass } from '@spinajs/client/runtime';

// In the app this comes from './generated/client.js'.
interface UserDto {
  id: number;
  email: string;
  name?: string;
}

export interface User extends UserDto {}
export class User {
  static from(dto: UserDto): User {
    return fromClass(User).decode({ ...dto });
  }

  get label(): string {
    return this.name ?? this.email;
  }
}
```

Do not write `Object.assign(new User(), dto)` here. A JSON reply with a `"__proto__"` key makes `Object.assign` run the `__proto__` setter and replace the instance's prototype with the reply's object. `fromClass` defines the keys instead of assigning them, and skips `__proto__`, `constructor` and `prototype`. Nested plain objects keep such keys as own data properties, which is harmless until a hand-written copy loop assigns them.

## A wrapper around the client

The app gets models, and every route you did not wrap passes through, because the spread keeps the generated methods:

```ts
import { createAppClient } from './generated/client.js';
import { User } from './user.js';

const raw = createAppClient({ baseUrl: 'https://api.example.com' });

export const api = {
  ...raw,
  users: {
    ...raw.users,
    get: async (id: number) => User.from(await raw.users.get(id)),
  },
};
```

A route added on the server and regenerated shows up on `api.users` with its generated types, until you wrap it.

## Plain functions

`export const label = (user: UserDto) => user.name ?? user.email;` needs no class and works on what the client returns.

## Registered models

With `--models` the client builds the instances itself: dates arrive as `Date` or luxon `DateTime`, decimals as `Decimal`, and a DTO as your class, nested relations included. The same objects can be sent back. `createAppClient({ formats, models })` replaces the wrapper above for replies; see [Client models](models.md).

```ts
const api = createAppClient({
  baseUrl: 'https://api.example.com',
  formats: { 'date-time': dateCodec },
  models: { UserDto: fromClass(User) },
});

const user = await api.users.get(7); // User
```

## Keep your code in step

Regenerate in CI and compile, so a server change that breaks a wrapper fails the build instead of production. The commands are in [In CI](generator.md#in-ci).

## Related

- [Client models](models.md): codecs, model entries and what is sent back to the server.
- [The generator](generator.md): what `client.ts` holds and how a DTO gets its name.
- [Calling the API](calling-the-api.md): the methods that a wrapper passes through.
