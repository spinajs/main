import { User } from './models.js';

export async function whereBranchesLoose(): Promise<void> {
  await User.query().whereAny({ Email: 'a' }, { Name: null }, function () {
    this.where('IsActive', true);
  });
  await User.query().where('Id', 1).orWhereAll({ Email: 'a', IsActive: true }).whereNone(false);
  await User.query()
    .orWhereNot('Email', 'a')
    .orWhereNot(function () {
      this.whereNull('Name');
    });
  await User.update({ Email: 'x' }).whereAny({ Id: 1 }, { Id: 2 });
  await User.destroy().whereNone({ IsActive: true });
}
