import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_CACHE, MemoryCacheStore, NamedCache, TagBus, TieredCacheStore, stampBumps } from '@spinajs/cache';
import type { CacheEntry, CacheHost, CacheService, CacheStore, CacheStoreRead, CacheStoreReadOptions, TagBump } from '@spinajs/cache';
import { DI } from '@spinajs/di';
import { MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { SelectQueryBuilder } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { SimClock, SimCrash, SimFaults, SimRandom, SimReplicas, currentContext, runInContext } from '@spinajs/simulation';
import type { FaultRule } from '@spinajs/simulation';
import type { TestApp } from '@spinajs/testing';
import { DbTagBus, SelectCachePlanner, statementKey } from '../../src/index.js';
import { bootCacheApp, mainDriver, otherProcess, seed } from '../support/app.js';
import { logRows } from '../support/log.js';
import { Customer, Invoice } from '../support/models.js';

export type Transport = 'db' | 'pubsub';
export type Tiering = 'memory' | 'tiered';

/** Every read of the fault suite asks for one minute; a TTL bound is reached by moving Date past it. */
export const FAULT_TTL_MS = 60_000;

const outage = (): Error => new Error('simulated outage of the shared cache tier');

/** The shared lower tier; the suite takes it down as a Redis outage would, and makes it lose tag versions as an eviction would. */
export class OutageStore extends MemoryCacheStore {
  public down = false;

  private readonly refusedTags = new Set<string>();

  private losses = 0;

  /** A small tagLimit lets loseVersions() push every version out (plan A K1: past maxTags, least recently used first). */
  constructor(private readonly tagLimit = 64) {
    super({ maxTags: tagLimit });
  }

  /** A bump this tier refused has not reached it since; plan A K22 sends it before its keeper uses the tier again. */
  public get unrepaired(): boolean {
    return this.refusedTags.size > 0;
  }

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

  public override async bump(bumps: readonly TagBump[]): Promise<void> {
    if (this.down) {
      for (const { tag } of bumps) this.refusedTags.add(tag);
      throw outage();
    }
    await super.bump(bumps);
    for (const { tag } of bumps) this.refusedTags.delete(tag);
  }

  /** Every entry from before the refused bumps has expired, so they can no longer make one valid. */
  public forgive(): void {
    this.refusedTags.clear();
  }

  /** Drops the versions of `tags` and of every other tag; a Redis tier deletes `<keyPrefix>v:<encodeURIComponent(tag)>` instead. */
  public async loseVersions(_tags: readonly string[]): Promise<void> {
    this.losses += 1;
    this.versionsNow(Array.from({ length: this.tagLimit + 1 }, (_, i) => `lost:${this.losses}:${i}`));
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

  /** Outside a transaction the write and its log row are two statements: a crash here leaves no row to tail (BET8-C-R1). */
  public override async publishIn(driver: OrmDriver, bumps: readonly TagBump[]): Promise<void> {
    if (driver.Transactions.Current === undefined) await this.faults?.point('test.cache.append');
    await super.publishIn(driver, bumps);
  }
}

/** A pub/sub link to the replicas of the open world: a crash at publishing loses the message for each of them. */
export class FaultyPubSub extends MessageTransport {
  public static world: FaultWorld | undefined;

  public listen(): Promise<() => void> {
    return Promise.resolve(() => undefined);
  }

  public async send(message: BusEnvelope): Promise<void> {
    const world = FaultyPubSub.world;
    await world?.faults.point('test.cache.publish');
    world?.broadcast(stampBumps(message.tags));
  }
}

/** An application whose writes go over the transport under test. */
export const bootFaultApp = (transport: Transport, cache: Record<string, unknown> = {}, pubSub = FaultyPubSub): Promise<TestApp> =>
  bootCacheApp({
    transport: transport === 'db' ? 'DbMessageTransport' : pubSub.name,
    cache: { bus: transport === 'db' ? 'FaultyDbTagBus' : 'InProcessTagBus', ...cache },
    register: (container) => {
      container.register(FaultyDbTagBus).as(TagBus);
      container.register(pubSub).as(MessageTransport);
    },
  });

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
  /** The cache of every replica; a mutant test passes a broken one. */
  readonly cache?: typeof NamedCache;
  /** The shared tier; a mutant test passes a broken one. */
  readonly lower?: OutageStore;
  /** What each replica's tiered store talks to in place of the shared tier itself: a broken client. */
  readonly client?: (lower: OutageStore) => CacheStore;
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
    const host = this.world.host(this.world.storeFor());
    this.cache = this.world.cacheOver(host);
    if (this.world.options.transport !== 'db') return;
    const tail = otherProcess();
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
    const plan = DI.resolve(SelectCachePlanner).plan(query);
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

  public readonly lower: OutageStore;

  private readonly members = new Map<string, CacheReplica>();

  private readonly applying: Array<Promise<void>> = [];

  private readonly stopBus: () => void;

  constructor(
    private readonly service: CacheService,
    public readonly options: FaultWorldOptions,
  ) {
    this.lower = options.lower ?? new OutageStore();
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
    if (bus instanceof FaultyDbTagBus) bus.faults = this.faults;
    this.stopBus = bus.subscribe((bumps) => this.fromWriter(bumps));
    FaultyPubSub.world = this;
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
    if (bus instanceof FaultyDbTagBus) bus.faults = undefined;
    FaultyPubSub.world = undefined;
  }

  public storeFor(): CacheStore {
    const shared = this.options.client?.(this.lower) ?? this.lower;
    if (this.options.tiering === 'memory') return new MemoryCacheStore();
    // Date moves only when a test expires entries, so a breaker with a reset period would stay open until then and send
    // every read to the database, past the shared tier a fault left behind.
    return new TieredCacheStore().useTiers(new MemoryCacheStore(), shared, { ...this.service.settings(DEFAULT_CACHE), breakerResetMs: 0 });
  }

  public cacheOver(host: CacheHost): NamedCache {
    return this.service.Container.resolve(this.options.cache ?? NamedCache, [DEFAULT_CACHE, host]);
  }

  public host(store: CacheStore): CacheHost {
    const settings = this.service.settings(DEFAULT_CACHE);
    return {
      maxTtlMs: this.service.maxTtlMs,
      settings: () => settings,
      openStore: () => Promise.resolve(store),
      invalidate: (tags) => this.service.invalidate(tags),
    };
  }

  /** Pub/sub: to every replica the message reaches, the writer among them. */
  public broadcast(bumps: readonly TagBump[]): void {
    for (const [name, member] of this.members) {
      if (this.reachable(name)) this.applyTo(member, bumps);
    }
  }

  /** DbTagBus: the writer's own apply after its commit. */
  private fromWriter(bumps: readonly TagBump[]): void {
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
  await seed();
  // After the seed: a new tail reads its log from a lag window back, and the seed's rows would version every tag
  // before the first read of a seed.
  await driver.truncate('cache_tag_log');
}

/** The tags plan C gives a fault read. */
export function tagsOf(read: FaultRead): readonly string[] {
  return DI.resolve(SelectCachePlanner).plan(selectOf(read.build()))?.options.tags ?? [];
}

/** Rows of the tag log, to tell whether a write reached it. */
export async function tagLogRows(): Promise<number> {
  return (await logRows()).length;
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

type Action = 'write' | 'read' | 'poll' | 'partition' | 'heal' | 'restart' | 'outage' | 'lose' | 'expire' | 'reboot';

const ACTIONS: readonly Action[] = ['write', 'write', 'write', 'read', 'read', 'read', 'read', 'poll', 'poll', 'partition', 'heal', 'restart'];

/** One seed: A writes, every replica reads and tails, replicas are cut off and restarted; staleness only where a fault excuses it. */
export class SeedRun {
  public reads = 0;

  public stale = 0;

  /** Reads, with the shared tier up, of a replica whose incarnation began after a refused bump it never kept: the case of BET8-A-Q1 = B that is bounded. */
  public lateReads = 0;

  /** DbTagBus: replicas that may lack a committed write until their next tail. */
  private readonly pending = new Set<string>();

  /** Pub/sub: some replica missed a message. */
  private missed = false;

  private step = 0;

  /** The step at which each replica's current incarnation began. */
  private readonly started = new Map<string, number>();

  /** The first step at which the shared tier refused a bump that has not reached it since. */
  private refusedAt: number | undefined;

  /** Replicas that read while they could copy an old entry of the shared tier into their memory tier; excused until the TTL. */
  private readonly tainted = new Set<string>();

  private expire: (() => void) | undefined;

  private outageEnds = 0;

  constructor(
    private readonly world: FaultWorld,
    private readonly catalog: readonly FaultRead[],
    private readonly writes: readonly FaultWrite[],
  ) {}

  /** `expire` moves Date past the TTL; given, a seed also expires between faults and checks again after them (P10). */
  public async run(steps: number, outages: boolean, expire?: () => void): Promise<void> {
    this.expire = expire;
    for (const name of NAMES) {
      this.world.replica(name);
      this.started.set(name, 0);
    }
    const actions: Action[] = [...ACTIONS];
    // A restart of a running process twice: without it nothing restarts in an outage seed, which has no crash rule.
    if (outages) actions.push('outage', 'lose', 'reboot', 'reboot');
    if (expire !== undefined) actions.push('expire');
    for (this.step = 1; this.step <= steps; this.step += 1) {
      await this.act(this.world.random.pick(actions));
      this.noteRefusals();
      if (this.world.lower.down && this.step >= this.outageEnds) await this.outageOver();
    }
  }

  /** Healed, restarted, tailed and, where a loss or an unrepaired outage is left, expired: every replica must answer what the database answers. */
  public async quiesce(expire: () => void): Promise<void> {
    this.world.lower.down = false;
    for (const name of NAMES) {
      this.world.heal(name);
      if (this.world.replicas.isCrashed(name)) this.restart(name);
      await this.world.poll(name);
    }
    this.noteRefusals();
    if (this.missed || this.refusedAt !== undefined || this.tainted.size > 0) this.expired(expire);
    this.pending.clear();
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
        await this.outage();
        break;
      case 'lose':
        await this.world.lower.loseVersions([]);
        break;
      case 'expire':
        if (this.expire !== undefined) this.expired(this.expire);
        break;
      case 'reboot': {
        // A process started again serves at once, so the read of its new incarnation is part of the action.
        const name = this.world.random.pick(NAMES);
        this.restart(name);
        await this.check(name, this.world.random.pick(this.catalog));
        break;
      }
    }
  }

  /** An outage that refuses nothing tests nothing, so it starts with a write; it ends a few steps later. */
  private async outage(): Promise<void> {
    this.world.lower.down = true;
    this.outageEnds = this.step + 1 + this.world.random.int(3);
    await this.write();
  }

  /** The moment an old entry a refused bump left valid can be read back from the shared tier: every running replica reads it all. */
  private async outageOver(): Promise<void> {
    this.world.lower.down = false;
    for (const name of NAMES) {
      if (this.world.replicas.isCrashed(name)) continue;
      for (const read of this.catalog) await this.check(name, read);
    }
  }

  /** Every entry from before now is gone, so what a lost message, a missed tail or an outage left behind ends here. */
  private expired(expire: () => void): void {
    expire();
    this.pending.clear();
    this.missed = false;
    this.tainted.clear();
    this.refusedAt = undefined;
    this.world.lower.forgive();
  }

  private noteRefusals(): void {
    if (!this.world.lower.unrepaired) this.refusedAt = undefined;
    else this.refusedAt ??= this.step;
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
    this.started.set(name, this.step);
    this.tainted.delete(name);
  }

  /** Not running when the shared tier first refused a bump it still lacks, so it kept none to send before it reads the tier (plan A K22, RB8A-3). */
  private late(name: string): boolean {
    return this.refusedAt !== undefined && (this.started.get(name) ?? 0) > this.refusedAt;
  }

  private async check(name: string, read: FaultRead): Promise<void> {
    if (this.late(name)) {
      this.tainted.add(name);
      if (!this.world.lower.down) this.lateReads += 1;
    }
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
    if (this.tainted.has(name)) return true;
    return this.world.options.transport === 'db' ? this.pending.has(name) : this.missed;
  }
}
