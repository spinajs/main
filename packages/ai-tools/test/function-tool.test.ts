import 'mocha';
import { expect } from 'chai';
import { DI, isConstructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import { AI_TOOL_TARGETS, AiTool, defineAiTool } from '../src/index.js';
import type { AiFunctionToolOptions } from '../src/index.js';

class VatRateDto {
  public country = '';
}

const rates = new Map<string, number>([
  ['DE', 19],
  ['PL', 23],
]);

const vatRateOptions: AiFunctionToolOptions<VatRateDto, number> = {
  name: 'tax.rate',
  description: 'VAT rate for a country code',
  effect: 'read',
  access: { permission: 'tax:read' },
  input: VatRateDto,
  output: { type: 'number' },
  run: ({ country }) => rates.get(country) ?? 0,
};

const vatRate = defineAiTool(vatRateOptions);

describe('defineAiTool', () => {
  it('returns a frozen tool with its name and a frozen copy of the options, `run` included', async () => {
    expect(vatRate).to.deep.equal({ name: 'tax.rate', options: vatRateOptions });
    expect(vatRate.options.run).to.equal(vatRateOptions.run);
    expect(await vatRate.options.run({ country: 'PL' })).to.equal(23);
    expect(Object.isFrozen(vatRate)).to.equal(true);
    expect(Object.isFrozen(vatRate.options)).to.equal(true);
    expect(Object.isFrozen(vatRateOptions)).to.equal(false);
  });

  it('records the tool under its name in AI_TOOL_TARGETS, as a value that is not a class', () => {
    const recorded = DI.get(AI_TOOL_TARGETS)?.get('tax.rate');

    expect(recorded).to.equal(vatRate);
    expect(isConstructor(recorded)).to.equal(false);
  });

  it('refuses a bad name at once and records nothing', () => {
    expect(() => defineAiTool({ name: 'tax_rate', effect: 'read', access: { permission: 'tax:read' }, run: () => 0 })).to.throw(InvalidArgument, 'is not a tool name');
    expect(() => defineAiTool({ name: 'dev.tax.rate', effect: 'read', access: { permission: 'tax:read' }, run: () => 0 })).to.throw(InvalidArgument, "reserved group 'dev'");

    expect(DI.get(AI_TOOL_TARGETS)?.has('tax_rate')).to.equal(false);
    expect(DI.get(AI_TOOL_TARGETS)?.has('dev.tax.rate')).to.equal(false);
  });

  it('refuses a name another tool has and keeps the first tool', () => {
    class TaxOffices {
      @AiTool({ name: 'tax.offices.list', effect: 'read', access: { permission: 'tax:read' } })
      public list(): string[] {
        return [];
      }
    }

    expect(() => defineAiTool({ name: 'tax.rate', effect: 'read', access: { permission: 'tax:read' }, run: () => 0 })).to.throw(InvalidArgument, "tool name 'tax.rate' is already declared");
    expect(() => defineAiTool({ name: 'tax.offices.list', effect: 'read', access: { permission: 'tax:read' }, run: () => [] })).to.throw(InvalidArgument, "tool name 'tax.offices.list' is already declared");

    expect(DI.get(AI_TOOL_TARGETS)?.get('tax.rate')).to.equal(vatRate);
    expect(DI.get(AI_TOOL_TARGETS)?.get('tax.offices.list')).to.equal(TaxOffices);
  });

  it('checks only the name: access is required by the type', () => {
    // @ts-expect-error a function tool needs access
    const open = defineAiTool({ name: 'tax.open', effect: 'read', run: () => 0 });

    expect(open.options.access).to.equal(undefined);
  });
});
