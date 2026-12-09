import { Lazy } from '@spinajs/util';
import { User } from '../models.js';

export async function whereBranchesStrict(): Promise<void> {
  await User.query().whereAny({ Email: 'a' }, function () {
    this.where('Id', '>', 1);
  });

  // @ts-expect-error unknown column in a branch object
  User.query().whereAny({ Emial: 'a' });
  // @ts-expect-error the value does not match the column type
  User.query().whereAll({ Id: 'x' });
  User.query().whereNone(function () {
    // @ts-expect-error unknown column in a branch callback
    this.where('Nmae', 1);
  });
  // @ts-expect-error unknown column in orWhereNot
  User.query().orWhereNot('Nmae', 1);
  // @ts-expect-error a Lazy cannot be compiled inside a group, so it is no branch
  User.query().whereAny(new Lazy(() => undefined));
}
