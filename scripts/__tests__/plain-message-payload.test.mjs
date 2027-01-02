import { describe, it } from 'node:test';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { rule } from '../lint-rules/plain-message-payload.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

new RuleTester({ languageOptions: { parser: tseslint.parser } }).run('plain-message-payload', rule, {
  valid: [
    // a constructor argument that is not a field stays at home
    "import type { User } from '../models/User.js'; @Event() class UserEvent extends QueueEvent { public UserUUID: string; constructor(user?: User) { super(); } }",
    '@Event() class EmailSent extends QueueEvent { public SentAt: DateTime; public hydrate(payload: unknown) { super.hydrate(payload); } }',
    "import { User } from '../models/User.js'; @Event() class UserRenamed extends UserEvent { public Uuid: User['Uuid']; public Error: string; }",
    'class Session { public CreatedAt: DateTime; }',
  ],
  invalid: [
    { code: '@Event() class UserLoginFailed extends UserEvent { constructor(user: User, public Error: Error) { super(user); } }', errors: [{ messageId: 'error', data: { field: 'Error' } }] },
    { code: "import { User } from '../models/User.js'; @Event() class UserMetadataChange extends UserEvent { constructor(public user: User) { super(user); } }", errors: [{ messageId: 'model', data: { field: 'user', name: 'User' } }] },
    { code: '@Event() class UserCreated extends UserEvent { public RegisteredAt: DateTime; }', errors: [{ messageId: 'date', data: { field: 'RegisteredAt', name: 'DateTime' } }] },
    { code: "import type { User } from '../models/User.js'; class Export extends QueueJob { public Users: User[]; public Since: Date | null; }", errors: [{ messageId: 'model' }, { messageId: 'date' }] },
  ],
});
