import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import { AI_TOOL_TARGETS, AiTool, aiToolForRoute, aiToolMarksOf, fromArg } from '../src/index.js';
import type { AiToolMark, AiToolOptions } from '../src/index.js';

class RemindInvoice {
  public id = 0;
}

const remindOptions: AiToolOptions = { name: 'invoices.remind', description: 'Sends a payment reminder for one overdue invoice', access: { permission: 'invoices:remind', resource: fromArg('id', 'invoice') }, input: RemindInvoice };

class InvoiceReminders {
  @AiTool(remindOptions)
  public remind(args: RemindInvoice): number {
    return args.id;
  }

  @AiTool({ name: 'invoices.overdue.list', effect: 'read', access: { permission: 'invoices:read' } })
  public overdue(): number[] {
    return [];
  }

  public static count(): number {
    return 0;
  }
}

class StrictInvoiceReminders extends InvoiceReminders {
  @AiTool({ name: 'invoices.remind.strict', access: { permission: 'invoices:remind' } })
  public override remind(args: RemindInvoice): number {
    return -args.id;
  }
}

class ArchivedInvoiceReminders extends InvoiceReminders {}

class TeamsController {
  public list(): string[] {
    return [];
  }
}

class AdminTeamsController extends TeamsController {}

const teamsOptions: AiToolOptions = { name: 'teams.list', description: 'Lists the teams the caller may see', effect: 'read' };
aiToolForRoute(TeamsController, 'list', teamsOptions);

const namesOf = (marks: readonly AiToolMark[]): string[] => marks.map((mark) => mark.options.name);

describe('@AiTool on a method', () => {
  it('stores a frozen copy of the options under the method name and leaves the method as it was', () => {
    const marks = aiToolMarksOf(InvoiceReminders);

    expect(marks).to.deep.equal([
      {
        kind: 'method',
        target: InvoiceReminders,
        member: 'remind',
        options: { name: 'invoices.remind', description: 'Sends a payment reminder for one overdue invoice', access: { permission: 'invoices:remind', resource: { from: 'arg', arg: 'id', type: 'invoice' } }, input: RemindInvoice },
      },
      { kind: 'method', target: InvoiceReminders, member: 'overdue', options: { name: 'invoices.overdue.list', effect: 'read', access: { permission: 'invoices:read' } } },
    ]);
    expect(Object.isFrozen(marks[0].options)).to.equal(true);
    expect(Object.isFrozen(remindOptions)).to.equal(false);
    expect(new InvoiceReminders().remind({ id: 7 })).to.equal(7);
  });

  it('records the class under each tool name and does not register it as a service', () => {
    const targets = DI.get(AI_TOOL_TARGETS);

    expect(targets?.get('invoices.remind')).to.equal(InvoiceReminders);
    expect(targets?.get('invoices.overdue.list')).to.equal(InvoiceReminders);
    expect(targets?.get('invoices.remind.strict')).to.equal(StrictInvoiceReminders);
    expect(DI.check(InvoiceReminders)).to.equal(false);
  });

  it('gives a subclass the marks it inherits; its own mark of a member replaces the inherited one', () => {
    expect(namesOf(aiToolMarksOf(ArchivedInvoiceReminders))).to.deep.equal(['invoices.remind', 'invoices.overdue.list']);
    expect(aiToolMarksOf(ArchivedInvoiceReminders)[0].target).to.equal(ArchivedInvoiceReminders);
    expect(namesOf(aiToolMarksOf(StrictInvoiceReminders))).to.deep.equal(['invoices.remind.strict', 'invoices.overdue.list']);
    expect(namesOf(aiToolMarksOf(InvoiceReminders))).to.deep.equal(['invoices.remind', 'invoices.overdue.list']);
  });

  it('refuses a static member', () => {
    expect(() => AiTool({ name: 'invoices.count' })(InvoiceReminders, 'count')).to.throw(InvalidArgument, "static member 'count'");
    expect(DI.get(AI_TOOL_TARGETS)?.has('invoices.count')).to.equal(false);
  });
});

describe('aiToolForRoute', () => {
  it('stores the options under the handler name, as a route mark of the controller', () => {
    const marks = aiToolMarksOf(TeamsController);

    expect(marks).to.deep.equal([{ kind: 'route', target: TeamsController, member: 'list', options: { name: 'teams.list', description: 'Lists the teams the caller may see', effect: 'read' } }]);
    expect(Object.isFrozen(marks[0].options)).to.equal(true);
    expect(Object.isFrozen(teamsOptions)).to.equal(false);
    expect(DI.get(AI_TOOL_TARGETS)?.get('teams.list')).to.equal(TeamsController);
    expect(namesOf(aiToolMarksOf(AdminTeamsController))).to.deep.equal(['teams.list']);
  });

  it('replaces the options when the same handler is declared again, but not a mark of @AiTool: both stay, that one first', () => {
    class PlansController {
      public list(): string[] {
        return [];
      }
    }

    aiToolForRoute(PlansController, 'list', { name: 'plans.list' });
    aiToolForRoute(PlansController, 'list', { name: 'plans.list', description: 'Lists the plans on sale', effect: 'read' });

    expect(aiToolMarksOf(PlansController)).to.have.length(1);
    expect(aiToolMarksOf(PlansController)[0].options).to.deep.equal({ name: 'plans.list', description: 'Lists the plans on sale', effect: 'read' });

    AiTool({ name: 'plans.list' })(PlansController.prototype, 'list');

    expect(aiToolMarksOf(PlansController).map(({ kind, member }) => [kind, member])).to.deep.equal([
      ['method', 'list'],
      ['route', 'list'],
    ]);
  });
});

describe('aiToolMarksOf', () => {
  it('reads without storing: a route declared later on a base class reaches a subclass that was only read', () => {
    class ReportsController {
      public monthly(): string {
        return '';
      }
    }
    class YearlyReportsController extends ReportsController {}

    expect(aiToolMarksOf(YearlyReportsController)).to.deep.equal([]);

    aiToolForRoute(ReportsController, 'monthly', { name: 'reports.monthly', effect: 'read' });

    expect(namesOf(aiToolMarksOf(YearlyReportsController))).to.deep.equal(['reports.monthly']);
  });
});

describe('a tool name', () => {
  it('is checked when the mark is made, and a refused mark stores nothing', () => {
    expect(() => AiTool({ name: 'Invoices.Remind' })).to.throw(InvalidArgument, 'is not a tool name');
    expect(() => AiTool({ name: 'dev.routes.list' })).to.throw(InvalidArgument, "reserved group 'dev'");
    expect(() => aiToolForRoute(TeamsController, 'list', { name: 'teams_list' })).to.throw(InvalidArgument, 'is not a tool name');

    expect(namesOf(aiToolMarksOf(TeamsController))).to.deep.equal(['teams.list']);
    expect(DI.get(AI_TOOL_TARGETS)?.has('teams_list')).to.equal(false);
  });

  it('belongs to one class: a second class is refused and stores nothing', () => {
    class CreditNotes {
      public remind(): number {
        return 0;
      }
    }

    expect(() => AiTool({ name: 'invoices.remind' })(CreditNotes.prototype, 'remind')).to.throw(InvalidArgument, "tool name 'invoices.remind' is already declared");
    expect(() => aiToolForRoute(CreditNotes, 'remind', { name: 'teams.list' })).to.throw(InvalidArgument, "tool name 'teams.list' is already declared");

    expect(aiToolMarksOf(CreditNotes)).to.deep.equal([]);
    expect(DI.get(AI_TOOL_TARGETS)?.get('invoices.remind')).to.equal(InvoiceReminders);
  });
});

describe('fromArg', () => {
  it('spells a resource whose id is an argument of the tool', () => {
    expect(fromArg('id', 'invoice')).to.deep.equal({ from: 'arg', arg: 'id', type: 'invoice' });
  });
});

describe('the map of targets', () => {
  it('keeps the marks made at import through a restore of the root container; a later mark leaves the map only', async () => {
    class LateReminders {
      public run(): number {
        return 0;
      }
    }

    const snapshot = DI.snapshot();
    AiTool({ name: 'invoices.late' })(LateReminders.prototype, 'run');
    expect(DI.get(AI_TOOL_TARGETS)?.get('invoices.late')).to.equal(LateReminders);

    await DI.restore(snapshot);

    expect(DI.get(AI_TOOL_TARGETS)?.get('invoices.remind')).to.equal(InvoiceReminders);
    expect(DI.get(AI_TOOL_TARGETS)?.has('invoices.late')).to.equal(false);
    expect(namesOf(aiToolMarksOf(LateReminders))).to.deep.equal(['invoices.late']);
  });
});
