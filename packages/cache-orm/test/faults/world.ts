import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_CACHE, InProcessTagBus, MemoryCacheStore, NamedCache, TieredCacheStore, cacheSettings } from '@spinajs/cache';
import type { CacheEntry, CacheHost, CacheService, CacheStore, CacheStoreRead, CacheStoreReadOptions, TagBump } from '@spinajs/cache';
import { SelectQueryBuilder } from '@spinajs/orm';
import { SimClock, SimCrash, SimFaults, SimRandom, SimReplicas, currentContext, runInContext } from '@spinajs/simulation';
import type { FaultRule } from '@spinajs/simulation';
import { DbTagBus, planStatement, statementKey } from '../../src/index.js';
import { mainDriver, seed } from '../support/app.js';
import { Customer, Invoice } from '../support/models.js';

export type Transport = 'db' | 'pubsub';
export type Tiering = 'memory' | 'tiered';

/** Every read of the fault suite asks for one minute; a TTL bound is reached by moving Date past it. */
export const FAULT_TTL_MS = 60_000;

const outage = (): Error => new Error('simulated outage of the shared cache tier');

/** The shared lower tier; the suite takes it down as a Redis outage would. */
export class OutageStore extends MemoryCacheStore {
  public down = false;

  public override get(key: string, _options?: CacheStoreReadOptions): Promise<CacheStoreRead | undefined> {
    return this.down ? Promise.reject(outage()) : super.get(key);
  }

  public override set(key: string, entry: CacheEntry): Promise<void> {
    return this.down ? Promise.reject(outage()) : super.set(key, entry);
  }

  public override delete(key: string): Promise<void> {
    return this.down ? Promise.reject(outage()) : super.delete(key);
  }

  public override versions(tags: readonly string[]): Promise<readonly string[]> {
    return this.down ? Promise.reject(outage()) : super.versions(tags);
  }

  public override bump(bumps: readonly TagBump[]): Promise<void> {
    return this.down ? Promise.reject(outage()) : super.bump(bumps);
  }
}

/** DbTagBus whose delivery after the commit is a fault point: a crash there is a crash between commit and local apply. */
export class FaultyDbTagBus extends DbTagBus {
  public faults: SimFaults | undefined;

  // deliver() is synchronous and nobody awaits it: a crash throws here, a delay defers the delivery, and a crash while
  // parked delivers nothing.
  protected override deliver(bumps: readonly TagBump[]): void {
    const delayed = this.faults?.point('test.cache.deliver');
    if (delayed === undefined) {
      super.deliver(bumps);
      return;
    }
    void delayed.then(
      () => super.deliver(bumps),
      () => undefined,
    );
  }
}

/** The in-process bus as a pub/sub link: a crash at publishing loses the message for every replica. */
export class FaultyInProcessTagBus extends InProcessTagBus {
  public faults: SimFaults | undefined;

  public override async publish(bumps: readonly TagBump[]): Promise<void> {
    await this.faults?.point('test.cache.publish');
    await super.publish(bumps);
  }
}

function selectOf(value: unknown): SelectQueryBuilder {
  if (!(value instanceof SelectQueryBuilder)) throw new Error('the fault suite reads select builders');
  return value;
}

function rowsOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('a select answered no rows');
  const rows: unknown[] = value;
  return rows;
}

export interface FaultWorldOptions {
  readonly transport: Transport;
  readonly tiering: Tiering;
  readonly seed: number;
  readonly rules: readonly FaultRule[];
}

/** One process's cache: a NamedCache over a store of its own and, with DbTagBus, a tail of its own. */
export class CacheReplica {
  public cache!: NamedCache;

  public tail: DbTagBus | undefined;

  private untail: (() => void) | undefined;

  constructor(
    public readonly name: string,
    private readonly world: FaultWorld,
  ) {}

  public start(): void {
    this.cache = new NamedCache(DEFAULT_CACHE, this.world.host(this.world.storeFor()));
    if (this.world.options.transport !== 'db') return;
    const tail = new DbTagBus();
    this.untail = tail.subscribe((bumps) => this.world.applyTo(this, bumps));
    this.tail = tail;
  }

  public stop(): void {
    this.untail?.();
    this.untail = undefined;
    this.tail = undefined;
  }

  /** The statement as plan C keys and tags it, through this replica's cache. */
  public async read(build: () => unknown): Promise<unknown[]> {
    const query = selectOf(build());
    const plan = planStatement(query);
    if (plan === undefined) throw new Error('a read of the fault suite must ask for the cache');
    const key = statementKey('main', query.toDB(), undefined);
    return this.cache.wrap(key, plan.options, async () => rowsOf(await query.Driver.execute(query)));
  }
}

/** Replicas of one application in one process; writes go through the app's ORM and its write middleware. */
export class FaultWorld {
  public readonly clock = new SimClock();

  public readonly replicas = new SimReplicas(this.clock);

  public readonly random: SimRandom;

  public readonly faults: SimFaults;

  public readonly lower = new OutageStore();

  private readonly members = new Map<string, CacheReplica>();

  private readonly applying: Array<Promise<void>> = [];

  private readonly stopBus: () => void;

  constructor(
    private readonly service: CacheService,
    public readonly options: FaultWorldOptions,
  ) {
    this.random = new SimRandom(options.seed);
    // A stream of its own, as the simulation harness keeps it: editing the rules must not reshuffle the actions.
    this.faults = new SimFaults(options.rules, new SimRandom(options.seed ^ 0x9e3779b9));
    this.faults.attach({
      now: () => this.clock.now(),
      isDead: (ctx) => this.replicas.isDead(ctx),
      crash: (ctx) => this.replicas.crash(ctx),
      park: (ctx, ms) => this.replicas.park(ctx, ms),
    });
    const bus = service.bus;
    if (bus instanceof FaultyDbTagBus || bus instanceof FaultyInProcessTagBus) bus.faults = this.faults;
    this.stopBus = bus.subscribe((bumps) => this.fromWriter(bumps));
  }

  public replica(name: string): CacheReplica {
    let member = this.members.get(name);
    if (member === undefined) {
      member = new CacheReplica(name, this);
      member.start();
      this.members.set(name, member);
    }
    return member;
  }

  /** Alive and not cut off: a pub/sub message reaches it and its tail can read the log. It serves reads either way. */
  public reachable(name: string): boolean {
    return !this.replicas.isCrashed(name) && !this.replicas.isFrozen(name);
  }

  /** A write of `name`'s incarnation; a simulated crash ends that incarnation, not the test. */
  public async write(name: string, write: () => Promise<void>): Promise<void> {
    try {
      await runInContext(this.replicas.context(name), write);
    } catch (error) {
      if (!(error instanceof SimCrash)) throw error;
    }
    await this.settle();
  }

  /** One tail read of `name`; false when it has no tail or is not reachable. */
  public async poll(name: string): Promise<boolean> {
    const tail = this.replica(name).tail;
    if (tail === undefined || !this.reachable(name)) return false;
    await tail.poll();
    await this.settle();
    return true;
  }

  /** A new incarnation: an empty memory tier, a new tail whose cursor starts a lag window back. */
  public restart(name: string): void {
    this.replicas.restart(name);
    const member = this.replica(name);
    member.stop();
    member.start();
  }

  public partition(name: string): void {
    if (!this.replicas.isFrozen(name)) this.replicas.freeze(name, this.clock.now() + 1);
  }

  public heal(name: string): void {
    this.replicas.thaw(name);
  }

  public async fresh(build: () => unknown): Promise<unknown[]> {
    return rowsOf(await mainDriver().execute(selectOf(build())));
  }

  public async settle(): Promise<void> {
    await Promise.all(this.applying.splice(0));
  }

  public applyTo(member: CacheReplica, bumps: readonly TagBump[]): void {
    this.applying.push(member.cache.applyBumps(bumps));
  }

  public dispose(): void {
    this.stopBus();
    for (const member of this.members.values()) member.stop();
    const bus = this.service.bus;
    if (bus instanceof FaultyDbTagBus || bus instanceof FaultyInProcessTagBus) bus.faults = undefined;
  }

  public storeFor(): CacheStore {
    return this.options.tiering === 'memory' ? new MemoryCacheStore() : new TieredCacheStore().useTiers(new MemoryCacheStore(), this.lower);
  }

  public host(store: CacheStore): CacheHost {
    const settings = cacheSettings(this.service.config, DEFAULT_CACHE);
    return {
      Container: this.service.Container,
      config: this.service.config,
      openStore: () => Promise.resolve({ store, settings }),
      invalidate: (tags) => this.service.invalidate(tags),
    };
  }

  /** DbTagBus: the writer's own apply after its commit. Pub/sub: the broadcast, to every replica it reaches. */
  private fromWriter(bumps: readonly TagBump[]): void {
    if (this.options.transport === 'pubsub') {
      for (const [name, member] of this.members) {
        if (this.reachable(name)) this.applyTo(member, bumps);
      }
      return;
    }
    const name = currentContext()?.replica;
    const member = name === undefined ? undefined : this.members.get(name);
    if (name !== undefined && member !== undefined && this.reachable(name)) this.applyTo(member, bumps);
  }
}

export interface FaultRead {
  readonly name: string;
  readonly build: () => unknown;
}

export type FaultWrite = (random: SimRandom) => Promise<void>;

export const FAULT_READS: readonly FaultRead[] = [
  { name: 'invoices of customer 1', build: () => Invoice.where('customer_id', 1).orderBy('Id').cache({ ttl: FAULT_TTL_MS }) },
  { name: 'invoices of customer 2', build: () => Invoice.where('customer_id', 2).orderBy('Id').cache({ ttl: FAULT_TTL_MS }) },
  { name: 'invoices over 15', build: () => Invoice.where('Total', '>', 15).orderBy('Id').cache({ ttl: FAULT_TTL_MS }) },
  { name: 'customer 1', build: () => Customer.where('Id', 1).cache({ ttl: FAULT_TTL_MS }) },
];

export const FAULT_WRITES: readonly FaultWrite[] = [
  async () => {
    const invoice: Invoice | undefined = await Invoice.where('Id', 1).first();
    if (invoice !== undefined) await invoice.update({ Status: invoice.Status === 'open' ? 'paid' : 'open' });
  },
  async () => {
    const invoice: Invoice | undefined = await Invoice.where('Id', 2).first();
    if (invoice !== undefined) await invoice.update({ customer_id: invoice.customer_id === 1 ? 2 : 1 });
  },
  async (random) => {
    await Invoice.insert({ customer_id: 1 + random.int(2), Status: 'open', Total: random.int(40) });
  },
  async (random) => {
    await Invoice.update({ Total: random.int(40) }).where('Total', '<', 25);
  },
  async (random) => {
    await Customer.update({ Name: `ann ${random.int(1000)}` }).where('Id', 1);
  },
];

/** Plan C's seed rows and an empty tag log; writes outside a replica reach no replica. */
export async function resetFaultData(): Promise<void> {
  const driver = mainDriver();
  await driver.truncate('invoice');
  await driver.truncate('customer');
  await driver.truncate('cache_tag_log');
  await seed();
}

function wholeNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number, got '${raw}'`);
  return value;
}

/** CACHE_FAULT_SEEDS seeds from CACHE_FAULT_FIRST_SEED: 8 from 1 on a pull request, 500 from a new start at night. */
export function faultSeeds(): number[] {
  const count = wholeNumber('CACHE_FAULT_SEEDS') ?? 8;
  const first = wholeNumber('CACHE_FAULT_FIRST_SEED') ?? 1;
  return Array.from({ length: count }, (_, index) => first + index);
}

const NAMES = ['A', 'B', 'C'];
const OTHERS = ['B', 'C'];

type Action = 'write' | 'read' | 'poll' | 'partition' | 'heal' | 'restart' | 'outage';

const ACTIONS: readonly Action[] = ['write', 'write', 'write', 'read', 'read', 'read', 'read', 'poll', 'poll', 'partition', 'heal', 'restart'];

/** One seed: A writes, every replica reads and tails, replicas are cut off and restarted; staleness only where a fault excuses it. */
export class SeedRun {
  public reads = 0;

  public stale = 0;

  /** DbTagBus: replicas that may lack a committed write until their next tail. */
  private readonly pending = new Set<string>();

  /** Pub/sub: some replica missed a message. */
  private missed = false;

  /** The shared tier was down at some point. */
  private outaged = false;

  constructor(
    private readonly world: FaultWorld,
    private readonly catalog: readonly FaultRead[],
    private readonly writes: readonly FaultWrite[],
  ) {}

  public async run(steps: number, outages: boolean): Promise<void> {
    for (const name of NAMES) this.world.replica(name);
    const actions: readonly Action[] = outages ? [...ACTIONS, 'outage'] : ACTIONS;
    for (let step = 0; step < steps; step += 1) {
      await this.act(this.world.random.pick(actions));
    }
  }

  /** Healed, restarted, tailed and, where a loss or an outage happened, expired: every replica must answer what the database answers. */
  public async quiesce(expire: () => void): Promise<void> {
    this.world.lower.down = false;
    for (const name of NAMES) {
      this.world.heal(name);
      if (this.world.replicas.isCrashed(name)) this.world.restart(name);
      await this.world.poll(name);
    }
    if (this.missed || this.outaged) expire();
    this.pending.clear();
    this.missed = false;
    this.outaged = false;
    for (const name of NAMES) {
      for (const read of this.catalog) await this.check(name, read);
    }
  }

  private async act(action: Action): Promise<void> {
    switch (action) {
      case 'write':
        await this.write();
        break;
      case 'read':
        await this.readSomewhere();
        break;
      case 'poll':
        await this.pollSomewhere();
        break;
      case 'partition':
        this.world.partition(this.world.random.pick(OTHERS));
        break;
      case 'heal':
        this.world.heal(this.world.random.pick(OTHERS));
        break;
      case 'restart':
        for (const name of NAMES) if (this.world.replicas.isCrashed(name)) this.restart(name);
        break;
      case 'outage':
        this.world.lower.down = !this.world.lower.down;
        this.outaged ||= this.world.lower.down;
        break;
    }
  }

  private async write(): Promise<void> {
    if (this.world.replicas.isCrashed('A')) this.restart('A');
    const write = this.world.random.pick(this.writes);
    const inTransaction = this.world.random.chance(0.5);
    const random = this.world.random;
    await this.world.write('A', () => (inTransaction ? mainDriver().transaction(() => write(random)) : write(random)));
    const lost = this.world.replicas.isCrashed('A');
    for (const name of NAMES) if (name !== 'A' || lost) this.pending.add(name);
    // DbTagBus loses nothing a tail cannot read back: only pub/sub falls back on the TTL, also in quiesce().
    if (this.world.options.transport === 'pubsub' && (lost || NAMES.some((name) => !this.world.reachable(name)))) this.missed = true;
  }

  private async readSomewhere(): Promise<void> {
    const name = this.world.random.pick(NAMES);
    if (this.world.replicas.isCrashed(name)) return;
    await this.check(name, this.world.random.pick(this.catalog));
  }

  private async pollSomewhere(): Promise<void> {
    const name = this.world.random.pick(NAMES);
    if (await this.world.poll(name)) this.pending.delete(name);
  }

  private restart(name: string): void {
    this.world.restart(name);
    this.pending.add(name);
  }

  private async check(name: string, read: FaultRead): Promise<void> {
    const served = await this.world.replica(name).read(read.build);
    const fresh = await this.world.fresh(read.build);
    this.reads += 1;
    if (isDeepStrictEqual(served, fresh)) return;
    if (this.mayBeStale(name)) {
      this.stale += 1;
      return;
    }
    const options = this.world.options;
    throw new Error(
      `replica ${name} served ${read.name} as ${JSON.stringify(served)}; the database holds ${JSON.stringify(fresh)} and no fault excuses it (${options.transport}, ${options.tiering}, seed ${options.seed})`,
    );
  }

  private mayBeStale(name: string): boolean {
    if (this.outaged) return true;
    return this.world.options.transport === 'db' ? this.pending.has(name) : this.missed;
  }
}
