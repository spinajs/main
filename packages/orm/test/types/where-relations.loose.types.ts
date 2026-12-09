import { User } from './models.js';

export async function whereRelationObjectsLoose(): Promise<void> {
  await User.query().where({ Team: { Name: 'x' } });
  await User.query().where({ Metadata: [{ Key: 'k' }, { Value: 'v' }] });
  await User.query().where({ Team: 5 });
  await User.where({ Team: { Name: 'x' } });
  await User.query().whereAny({ Team: { Name: 'x' } }, { Email: 'a' });
}
