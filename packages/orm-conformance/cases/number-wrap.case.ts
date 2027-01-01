import { NumberWrapper, SortOrder, Wrapper } from '@spinajs/orm';

import { CfUser, defineCase } from '../src/index.js';

export const NUMBER_WRAP_CASES = [
  defineCase({
    name: 'where-number-wrap',
    seed: { cf_users: ['9', '10.5', '-2'].map((Name) => ({ Name, Active: true })) },
    order: 'unordered',
    expected: ['10.5'],
    run: async () => (await CfUser.where(Wrapper.Number('Name'), '>', 9)).map((u) => u.Name),
  }),
  defineCase({
    name: 'order-number-wrap',
    seed: { cf_users: ['9', '10.5', '-2', '100'].map((Name) => ({ Name, Active: true })) },
    order: 'ordered',
    expected: ['100', '10.5', '9', '-2'],
    run: async () => (await CfUser.query().order({ column: 'Name', order: SortOrder.DESC, wrapper: NumberWrapper })).map((u) => u.Name),
  }),
];
