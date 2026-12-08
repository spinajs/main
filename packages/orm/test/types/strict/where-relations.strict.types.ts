import { User } from '../models.js';

export async function whereRelationObjectsStrict(): Promise<void> {
  await User.query().where({ Team: { Name: 'x' } });

  // @ts-expect-error unknown column of the related model
  User.query().where({ Team: { Nmae: 'x' } });
  // @ts-expect-error the value does not match the related column's type
  User.query().where({ Metadata: [{ Key: 1 }] });
}
