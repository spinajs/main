import 'mocha';
import { expect } from 'chai';
import { ModelBase, Primary } from '@spinajs/orm';

import { cascadePlan, graphFromOrm } from '../src/index.js';
import type { GraphEdge, PersonalModels, RelationGraph } from '../src/index.js';
import { Order, OrderNote, User, Newsletter } from './models/shop.js';
import { Customer, CustomerNote, GRAPH_MODELS, Message, OrderItem, Team, TeamMember, TeamSettings } from './models/graph.js';
import { byText } from '../src/graph.js';
import { boot, shutdown } from './support/db.js';

class Seat extends ModelBase<Seat> {
  @Primary() public TeamId: number;
  @Primary() public UserId: number;
}

const TABLE = new Map(
  Object.entries({
    User: 'users',
    Order: 'orders',
    OrderNote: 'order_notes',
    Newsletter: 'newsletters',
    Team: 'teams',
    TeamMember: 'team_members',
    TeamSettings: 'team_settings',
    Message: 'messages',
    Customer: 'customers',
    CustomerNote: 'customer_notes',
    OrderItem: 'order_items',
    AuditNote: 'audit_notes',
    Invoice: 'invoices',
  }),
);

/** `From.Column>To.Column`; after the column `?` marks a nullable key and `~` one of unknown nullability; `@Junction` an edge of a many-to-many relation. */
function edge(spec: string): GraphEdge {
  const m = /^(\w+)\.(\w+)([?~]?)>(\w+)\.(\w+)(?:@(\w+))?$/.exec(spec);
  if (!m) throw new Error(`bad edge ${spec}`);
  return { from: m[1], column: m[2], nullable: m[3] === '~' ? undefined : m[3] === '?', to: m[4], toColumn: m[5], ...(m[6] ? { via: m[6] } : {}) };
}

function graphOf(specs: readonly string[], extra: readonly string[] = []): RelationGraph {
  const edges = specs.map(edge);
  const ids = new Set([...edges.flatMap((e) => [e.from, e.to]), ...extra]);
  return { models: new Map([...ids].map((id) => [id, { id, table: TABLE.get(id) ?? id, pk: 'Id', connection: 'sqlite' }])), edges };
}

const ORDER = 'Order.UserId>User.Id';
const NOTE = 'OrderNote.OrderId>Order.Id';
const NEWSLETTER = 'Newsletter.UserId>User.Id';
const REPLY = 'OrderNote.ReplyToId?>OrderNote.Id';
const OWNER = 'Team.OwnerId>User.Id';
const MEMBER_TEAM = 'TeamMember.TeamId>Team.Id';
const MEMBER_USER = 'TeamMember.UserId>User.Id@TeamMember';
const SETTINGS = 'TeamSettings.TeamId>Team.Id';
const MANAGER = 'User.ManagerId?>User.Id';
const USER_TEAM = 'User.TeamId?>Team.Id';
const SENDER = 'Message.SenderId>User.Id';
const RECIPIENT = 'Message.RecipientId>User.Id';
const ACCOUNT_MANAGER = 'Customer.AccountManagerId?>User.Id';
const CUSTOMER_NOTE = 'CustomerNote.CustomerId>Customer.Id';
const ITEM_ORDER = 'OrderItem.OrderId>Order.Id';
const REVIEWER = 'OrderItem.ReviewerId?>User.Id';

const BASE = [ORDER, NOTE, NEWSLETTER];
const TEAM = [OWNER, MEMBER_TEAM, MEMBER_USER, SETTINGS];
const CUSTOMER = [ACCOUNT_MANAGER, CUSTOMER_NOTE];

const graph = graphOf(BASE);
const teamGraph = graphOf(TEAM);
const managerAndTeamCycleGraph = graphOf([...TEAM, MANAGER, USER_TEAM]);
const messageGraph = graphOf([SENDER, RECIPIENT]);
const customerGraph = graphOf([...BASE, ...CUSTOMER]);
const graphWithAuditNote = graphOf(BASE, ['AuditNote']);
const orderItemGraph = graphOf([...BASE, ITEM_ORDER, REVIEWER]);
const replyGraph = graphOf([...BASE, REPLY]);
const fullGraph = graphOf([...BASE, REPLY, ...TEAM, MANAGER, USER_TEAM, SENDER, RECIPIENT, ...CUSTOMER, ITEM_ORDER, REVIEWER]);

const blank = (...columns: string[]) => ({ erase: 'blank' as const, columns });

function modelsOf(subjects: readonly string[], personal: Record<string, { erase: 'blank' | 'delete'; columns: readonly string[] }>): PersonalModels {
  return { subjects: new Set(subjects), personal: new Map(Object.entries(personal)) };
}

const USER = blank('Email', 'Name');
const models = modelsOf(['User'], {
  User: USER,
  Order: blank('DeliveryAddress'),
  OrderNote: blank('Text'),
  Newsletter: { erase: 'delete', columns: ['Email'] },
  AuditNote: blank('Text'),
});
const teamModels = modelsOf(['User'], { User: USER, TeamMember: blank('Nickname'), TeamSettings: blank('Motto') });
const messageModels = modelsOf(['User'], { User: USER, Message: blank('Body') });
const customerModels = modelsOf(['User', 'Customer'], { User: USER, Order: blank('DeliveryAddress'), OrderNote: blank('Text'), CustomerNote: blank('Text') });

const keysOf = (paths: readonly (readonly GraphEdge[])[]) => paths.map((p) => p.map((e) => `${e.from}.${e.column}`));

function normalise(g: RelationGraph) {
  return {
    models: [...g.models.values()].sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...g.edges].sort((a, b) => `${a.from}.${a.column}`.localeCompare(`${b.from}.${b.column}`)),
  };
}

describe('cascadePlan', () => {
  it('orders referencing tables before the subject and blanks personal columns', () => {
    const plan = cascadePlan(graph, 'User', models);
    expect(plan.steps.map((s) => [s.model, s.action])).to.deep.eq([
      ['OrderNote', 'blank'],
      ['Order', 'blank'],
      ['Newsletter', 'delete'],
      ['User', 'blank'],
    ]);
    expect(plan.steps.find((s) => s.model === 'OrderNote')!.paths.map((p) => p.map((e) => e.from))).to.deep.eq([['Order', 'OrderNote']]);
    expect(plan.steps.find((s) => s.model === 'User')).to.deep.include({ table: 'users', paths: [[]], columns: ['Email', 'Name'] });
  });

  it('does not reach rows of other subjects through a shared table', () => {
    const plan = cascadePlan(teamGraph, 'User', teamModels);
    const member = plan.steps.find((s) => s.model === 'TeamMember')!;
    expect(keysOf(member.paths)).to.deep.eq([['TeamMember.UserId']]);
    expect(member.onlyThrough).to.deep.eq(['UserId']);
    expect(plan.steps.find((s) => s.model === 'TeamSettings')!.paths.map((p) => p.map((e) => e.from))).to.deep.eq([['Team', 'TeamSettings']]);
  });

  it('keeps every key of a table with two keys to the subject', () => {
    const message = cascadePlan(messageGraph, 'User', messageModels).steps.find((s) => s.model === 'Message')!;
    expect(message.paths.map((p) => p[0].column).sort()).to.deep.eq(['RecipientId', 'SenderId']);
    expect(message.onlyThrough).to.eq(undefined);
  });

  it('never enters the subject model again: self reference and cycle', () => {
    const plan = cascadePlan(managerAndTeamCycleGraph, 'User', teamModels);
    expect(plan.steps.filter((s) => s.model === 'User').map((s) => s.paths)).to.deep.eq([[[]]]);
    expect(keysOf(plan.steps.find((s) => s.model === 'Team')!.paths)).to.deep.eq([['Team.OwnerId']]);
    expect(plan.steps.at(-1)!.model).to.eq('User');
  });

  it('never enters another data-subject model', () => {
    const plan = cascadePlan(customerGraph, 'User', customerModels);
    expect(plan.steps.map((s) => s.model)).to.not.include.members(['Customer', 'CustomerNote']);
    expect(plan.otherSubjects).to.deep.eq(['CustomerNote']);
    expect(cascadePlan(customerGraph, 'Customer', customerModels).otherSubjects).to.not.include('User');
    expect(plan.unreachable).to.deep.eq([]);
    expect(cascadePlan(customerGraph, 'Customer', customerModels).steps.map((s) => s.model)).to.deep.eq(['CustomerNote', 'Customer']);
  });

  it('lists personal models no plan reaches', () => {
    expect(cascadePlan(graphWithAuditNote, 'User', models).unreachable).to.deep.eq(['AuditNote']);
  });

  it('marks an owned model whose other edges were not followed', () => {
    const item = cascadePlan(orderItemGraph, 'User', models).steps.find((s) => s.model === 'OrderItem')!;
    expect(item.paths.map((p) => p.map((e) => e.column))).to.deep.eq([['ReviewerId']]);
    expect(item.onlyThrough).to.deep.eq(['ReviewerId']);
    expect(item.action).to.eq('keep');
  });

  it('orders a non-subject cycle by path length and stays stable', () => {
    const a = cascadePlan(replyGraph, 'User', models);
    expect(a.steps.map((s) => s.model)).to.deep.eq(cascadePlan(replyGraph, 'User', models).steps.map((s) => s.model));
    expect(
      a.steps
        .find((s) => s.model === 'OrderNote')!
        .paths.map((p) => p.length)
        .sort(),
    ).to.deep.eq([2, 3]);
    expect(a.steps.map((s) => s.model)).to.deep.eq(['OrderNote', 'Order', 'Newsletter', 'User']);
  });

  it('orders the steps of one cycle by their longest path', () => {
    const cycle = graphOf([ORDER, 'Invoice.OrderId>Order.Id', 'Order.InvoiceId?>Invoice.Id']);
    expect(cascadePlan(cycle, 'User', models).steps.map((s) => s.model)).to.deep.eq(['Invoice', 'Order', 'User']);
  });

  it('refuses a subject model that is no data subject', () => {
    expect(() => cascadePlan(graph, 'Order', models)).to.throw(/Order is no @DataSubject model/);
  });
});

describe('cascadePlan out of the steps and into deleted rows', () => {
  const ADDRESS = 'User.AddressId?>Address.Id';
  const CLICK_USER = 'NewsletterClick.UserId>User.Id';
  const NOTE_NEWSLETTER = 'NewsletterNote.NewsletterId>Newsletter.Id';
  const NEWSLETTER_DELETE = { erase: 'delete' as const, columns: ['Email'] };

  it('follows the subject row out to a personal address', () => {
    const plan = cascadePlan(graphOf([...BASE, ADDRESS, 'Invoice.OrderId>Order.Id', 'Invoice.BillingId?>Billing.Id']), 'User', modelsOf(['User'], { User: USER, Order: blank('DeliveryAddress'), Address: blank('Street'), Billing: blank('Iban') }));
    expect(plan.outward.map((o) => [o.model, o.table, `${o.edge.from}.${o.edge.column}`, o.columns])).to.deep.eq([['Address', 'Address', 'User.AddressId', ['Street']]]);
    // Invoice is a keep step: nothing of the person in it, so its keys are not followed out.
    expect(plan.unreachable).to.deep.eq(['Billing']);
  });

  it("does not follow an edge out to another subject or to another subject's row", () => {
    const g = graphOf([SENDER, RECIPIENT, MANAGER, 'Message.ReplyToId?>Message.Id', CLICK_USER, 'Message.ClickId?>NewsletterClick.Id', ...CUSTOMER, 'Message.CustomerId?>Customer.Id', 'Message.CustomerNoteId?>CustomerNote.Id', ORDER, NOTE, 'Order.LastNoteId?>OrderNote.Id']);
    const personal = { User: USER, Message: blank('Body'), NewsletterClick: blank('Ip'), Customer: blank('Name'), CustomerNote: blank('Text'), Order: blank('DeliveryAddress'), OrderNote: blank('Text') };
    expect(cascadePlan(g, 'User', modelsOf(['User', 'Customer'], personal)).outward).to.deep.eq([]);
  });

  it('nullifies a nullable reference to deleted rows', () => {
    const plan = cascadePlan(graphOf([...BASE, 'NewsletterTag.NewsletterId?>Newsletter.Id']), 'User', models);
    expect(plan.nullify.map((n) => [n.model, n.edge.column, n.edge.to])).to.deep.eq([['NewsletterTag', 'NewsletterId', 'Newsletter']]);
    expect(plan.blocked).to.deep.eq([]);
  });

  it('blocks a non-nullable or unknown reference to deleted rows, personal or not, in the plan or not', () => {
    const g = graphOf([...BASE, CLICK_USER, 'NewsletterClick.NewsletterId>Newsletter.Id', NOTE_NEWSLETTER, 'NewsletterDraft.NewsletterId~>Newsletter.Id', 'NewsletterLog.NewsletterId>Newsletter.Id', ...CUSTOMER, 'CustomerNote.NewsletterId>Newsletter.Id']);
    const personal = { User: USER, Newsletter: NEWSLETTER_DELETE, NewsletterNote: blank('Text'), NewsletterLog: { erase: 'delete' as const, columns: ['Address'] }, CustomerNote: blank('Text') };
    const plan = cascadePlan(g, 'User', modelsOf(['User', 'Customer'], personal));
    expect(plan.blocked.map((b) => [b.model, b.edge?.column, b.reason])).to.deep.eq([
      ['CustomerNote', 'NewsletterId', 'references-deleted-rows'],
      ['NewsletterClick', 'NewsletterId', 'references-deleted-rows'],
      ['NewsletterDraft', 'NewsletterId', 'unknown-nullability'],
      ['NewsletterNote', 'NewsletterId', 'references-deleted-rows'],
    ]);
    expect(keysOf(plan.steps.find((s) => s.model === 'NewsletterClick')!.paths)).to.deep.eq([['NewsletterClick.UserId']]);
  });

  it('checks a key an earlier delete step was not entered through', () => {
    const g = graphOf([...BASE, CLICK_USER, 'NewsletterClick.NewsletterId>Newsletter.Id']);
    const plan = cascadePlan(g, 'User', modelsOf(['User'], { User: USER, Newsletter: NEWSLETTER_DELETE, NewsletterClick: { erase: 'delete', columns: ['Ip'] } }));
    expect(plan.blocked.map((b) => [b.model, b.edge?.column, b.reason])).to.deep.eq([['NewsletterClick', 'NewsletterId', 'references-deleted-rows']]);
  });

  it('blocks a delete inside a cycle', () => {
    const g = graphOf(['Post.AuthorId>User.Id', 'Post.ThreadId>Thread.Id', 'Thread.LastPostId?>Post.Id']);
    const plan = cascadePlan(g, 'User', modelsOf(['User'], { User: USER, Post: { erase: 'delete', columns: ['Body'] }, Thread: { erase: 'delete', columns: ['Title'] } }));
    expect(plan.blocked.filter((b) => b.reason === 'delete-in-cycle').map((b) => b.model)).to.deep.eq(['Thread', 'Post']);
  });
});

describe('graphFromOrm', () => {
  after(shutdown);

  it('reads the same graph from ORM descriptors as from the fixture', async () => {
    await boot({ extra: [...GRAPH_MODELS.keys()] });
    const allFixtureModels = [User, Order, OrderNote, Newsletter, Team, TeamMember, TeamSettings, Message, Customer, CustomerNote, OrderItem];
    expect(normalise(graphFromOrm(allFixtureModels))).to.deep.eq(normalise(fullGraph));
  });

  it('gives a model with a composite primary key no pk', () => {
    const models = graphFromOrm([Seat, Order]).models;
    expect([models.get('Seat')?.pk, models.get('Order')?.pk]).to.deep.eq(['', 'Id']);
  });

  it('sorts in code-point order, whatever the host locale', () => {
    expect(['b', 'B', 'a', 'ch', 'h'].sort(byText)).to.deep.eq(['B', 'a', 'b', 'ch', 'h']);
  });
});
