import { isDeepStrictEqual } from 'node:util';
import { InvalidOperation } from '@spinajs/exceptions';
import { SelectQueryBuilder } from '@spinajs/orm';
import type { ISelectQueryBuilder, OrmDriver } from '@spinajs/orm';
import { CtClient, CtNode, CtOrder, CtOrderItem, CtOrderTag, CtTag } from './models.js';
import { readNamed, TRANSPARENCY_READS } from './reads.js';
import type { Ask, ReadArguments, TransparencyRead, Wrap } from './reads.js';
import type { TransparencyScope } from './scope.js';
import type { OverlapStep, ReadStep, SaveGraphStep, TransactionStep, TransparencyStep, WriteStep } from './steps.js';
import type { CacheTransparencySubject, TransparencyRefusal } from './subject.js';

/** A cached answer that differs from the uncached one, or a read the cache answered instead of refusing. */
export class TransparencyViolation extends Error {
  constructor(message: string) {
    super(`cache transparency: ${message}`);
    this.name = 'TransparencyViolation';
  }
}

class Rollback extends Error {}

interface Keys {
  readonly clients: readonly number[];
  readonly orders: readonly number[];
  readonly items: readonly number[];
  readonly tags: readonly number[];
  readonly nodes: readonly number[];
  readonly links: readonly number[];
}

const ENTRY_TTL = '1h';
const TABLES = ['ct_order_tag', 'ct_order_item', 'ct_order', 'ct_node', 'ct_tag', 'ct_client'];

const leave: Ask = <Q extends ISelectQueryBuilder<unknown>>(query: Q): Q => query;

const at = (keys: readonly number[], row: number): number => (keys.length === 0 ? 0 : (keys.at(row % keys.length) ?? 0));

async function keysOf(driver: OrmDriver, table: string): Promise<number[]> {
  const rows: unknown = await driver.select().from(table);
  if (!Array.isArray(rows)) return [];
  return rows.map((value: unknown) => (typeof value === 'object' && value !== null ? Number(Reflect.get(value, 'Id')) : Number.NaN)).sort((a, b) => a - b);
}

async function insertOrder(client: number, total: number): Promise<void> {
  await new CtOrder({ client_id: client, Total: total }).insert();
}

/** One statement for two rows, so plan C reports a key and a partition per row (P5). */
async function insertOrders(first: number, second: number, total: number): Promise<void> {
  await CtOrder.insert([
    { client_id: first, Total: total },
    { client_id: second, Total: total + 1 },
  ]);
}

async function updateOrder(id: number, data: Partial<CtOrder>): Promise<void> {
  const order: CtOrder | undefined = await CtOrder.where('Id', id).first();
  if (order !== undefined) await order.update(data);
}

async function destroyOrder(id: number): Promise<void> {
  const order: CtOrder | undefined = await CtOrder.where('Id', id).first();
  if (order !== undefined) await order.destroy();
}

async function insertItem(order: number, qty: number): Promise<void> {
  await new CtOrderItem({ order_id: order, Sku: `sku-${qty}`, Qty: qty }).insert();
}

async function destroyItem(id: number): Promise<void> {
  const item: CtOrderItem | undefined = await CtOrderItem.where('Id', id).first();
  if (item !== undefined) await item.destroy();
}

async function renameClient(id: number, name: string): Promise<void> {
  const client: CtClient | undefined = await CtClient.where('Id', id).first();
  if (client !== undefined) await client.update({ Name: name });
}

async function renameTag(id: number, name: string): Promise<void> {
  const tag: CtTag | undefined = await CtTag.where('Id', id).first();
  if (tag !== undefined) await tag.update({ Name: name });
}

async function moveNode(id: number, parent: number): Promise<void> {
  const node: CtNode | undefined = await CtNode.where('Id', id).first();
  if (node !== undefined) await node.update({ parent_id: parent === id ? 0 : parent });
}

/** One unit-of-work save: a changed order, a removed item (deleted as an orphan) and a new order. */
async function saveGraph(id: number, step: SaveGraphStep): Promise<void> {
  const client: CtClient | undefined = await CtClient.where('Id', id)
    .populate('Orders', function () {
      this.populate('Items');
    })
    .first();
  if (client === undefined) return;
  const changed = client.Orders.at(0);
  if (changed !== undefined) {
    changed.Total = step.retotal;
    const item = changed.Items.at(0);
    if (step.dropItem && item !== undefined) changed.Items.remove(item);
  }
  client.Orders.push(new CtOrder({ Total: step.total }));
  await client.save();
}

async function tagOrder(order: number, tag: number): Promise<void> {
  await new CtOrderTag({ order_id: order, tag_id: tag, Note: 'step' }).insert();
}

async function untagOrder(id: number): Promise<void> {
  const link: CtOrderTag | undefined = await CtOrderTag.where('Id', id).first();
  if (link !== undefined) await link.destroy();
}

async function bulkUpdate(total: number, below: number): Promise<void> {
  await CtOrder.update({ Total: total }).where('Total', '<', below);
}

async function bulkDeleteItems(order: number): Promise<void> {
  await CtOrderItem.destroy().where('order_id', order);
}

type OrderWrite = Extract<WriteStep, { readonly kind: 'insert-order' | 'insert-orders' | 'update-order' | 'move-order' | 'destroy-order' | 'tag-order' | 'untag-order' }>;

function writeOrder(step: OrderWrite, keys: Keys): Promise<void> {
  switch (step.kind) {
    case 'insert-order':
      return insertOrder(at(keys.clients, step.client), step.total);
    case 'insert-orders':
      return insertOrders(at(keys.clients, step.clients[0]), at(keys.clients, step.clients[1]), step.total);
    case 'update-order':
      return updateOrder(at(keys.orders, step.order), { Total: step.total });
    case 'move-order':
      return updateOrder(at(keys.orders, step.order), { client_id: at(keys.clients, step.client) });
    case 'destroy-order':
      return destroyOrder(at(keys.orders, step.order));
    case 'tag-order':
      return tagOrder(at(keys.orders, step.order), at(keys.tags, step.tag));
    case 'untag-order':
      return untagOrder(at(keys.links, step.link));
  }
}

/** Holds the rows of a select at the driver until let go: a read that began before a write ends after it (FX-2). */
class DriverGate {
  public held = 0;

  private armed = false;

  /** Selects to let pass before the one that is held. */
  private skip = 0;

  private reached: () => void = () => undefined;

  private release: () => void = () => undefined;

  private opened: Promise<void> = Promise.resolve();

  constructor(private readonly driver: OrmDriver) {
    const execute: unknown = Reflect.get(driver, 'execute');
    if (typeof execute !== 'function') throw new InvalidOperation('cacheTransparency: the driver has no execute()');
    // An own property over the prototype's method, for the length of one run; dispose() deletes it again.
    driver.execute = async (builder) => {
      const rows: unknown = await Reflect.apply(execute, driver, [builder]);
      if (this.armed && builder instanceof SelectQueryBuilder) {
        if (this.skip > 0) {
          this.skip -= 1;
          return rows;
        }
        this.armed = false;
        this.held += 1;
        this.reached();
        await this.opened;
      }
      return rows;
    };
  }

  /** Holds the select after the next `skip` ones, once its rows are read; settles when one is held. */
  public arm(skip = 0): Promise<void> {
    this.armed = true;
    this.skip = skip;
    this.opened = new Promise<void>((resolve) => {
      this.release = resolve;
    });
    return new Promise<void>((resolve) => {
      this.reached = resolve;
    });
  }

  public disarm(): void {
    this.armed = false;
  }

  public letGo(): void {
    this.armed = false;
    this.release();
  }

  public dispose(): void {
    this.letGo();
    Reflect.deleteProperty(this.driver, 'execute');
  }
}

export class TransparencyRunner {
  public reads = 0;

  public refusals = 0;

  private caseNumber = 0;

  private keys: Keys | undefined;

  /** The keys were read before the last write; the read that follows it uses them, then they are read again. */
  private keysStale = false;

  private readonly ask: Ask;

  private readonly wrapRead: Wrap | undefined;

  private readonly gate: DriverGate;

  constructor(
    private readonly driver: OrmDriver,
    private readonly subject: CacheTransparencySubject,
    private readonly scope: TransparencyScope,
  ) {
    this.ask = <Q extends ISelectQueryBuilder<unknown>>(query: Q): Q => this.subject.cache(query, ENTRY_TTL);
    const wrap = subject.wrap;
    this.wrapRead = wrap === undefined ? undefined : (query) => wrap(query, ENTRY_TTL);
    this.gate = new DriverGate(driver);
  }

  /** Overlap steps whose first read was held at the driver. */
  public get overlaps(): number {
    return this.gate.held;
  }

  public dispose(): void {
    this.gate.dispose();
  }

  /** Every read of the catalog on fresh rows, so later writes meet filled entries; then one generated sequence and every read once more. */
  public async runCase(steps: readonly TransparencyStep[]): Promise<void> {
    this.caseNumber += 1;
    await this.reset();
    for (const read of TRANSPARENCY_READS) {
      await this.compare(read, await this.argumentsAt(0, 50), 'start');
    }
    for (const [index, step] of steps.entries()) {
      await this.step(step, String(index));
    }
    for (const read of TRANSPARENCY_READS) {
      await this.compare(read, await this.argumentsAt(0, 50), 'end');
    }
  }

  private async step(step: TransparencyStep, path: string): Promise<void> {
    if (step.kind === 'read') return this.read(step, path);
    if (step.kind === 'overlap') return this.overlap(step, path);
    if (step.kind === 'transaction') return this.transaction(step, path);
    await this.write(step);
  }

  private async transaction(step: TransactionStep, path: string): Promise<void> {
    await this.atomically(step.rollback, async () => {
      for (const [index, inner] of step.steps.entries()) {
        const position = `${path}.${index}`;
        if (inner.kind !== 'savepoint') {
          await this.step(inner, position);
          continue;
        }
        await this.atomically(inner.rollback, async () => {
          for (const [nested, innermost] of inner.steps.entries()) await this.step(innermost, `${position}.${nested}`);
        });
      }
    });
  }

  /** A read that began before a write ends after it; the same read then runs once more, and again after the first stored its entry (plan A K2, K5). */
  private async overlap(step: OverlapStep, path: string): Promise<void> {
    const read = readNamed(step.read);
    const args = await this.argumentsAt(step.row, step.value);
    const held = this.gate.arm(step.hold);
    const first = this.serve(read, args);
    // A hit never reaches the driver, nor does a read with fewer selects than `hold`: nothing is held then, and the steps below run one after another.
    await Promise.race([held, first]);
    this.gate.disarm();
    await this.write(step.write);
    // A wrapped read reaches the cache within this call (the subject holds the resolved service), so a cache that joins
    // by key alone has joined the held computation when serve() returns: no timer orders the two (M3).
    const second = this.serve(read, args);
    void second.catch(() => undefined);
    // A .cache() read joins no computation: it ends before the first is let go, so the first's fill is the key's last store (M2).
    if (read.name !== 'orders-wrapped' || this.wrapRead === undefined) await second;
    this.gate.letGo();
    const answered = await second;
    await first;
    this.reads += 1;
    await this.against(read, args, answered, `${path}.after`);
    await this.compare(read, args, `${path}.late`);
  }

  /** One transaction, or a savepoint inside the one in scope; its steps run one after another. */
  private async atomically(rollback: boolean, body: () => Promise<void>): Promise<void> {
    try {
      await this.driver.transaction(async () => {
        await body();
        // The read after the commit addresses the rows known here, so it is the first statement after the commit's bumps.
        await this.knownKeys();
        if (rollback) throw new Rollback();
      });
    } catch (error) {
      if (!(error instanceof Rollback)) throw error;
    } finally {
      this.keysStale = true;
    }
  }

  private async read(step: ReadStep, path: string): Promise<void> {
    await this.compare(readNamed(step.read), await this.argumentsAt(step.row, step.value), path);
  }

  private async compare(read: TransparencyRead, args: ReadArguments, path: string): Promise<void> {
    this.reads += 1;
    if (read.refusal !== undefined) {
      await this.scope.bypassing(() => read.run(leave, args, this.wrapRead));
      await this.refused(read, read.refusal, args, path);
      return;
    }
    await this.against(read, args, await this.serve(read, args), path);
  }

  /** The cached read, before any other statement: a bump still on its way when a write returned must not land first (BET8-C-F5). */
  private serve(read: TransparencyRead, args: ReadArguments): Promise<unknown[]> {
    return read.run(read.auto === true ? leave : this.ask, args, this.wrapRead);
  }

  private async against(read: TransparencyRead, args: ReadArguments, served: unknown[], path: string): Promise<void> {
    const fresh = await this.scope.bypassing(() => read.run(leave, args, this.wrapRead));
    if (this.keysStale) {
      this.keys = undefined;
      this.keysStale = false;
    }
    if (!isDeepStrictEqual(served, fresh)) {
      throw new TransparencyViolation(
        `case ${this.caseNumber}, step ${path}: ${read.name} ${JSON.stringify(args)} answered ${JSON.stringify(served)} with the cache and ${JSON.stringify(fresh)} without it`,
      );
    }
  }

  private async refused(read: TransparencyRead, refusal: TransparencyRefusal, args: ReadArguments, path: string): Promise<void> {
    try {
      await read.run(this.ask, args);
    } catch (error) {
      if (this.subject.refusal(error) !== refusal) throw error;
      this.refusals += 1;
      return;
    }
    throw new TransparencyViolation(`case ${this.caseNumber}, step ${path}: ${read.name} was answered, but the query cache must refuse it (${refusal})`);
  }

  private async write(step: WriteStep): Promise<void> {
    if (this.keysStale) this.keys = undefined;
    const keys = await this.knownKeys();
    this.keysStale = true;
    switch (step.kind) {
      case 'insert-item':
        return insertItem(at(keys.orders, step.order), step.qty);
      case 'destroy-item':
        return destroyItem(at(keys.items, step.item));
      case 'rename-client':
        return renameClient(at(keys.clients, step.client), `client ${step.name}`);
      case 'rename-tag':
        return renameTag(at(keys.tags, step.tag), `tag ${step.name}`);
      case 'move-node':
        return moveNode(at(keys.nodes, step.node), at(keys.nodes, step.parent));
      case 'save-graph':
        return saveGraph(at(keys.clients, step.client), step);
      case 'bulk-update':
        return bulkUpdate(step.total, step.below);
      case 'bulk-delete-items':
        return bulkDeleteItems(at(keys.orders, step.order));
      default:
        return writeOrder(step, keys);
    }
  }

  private async argumentsAt(row: number, value: number): Promise<ReadArguments> {
    const keys = await this.knownKeys();
    return { client: at(keys.clients, row), order: at(keys.orders, row), node: at(keys.nodes, row), tag: at(keys.tags, row), value };
  }

  private async knownKeys(): Promise<Keys> {
    this.keys ??= {
      clients: await keysOf(this.driver, 'ct_client'),
      orders: await keysOf(this.driver, 'ct_order'),
      items: await keysOf(this.driver, 'ct_order_item'),
      tags: await keysOf(this.driver, 'ct_tag'),
      nodes: await keysOf(this.driver, 'ct_node'),
      links: await keysOf(this.driver, 'ct_order_tag'),
    };
    return this.keys;
  }

  private async reset(): Promise<void> {
    this.keys = undefined;
    this.keysStale = false;
    for (const table of TABLES) {
      await this.driver.truncate(table);
    }
    await CtClient.insert([{ Name: 'ann' }, { Name: 'bob' }, { Name: 'cid' }]);
    await CtTag.insert([{ Name: 'red' }, { Name: 'blue' }]);
    const [ann, bob] = await keysOf(this.driver, 'ct_client');
    await CtOrder.insert([
      { client_id: ann, Total: 10 },
      { client_id: ann, Total: 60 },
      { client_id: bob, Total: 30 },
    ]);
    const [first, second] = await keysOf(this.driver, 'ct_order');
    await CtOrderItem.insert([
      { order_id: first, Sku: 'a', Qty: 1 },
      { order_id: first, Sku: 'b', Qty: 2 },
      { order_id: second, Sku: 'c', Qty: 3 },
    ]);
    const [red] = await keysOf(this.driver, 'ct_tag');
    await CtOrderTag.insert({ order_id: first, tag_id: red, Note: 'seed' });
    await CtNode.insert({ Name: 'root' });
    const [root] = await keysOf(this.driver, 'ct_node');
    await CtNode.insert([
      { Name: 'left', parent_id: root },
      { Name: 'right', parent_id: root },
    ]);
    this.scope.enter(this.caseNumber);
  }
}
