import { realpathSync, statSync } from 'node:fs';
import type { WriteStream } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PassThrough } from 'node:stream';
import { Config, OptionsSchema, checkOptions, implementationClassOf } from '@spinajs/configuration';
import { DI, Injectable, PerInstanceCheck, isConstructor } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, InvalidOption, ResourceDuplicated } from '@spinajs/exceptions';
import { FILE_PROVIDER_INSTANCES_TOKEN, FsMiddleware, fs, fsNative, fsTemp, fsWrapper, getFs, normalizeFsPath, publishedFs } from '@spinajs/fs';
import type { FsActionContext, FsActionTarget, FsTarget, FsTargetSpec, IFileInfo, IFsUploadOptions, IProviderConfiguration, IStat, IWriteStreamOptions, IZipResult } from '@spinajs/fs';
import { isPlainObject } from '@spinajs/util';
import { TenantRequired } from './errors.js';
import { TenantDataPart, TenantExportStore, assertDeletingTenant } from './lifecycle.js';
import type { TenantDataPartContext, TenantExportTarget, TenantExportWriter } from './lifecycle.js';
import { TENANT_ID_PATTERN, isTenantId, tenantScope } from './scope.js';

const PLACEHOLDER = '${tenant}';

/** Where a tenant provider keeps a tenant's files on its backend unless its `prefix` option says otherwise. */
export const DEFAULT_TENANT_PREFIX = 'tenants/${tenant}/';

type SignedUrlOptions = NonNullable<Parameters<fs['signedUrl']>[1]>;

export interface IFsTenantOptions extends IProviderConfiguration {
  /** Where a tenant's files live on the backend: a relative path that holds `${tenant}` once. */
  prefix?: string;
  /** The tenants with a provider of their own: tenant id to provider name. */
  dedicated?: Record<string, string>;
}

export interface TenantFsTarget {
  readonly fs: fs;
  readonly path: string;
  /** The tenant's prefix on the backend, without the final '/'; absent on a dedicated provider. */
  readonly prefix?: string;
}

// What checkedPrefix() refuses: '${tenant}' not exactly once, a leading '/', a '\', a '.' or '..' segment.
const NO_PLACEHOLDER = '(?:(?!\\$\\{tenant\\})[\\s\\S])*';
const PREFIX_PATTERN = `^(?!/)(?![\\s\\S]*\\\\)(?!(?:[\\s\\S]*/)?\\.\\.?(?:/|$))${NO_PLACEHOLDER}\\$\\{tenant\\}${NO_PLACEHOLDER}$`;

const PROVIDER_NAME = { type: 'string', minLength: 1 };

const FS_TENANT_OPTIONS_SCHEMA = {
  type: 'object',
  required: ['provider'],
  properties: {
    provider: PROVIDER_NAME,
    prefix: { type: 'string', pattern: PREFIX_PATTERN, default: DEFAULT_TENANT_PREFIX },
    dedicated: { type: 'object', propertyNames: { pattern: TENANT_ID_PATTERN }, additionalProperties: PROVIDER_NAME },
  },
};

// Kept beside the schema: nothing checks the options of an fsTenant that code builds itself.
function checkedPrefix(value: unknown, name: string): string {
  const prefix = typeof value === 'string' ? value : DEFAULT_TENANT_PREFIX;
  if (prefix.split(PLACEHOLDER).length !== 2) throw new InvalidOption(`fs "${name}": prefix ${prefix} must hold ${PLACEHOLDER} exactly once`);
  const segments = prefix.replace(PLACEHOLDER, 'tenant').split('/');
  if (prefix.startsWith('/') || prefix.includes('\\') || segments.some((s) => s === '.' || s === '..')) {
    throw new InvalidOption(`fs "${name}": prefix ${prefix} must be a relative path with no '.' or '..' segment`);
  }
  return prefix.endsWith('/') ? prefix : `${prefix}/`;
}

/** The `dedicated` option's entries that name a provider for a valid tenant id. */
function dedicatedEntries(value: unknown): Array<[string, string]> {
  return Object.entries(isPlainObject(value) ? value : {}).filter((entry): entry is [string, string] => isTenantId(entry[0]) && typeof entry[1] === 'string' && entry[1] !== '');
}

type ProviderEntries = ReadonlyMap<string, Record<string, unknown>>;

// The last entry of a name wins, as in fsService.
function providerEntries(providers: unknown): ProviderEntries {
  const entries = new Map<string, Record<string, unknown>>();
  for (const entry of (Array.isArray(providers) ? providers : []).filter(isPlainObject)) if (typeof entry.name === 'string') entries.set(entry.name, entry);
  return entries;
}

/** `name` and every name below it by `provider`, top first. */
function chainOf(name: string, entries: ProviderEntries): string[] {
  const chain: string[] = [];
  for (let at: unknown = name; typeof at === 'string' && !chain.includes(at); at = entries.get(at)?.provider) chain.push(at);
  return chain;
}

// The class fsService creates for the entry, also when it is registered over the one the entry names.
function fsTypeOf(service: unknown) {
  const named = (DI.RootContainer.Registry.getTypes(fs) ?? []).find((candidate) => candidate.name === service);
  return isConstructor(named) ? implementationClassOf(DI.RootContainer, named) : undefined;
}

// By class, so that a subclass under a service name of its own counts too.
function isServiceOf(service: unknown, base: abstract new (...args: never[]) => object): boolean {
  const type = fsTypeOf(service);
  return type !== undefined && (type === base || type.prototype instanceof base);
}

// Each entry as its instance gets it: read as written, a provider name that the schema of its class converts, or a
// directory it fills in, would escape the checks below. An entry replaced by a later one of its name creates no provider.
function entriesAsCreated(providers: unknown): unknown[] {
  const entries: unknown[] = Array.isArray(providers) ? providers : [];
  const last = new Map(entries.map((entry, i) => [isPlainObject(entry) ? entry.name : undefined, i]));
  return entries.map((entry, i) => {
    if (!isPlainObject(entry) || last.get(entry.name) !== i) return entry;
    const type = fsTypeOf(entry.service);
    return type === undefined ? entry : checkOptions(type, entry, `fs.providers.${i}`);
  });
}

const isTenantService = (service: unknown): boolean => isServiceOf(service, fsTenant);

interface TenantEntry {
  readonly name: string;
  readonly backend: readonly string[];
  readonly dedicated: ReadonlyArray<[string, string]>;
}

function tenantEntriesOf(entries: ProviderEntries): TenantEntry[] {
  return [...entries]
    .filter(([, entry]) => isTenantService(entry.service))
    .map(([name, entry]) => ({ name, backend: typeof entry.provider === 'string' ? chainOf(entry.provider, entries) : [], dedicated: dedicatedEntries(entry.dedicated) }));
}

/** Names that hold tenants' files: `top` and the names below it. */
interface Holder {
  readonly top: string;
  readonly names: ReadonlySet<string>;
  readonly label: string;
  /** Says what a dedicated provider that is `top` itself is, in place of `label`. */
  readonly same?: string;
}

function meetingOf(chain: readonly string[], holder: Holder): string | undefined {
  const met = chain.find((name) => holder.names.has(name));
  if (met === undefined) return undefined;
  const where = met === holder.top ? holder.label : `below ${holder.label}`;
  if (met !== chain[0]) return `sits on "${met}", ${where}`;
  return met === holder.top ? `is ${holder.same ?? holder.label}` : `is ${where}`;
}

function fixedHolders(tenants: readonly TenantEntry[]): Holder[] {
  const holders: Holder[] = tenants.map((tenant) => ({ top: tenant.name, names: new Set([tenant.name]), label: 'a tenant provider' }));
  for (const tenant of tenants) {
    const [top] = tenant.backend;
    if (top !== undefined) holders.push({ top, names: new Set(tenant.backend), label: `the backend of the tenant provider "${tenant.name}"` });
  }
  return holders;
}

// A dedicated provider must not meet a tenant provider, a backend, or the dedicated provider of another tenant (one tenant
// may name the same one in several tenant providers): through the provider they share, one tenant reaches another's files.
function refuseMeetingDedicated(tenants: readonly TenantEntry[], entries: ProviderEntries): void {
  const fixed = fixedHolders(tenants);
  const dedicated: Array<Holder & { readonly tenant: string }> = [];
  for (const entry of tenants) {
    for (const [tenant, name] of entry.dedicated) {
      const chain = chainOf(name, entries);
      const holders = [...fixed, ...dedicated.filter((holder) => holder.tenant !== tenant)];
      const reason = holders.map((holder) => meetingOf(chain, holder)).find((found) => found !== undefined);
      if (reason !== undefined) throw new InvalidOption(`fs "${entry.name}".dedicated.${tenant} names "${name}", which ${reason}: a dedicated provider belongs to one tenant`);
      dedicated.push({ tenant, top: name, names: new Set(chain), label: `the dedicated provider "${name}" of the tenant "${tenant}"`, same: `dedicated to the tenant "${tenant}" too` });
    }
  }
}

// Two prefixes on one backend can lie inside each other (tenant "acme-archive" under `${tenant}/` is tenant "acme" under `${tenant}-archive/`).
function refuseSharedBackends(tenants: readonly TenantEntry[]): void {
  for (const [i, entry] of tenants.entries()) {
    for (const other of tenants.slice(0, i)) {
      const met = entry.backend.find((name) => other.backend.includes(name));
      if (met !== undefined) throw new InvalidOption(`fs "${entry.name}" and fs "${other.name}" are tenant providers on the same backend ("${met}"): one backend serves one tenant provider`);
    }
  }
}

/** A directory as the nearest existing folder's identity, the names below it, and the identities of its own folders. */
interface DirectoryKey {
  readonly anchor: string;
  readonly rest: readonly string[];
  readonly ancestors: readonly string[];
}

const caseless = process.platform === 'win32' || process.platform === 'darwin';

// A directory that does not exist yet (fsNative makes its base when it resolves) is placed by its nearest existing folder.
function directoryKey(path: string): DirectoryKey | undefined {
  let probe = resolve(path);
  const rest: string[] = [];
  let anchor = identity(probe)?.id;
  while (anchor === undefined && dirname(probe) !== probe) {
    rest.unshift(caseless ? basename(probe).toLowerCase() : basename(probe));
    probe = dirname(probe);
    anchor = identity(probe)?.id;
  }
  return anchor === undefined ? undefined : { anchor, rest, ancestors: ancestry(probe) };
}

const startsWith = (path: readonly string[], start: readonly string[]): boolean => start.length <= path.length && path.slice(0, start.length).join('/') === start.join('/');

/** `a` is `b` or lies inside it. Below an existing folder, a name that does not exist cannot hold another existing folder. */
function within(a: DirectoryKey, b: DirectoryKey): boolean {
  if (a.anchor === b.anchor) return startsWith(a.rest, b.rest);
  return a.ancestors.includes(b.anchor) && b.rest.length === 0;
}

const overlaps = (a: DirectoryKey, b: DirectoryKey): boolean => within(a, b) || within(b, a);

interface LocalHolder {
  readonly label: string;
  readonly directory: string;
  readonly key: DirectoryKey;
  /** The tenant a dedicated provider belongs to; undefined for a backend. */
  readonly owner?: string;
}

// Read from the configuration entry, not the published provider: a holder further down fs.providers is not created yet.
function localDirectoryOf(chain: readonly string[], entries: ProviderEntries): string | undefined {
  for (const name of chain) {
    const entry = entries.get(name);
    // With no basePath fsNative works in the working directory: its BasePath resolves '' too.
    if (entry !== undefined && isServiceOf(entry.service, fsNative)) return resolve(typeof entry.basePath === 'string' ? entry.basePath : '');
  }
  return undefined;
}

function localHolders(tenants: readonly TenantEntry[], entries: ProviderEntries): LocalHolder[] {
  const holders = new Map<string, LocalHolder>();
  const add = (top: string, chain: readonly string[], label: string, owner?: string): void => {
    const directory = holders.has(top) ? undefined : localDirectoryOf(chain, entries);
    const key = directory === undefined ? undefined : directoryKey(directory);
    if (directory !== undefined && key !== undefined) holders.set(top, { label, directory, key, owner });
  };
  for (const tenant of tenants) {
    const [top] = tenant.backend;
    if (top !== undefined) add(top, tenant.backend, `fs "${top}", the backend of the tenant provider "${tenant.name}"`);
    for (const [owner, name] of tenant.dedicated) add(name, chainOf(name, entries), `fs "${name}", dedicated to the tenant "${owner}"`, owner);
  }
  return [...holders.values()];
}

// Holders on one disk directory share files with no provider between them.
function refuseSharedDirectories(holders: readonly LocalHolder[]): void {
  for (const [i, holder] of holders.entries()) {
    // One tenant's dedicated providers hold no other tenant's files, wherever they lie.
    const other = holders.slice(0, i).find((earlier) => !(holder.owner !== undefined && earlier.owner === holder.owner) && overlaps(earlier.key, holder.key));
    if (other !== undefined) {
      throw new InvalidOption(
        `${other.label} (directory ${JSON.stringify(other.directory)}) and ${holder.label} (directory ${JSON.stringify(holder.directory)}) are the same local directory or lie one inside the other: each holder of tenants' files needs a directory of its own`,
      );
    }
  }
}

// The tenant providers and the names of every holder's chain: what is left of fs.providers holds no tenant's files.
function heldNames(tenants: readonly TenantEntry[], entries: ProviderEntries): Set<string> {
  const names = new Set<string>();
  for (const tenant of tenants) {
    for (const name of [tenant.name, ...tenant.backend, ...tenant.dedicated.flatMap(([, own]) => chainOf(own, entries))]) names.add(name);
  }
  return names;
}

// Above a holder's directory such a provider boots: inside a tenant the guard refuses its paths that lie in one.
function refuseForeignDirectories(tenants: readonly TenantEntry[], entries: ProviderEntries, holders: readonly LocalHolder[]): void {
  const held = heldNames(tenants, entries);
  for (const [name, entry] of entries) {
    if (!isServiceOf(entry.service, fsNative) || chainOf(name, entries).some((link) => held.has(link))) continue;
    const directory = resolve(typeof entry.basePath === 'string' ? entry.basePath : '');
    const key = directoryKey(directory);
    const holder = key === undefined ? undefined : holders.find((candidate) => within(key, candidate.key));
    if (holder !== undefined) {
      throw new InvalidOption(
        `fs "${name}" (directory ${JSON.stringify(directory)}) holds no tenant's files but lies at or inside the directory of ${holder.label} (directory ${JSON.stringify(holder.directory)}): through it every tenant's files would be reached without a tenant provider; give it a directory outside every holder's`,
      );
    }
  }
}

function refuseMeetingHolders(providers: unknown): void {
  const entries = providerEntries(providers);
  const tenants = tenantEntriesOf(entries);
  refuseMeetingDedicated(tenants, entries);
  refuseSharedBackends(tenants);
  const holders = localHolders(tenants, entries);
  refuseSharedDirectories(holders);
  refuseForeignDirectories(tenants, entries, holders);
}

/** The names of the `fs.providers` entries whose `provider` chain reaches `name` (read from configuration, so it works at boot). */
function aboveOf(name: string, providers: unknown): Set<string> {
  const entries = (Array.isArray(providers) ? providers : []).filter(isPlainObject);
  const above = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of entries) {
      if (typeof entry.name !== 'string' || above.has(entry.name)) continue;
      if (entry.provider === name || (typeof entry.provider === 'string' && above.has(entry.provider))) {
        above.add(entry.name);
        grew = true;
      }
    }
  }
  return above;
}

const describeProvider = (name: string, view: string): string => (name === view ? `fs "${name}" is a tenant provider` : `fs "${name}" sits on the tenant provider "${view}"`);

// The file ACL of authz-fs is keyed by provider name and path, with no tenant: one grant would act in every tenant.
function refuseGuardedProviders(view: string, names: ReadonlySet<string>, authzFs: unknown): void {
  if (!isPlainObject(authzFs)) return;
  const guarded = new Map(Object.entries(authzFs));
  for (const name of names) {
    const entry = guarded.get(name);
    const mode: unknown = isPlainObject(entry) ? entry.mode : undefined;
    if (mode === 'audit' || mode === 'enforce') {
      throw new InvalidOption(
        `${describeProvider(name, view)}, which @spinajs/authz-fs guards (authz.fs.${name}.mode is "${mode}"). The file ACL of authz-fs has no tenant, so a grant, an owner or a removal in one tenant would act on the same path in every tenant, and authz-fs refuses the file ACL of a provider whose paths are per tenant in every mode. Keep files that need file ACLs on a provider that is neither a tenant provider nor on top of one.`,
      );
    }
  }
}

interface FrameworkUse {
  readonly upload: unknown;
  readonly emailTemplates: unknown;
  readonly logTargets: unknown;
  readonly providers: unknown;
}

function logTargetUses(targets: unknown, uses: Map<string, string>): void {
  for (const [i, target] of (Array.isArray(targets) ? targets : []).entries()) {
    const options: unknown = isPlainObject(target) ? target.options : undefined;
    for (const [key, name] of Object.entries(isPlainObject(options) ? { fs: options.fs, archiveFs: options.archiveFs } : {})) {
      if (typeof name === 'string') uses.set(name, `logger.targets[${i}].options.${key} names it`);
    }
  }
}

// The keys of upload.fs that name a provider; upload.fs.prefix is a path inside them (default 'uploads').
const UPLOAD_PROVIDER_KEYS = ['temp', 'files'] as const;

// Each of these also reads and writes its provider with no tenant scope: the upload sweeper, a template read, a log
// rotation, the cleanup of a temporary file system.
function frameworkUses(use: FrameworkUse): Map<string, string> {
  const uses = new Map<string, string>();
  const upload = new Map(Object.entries(isPlainObject(use.upload) ? use.upload : {}));
  for (const key of UPLOAD_PROVIDER_KEYS) {
    const name = upload.get(key);
    if (typeof name === 'string') uses.set(name, `upload.fs.${key} names it`);
  }
  if (typeof use.emailTemplates === 'string') uses.set(use.emailTemplates, 'email.templateFs names it');
  logTargetUses(use.logTargets, uses);
  for (const entry of Array.isArray(use.providers) ? use.providers : []) {
    if (!isPlainObject(entry) || !isServiceOf(entry.service, fsTemp)) continue;
    if (typeof entry.name === 'string') uses.set(entry.name, 'it is a temporary file system (fsTemp)');
    if (typeof entry.provider === 'string') uses.set(entry.provider, `it is the backend of the temporary file system "${String(entry.name)}"`);
  }
  return uses;
}

function refuseFrameworkProviders(view: string, names: ReadonlySet<string>, use: FrameworkUse): void {
  const uses = frameworkUses(use);
  for (const name of names) {
    const reason = name.startsWith('__fs_') ? 'the framework keeps its own files there (a name that starts with __fs_)' : uses.get(name);
    if (reason !== undefined) {
      throw new InvalidOption(`${describeProvider(name, view)}, which the framework uses outside any tenant scope: ${reason}. Every action of it there would be refused with TenantRequired; name a provider there that holds no tenant's files.`);
    }
  }
}

function tenantOf(provider: string): string {
  const scope = tenantScope();
  if (scope?.kind === 'tenant') return scope.tenant.id;
  throw new TenantRequired(
    scope
      ? `fs "${provider}" keeps files per tenant and this code runs across all tenants (${scope.reason}); enter one tenant with runInTenant()`
      : `fs "${provider}" keeps files per tenant and this code runs with no tenant scope; enter one with runInTenant()`,
  );
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * fsNative follows symbolic links, so a link below the tenant's root (planted outside the fs API) would lead to another
 * tenant's files. The nearest existing ancestor of the path must really lie at or under the root it lexically lies under.
 */
function assertNoLinkOut(t: TenantFsTarget, shown: string): void {
  const base = localProviderOf(t.fs)?.BasePath;
  const realBase = base === undefined ? undefined : realpathOrUndefined(base);
  if (base === undefined || realBase === undefined) return;
  const root = t.prefix ?? '';
  let probe = t.path;
  let real = realpathOrUndefined(join(base, probe));
  while (real === undefined && probe !== '') {
    probe = probe.includes('/') ? probe.slice(0, probe.lastIndexOf('/')) : '';
    real = realpathOrUndefined(join(base, probe));
  }
  if (real !== undefined && !inside(join(realBase, probe.length >= root.length ? root : probe), real)) {
    throw new InvalidArgument(`fs path ${JSON.stringify(shown)} leads out of the tenant's files through a symbolic link`, 'path');
  }
}

/**
 * Keeps each tenant's files under the tenant's prefix of the provider its `provider` option names, or on the tenant's
 * dedicated provider. Middlewares run on this provider with the application's paths; the backend's actions run inside
 * the action, below them, where no middleware runs again.
 */
@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema(FS_TENANT_OPTIONS_SCHEMA)
export class fsTenant extends fsWrapper<IFsTenantOptions> {
  @Config('authz.fs', { defaultValue: {} })
  protected AuthzFs!: unknown;

  @Config('upload.fs', { defaultValue: {} })
  protected UploadFs!: unknown;

  @Config('email.templateFs')
  protected EmailTemplateFs!: unknown;

  @Config('logger.targets', { defaultValue: [] })
  protected LogTargets!: unknown;

  @Config('fs.providers', { defaultValue: [] })
  protected Providers!: unknown;

  protected Prefix = DEFAULT_TENANT_PREFIX;

  public override get ScopedPaths(): boolean {
    return true;
  }

  // Read-only guards ask this for every provider of every action: it answers for the provider the current tenant's
  // files are on, with no disk call and no throw, and fails closed for a dedicated provider that is not published.
  public override get ReadOnly(): boolean {
    const scope = tenantScope();
    if (scope?.kind !== 'tenant') return super.ReadOnly;
    const own: unknown = new Map(Object.entries(isPlainObject(this.Options.dedicated) ? this.Options.dedicated : {})).get(scope.tenant.id);
    if (own === undefined) return super.ReadOnly;
    const provider = typeof own === 'string' ? publishedFs(own) : undefined;
    return provider === undefined || provider.ReadOnly;
  }

  public override async resolve(): Promise<void> {
    await super.resolve();
    this.Prefix = checkedPrefix(this.Options.prefix, this.Name);
    const providers = entriesAsCreated(this.Providers);
    refuseMeetingHolders(providers);
    const names = new Set([this.Name, ...aboveOf(this.Name, providers)]);
    refuseGuardedProviders(this.Name, names, this.AuthzFs);
    refuseFrameworkProviders(this.Name, names, { upload: this.UploadFs, emailTemplates: this.EmailTemplateFs, logTargets: this.LogTargets, providers });
  }

  public override resolvePath(path: string): string {
    const target = this.target(this.ownPath(path));
    return target.fs.resolvePath(target.path);
  }

  // A path this provider returned (resolvePath, download, unzip) is absolute on the backend or the dedicated provider:
  // it is read relative to the tenant's root before the action normalises it, or it would be prefixed a second time.
  protected override runAction<R>(action: string, targets: readonly FsTargetSpec[], args: unknown[], impl: (targets: readonly FsTarget[], args: unknown[]) => Promise<R>, opts?: { stream?: boolean }): Promise<R> {
    try {
      return super.runAction(action, targets.map((spec) => ((spec.fs ?? this) === this ? { ...spec, path: this.ownPath(spec.path) } : spec)), args, impl, opts);
    } catch (err: unknown) {
      // A public action rejects rather than throws (fs runAction's own rule).
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private ownPath(raw: string): string {
    if (!isAbsolute(raw)) return raw;
    const root = this.target('');
    const base = root.fs.BasePath;
    const full = resolve(raw);
    const own = base === undefined ? undefined : join(base, root.path);
    return own !== undefined && inside(own, full) ? relative(own, full).split(sep).join('/') : raw;
  }

  /** The provider and path `path` of the current tenant maps to; throws TenantRequired outside a tenant scope. */
  public target(raw: string): TenantFsTarget {
    const tenant = tenantOf(this.Name);
    // resolvePath() and target() are public and no action normalises their argument: 'x/../../beta/y' behind the prefix would name another tenant's file.
    const path = normalizeFsPath(raw, this.Provider.BasePath);
    // Own keys only: a tenant id such as "constructor" must not read the prototype.
    const own: unknown = new Map(Object.entries(isPlainObject(this.Options.dedicated) ? this.Options.dedicated : {})).get(tenant);
    let target: TenantFsTarget;
    if (own !== undefined) {
      const provider = typeof own === 'string' ? publishedFs(own) : undefined;
      if (provider === undefined) throw new InvalidOption(`fs "${this.Name}".dedicated.${tenant} names the provider ${JSON.stringify(own)}, which is not configured`);
      target = { fs: provider, path };
    } else {
      const prefix = this.prefixOf(tenant);
      target = { fs: this.Provider, path: `${prefix}${path}`.replace(/\/$/, ''), prefix: prefix.slice(0, -1) };
    }
    assertNoLinkOut(target, raw);
    return target;
  }

  /** Where the files of `tenant` live on the backend, ending with '/'. */
  public prefixOf(tenant: string): string {
    return this.Prefix.replace(PLACEHOLDER, tenant);
  }

  protected override doDownload(path: string): Promise<string> {
    const t = this.target(path);
    return t.fs.download(t.path);
  }

  protected override async doUpload(srcPath: string, destPath: string, options?: IFsUploadOptions): Promise<void> {
    const t = await this.writable(destPath);
    assertOwnSource(srcPath, tenantOf(this.Name));
    return t.fs.upload(srcPath, t.path, options);
  }

  protected override doRead(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const t = this.target(path);
    return t.fs.read(t.path, encoding);
  }

  protected override doReadStream(path: string, encoding?: BufferEncoding): Promise<NodeJS.ReadableStream> {
    const t = this.target(path);
    return t.fs.readStream(t.path, encoding);
  }

  protected override async doWrite(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const t = await this.writable(path);
    return t.fs.write(t.path, data, encoding);
  }

  protected override async doWriteStream(path: string, readStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions): Promise<WriteStream | PassThrough> {
    const t = await this.writable(path);
    return readStream === undefined ? t.fs.writeStream(t.path, options) : t.fs.writeStream(t.path, readStream, options);
  }

  protected override async doAppend(path: string, data: string | Uint8Array, encoding?: BufferEncoding): Promise<void> {
    const t = await this.writable(path);
    return t.fs.append(t.path, data, encoding);
  }

  protected override doExists(path: string): Promise<boolean> {
    const t = this.target(path);
    return t.fs.exists(t.path);
  }

  protected override doDirExists(path: string): Promise<boolean> {
    const t = this.target(path);
    return t.fs.dirExists(t.path);
  }

  protected override doStat(path: string): Promise<IStat> {
    const t = this.target(path);
    return t.fs.stat(t.path);
  }

  protected override doIsDir(path: string): Promise<boolean> {
    const t = this.target(path);
    return t.fs.isDir(t.path);
  }

  protected override async doList(path: string): Promise<string[]> {
    const t = this.target(path);
    // A tenant that never wrote has no prefix directory yet: it has no entries.
    if (t.prefix !== undefined && !(await t.fs.dirExists(t.prefix))) return [];
    return t.fs.list(t.path);
  }

  protected override doHasEntries(path: string): Promise<boolean> {
    const t = this.target(path);
    return t.fs.hasEntries(t.path);
  }

  protected override async doMkdir(path: string): Promise<void> {
    const t = await this.writable(path);
    return t.fs.mkdir(t.path);
  }

  protected override doRm(path: string): Promise<void> {
    const t = this.target(path);
    return t.fs.rm(t.path);
  }

  protected override async doCopy(path: string, dest: string, dstFs?: fs): Promise<void> {
    const source = this.target(path);
    if (dstFs !== undefined && dstFs !== this) return source.fs.copy(source.path, dest, dstFs);
    const target = await this.writable(dest);
    return target.fs === source.fs ? source.fs.copy(source.path, target.path) : source.fs.copy(source.path, target.path, target.fs);
  }

  protected override async doMove(oldPath: string, newPath: string, dstFs?: fs): Promise<void> {
    const source = this.target(oldPath);
    if (dstFs !== undefined && dstFs !== this) return source.fs.move(source.path, newPath, dstFs);
    const target = await this.writable(newPath);
    return target.fs === source.fs ? source.fs.move(source.path, target.path) : source.fs.move(source.path, target.path, target.fs);
  }

  protected override async doRename(oldPath: string, newPath: string): Promise<void> {
    const source = this.target(oldPath);
    const target = await this.writable(newPath);
    return source.fs.rename(source.path, target.path);
  }

  protected override doZip(path: string | (string | string[])[], dstFs: fs, dstFile: string): Promise<IZipResult> {
    const owner = this.target('').fs;
    if (!Array.isArray(path)) return owner.zip(this.target(path).path, dstFs, dstFile);
    const mapped = path.map((entry) => (Array.isArray(entry) ? [this.target(entry[0]).path, ...entry.slice(1)] : this.target(entry).path));
    return owner.zip(mapped, dstFs, dstFile);
  }

  protected override doUnzip(srcPath: string, destPath: string, dstFs: fs): Promise<string> {
    const source = this.target(srcPath);
    return source.fs.unzip(source.path, destPath, dstFs);
  }

  protected override doHash(path: string, algo?: string): Promise<string> {
    const t = this.target(path);
    return t.fs.hash(t.path, algo);
  }

  protected override doMetadata(path: string): Promise<IFileInfo> {
    const t = this.target(path);
    return t.fs.metadata(t.path);
  }

  protected override doSignedUrl(path: string, opts: SignedUrlOptions): Promise<string> {
    const t = this.target(path);
    return t.fs.signedUrl(t.path, opts);
  }

  // Made before every write: a local provider creates no parent directory, and an operator may remove the prefix.
  private async writable(path: string): Promise<TenantFsTarget> {
    const target = this.target(path);
    if (target.prefix !== undefined) await target.fs.mkdir(target.prefix);
    return target;
  }
}

/** Every published tenant provider. */
export function tenantProviders(): fsTenant[] {
  const published = DI.get(FILE_PROVIDER_INSTANCES_TOKEN);
  return published instanceof Map ? [...published.values()].filter((provider): provider is fsTenant => provider instanceof fsTenant) : [];
}

const backendOf = (provider: fs): fs | undefined => (provider instanceof fsWrapper ? provider.Backend : undefined);

// A wrapper keeps the paths it is given, so the files of `provider` lie on the local provider below it. A tenant
// provider changes them and checks its own.
function localProviderOf(provider: fs): fs | undefined {
  for (let at: fs | undefined = provider; at !== undefined && !(at instanceof fsTenant); at = backendOf(at)) {
    if (at instanceof fsNative) return at;
  }
  return undefined;
}

/** `provider` when it is a tenant provider, else the one below it in its backend chain. */
export function tenantViewOf(provider: fs): fsTenant | undefined {
  for (let at: fs | undefined = provider; at !== undefined; at = backendOf(at)) {
    if (at instanceof fsTenant) return at;
  }
  return undefined;
}

// The backend chain of every tenant provider, and every dedicated provider with its chain, each with the tenant provider whose files it holds.
function tenantFileHolders(): Map<fs, fsTenant> {
  const holders = new Map<fs, fsTenant>();
  for (const view of tenantProviders()) {
    const tops = [view.Backend, ...dedicatedEntries(view.Options.dedicated).map(([, name]) => publishedFs(name))];
    for (const top of tops) {
      for (let at = top; at !== undefined; at = backendOf(at)) if (!holders.has(at)) holders.set(at, view);
    }
  }
  return holders;
}

// Reached without the view, a holder shows all tenants' files, and so does any other provider that sits on one
// (a temporary or read-only provider on the backend). Asked only for a provider with no tenant provider in its own chain.
function holdsTenantFiles(provider: fs): fsTenant | undefined {
  const holders = tenantFileHolders();
  for (let at: fs | undefined = provider; at !== undefined; at = backendOf(at)) {
    const view = holders.get(at);
    if (view !== undefined) return view;
  }
  return undefined;
}

function refuseFilesWithoutView(providers: readonly fs[], action: string, tenant: string): void {
  for (const provider of providers) {
    const view = tenantViewOf(provider) === undefined ? holdsTenantFiles(provider) : undefined;
    if (view !== undefined) {
      throw new InvalidOperation(`fs "${provider.Name}" holds tenants' files, and this ${action} in tenant "${tenant}" reached them without the tenant's view (its backend or a dedicated provider by its own name, or another provider on one of them); use the tenant provider "${view.Name}"`);
    }
  }
}

// Per provider that holds tenants' files: the part of it that is this tenant's own (undefined: none).
function tenantAreas(tenant: string): Array<[fs, string | undefined]> {
  const areas: Array<[fs, string | undefined]> = [];
  for (const view of tenantProviders()) {
    const dedicated = new Map(Object.entries(isPlainObject(view.Options.dedicated) ? view.Options.dedicated : {}));
    const backend = view.Backend;
    if (backend !== undefined) areas.push([backend, dedicated.has(tenant) ? undefined : view.prefixOf(tenant)]);
    for (const [owner, name] of dedicated) {
      const own = typeof name === 'string' ? publishedFs(name) : undefined;
      if (own !== undefined) areas.push([own, owner === tenant ? '' : undefined]);
    }
  }
  return areas;
}

// Compared by file identity: a UNC, \\?\ or short-name spelling of a folder has another real path but the same identity.
function identity(path: string): { id: string; dir: boolean } | undefined {
  try {
    const s = statSync(path, { bigint: true });
    return { id: `${s.dev}:${s.ino}`, dir: s.isDirectory() };
  } catch {
    return undefined;
  }
}

// The identities of the real path and of each of its folders; a path that does not exist starts at its nearest existing folder.
function ancestry(path: string): string[] {
  let probe = resolve(path);
  let real = realpathOrUndefined(probe);
  while (real === undefined && dirname(probe) !== probe) real = realpathOrUndefined((probe = dirname(probe)));
  const ids: string[] = [];
  for (let p = real; p !== undefined; p = dirname(p) === p ? undefined : dirname(p)) {
    const id = identity(p)?.id;
    if (id !== undefined) ids.push(id);
  }
  return ids;
}

// A source below the provider's base but outside `own` (undefined: no area of this tenant), or a folder that holds the base.
function reachesOthers(source: readonly string[], leaf: { id: string; dir: boolean } | undefined, basePath: string, own: string | undefined): boolean {
  const base = identity(basePath)?.id;
  if (base === undefined) return false;
  const ownRoot = own === undefined ? undefined : identity(join(basePath, own))?.id;
  if (source.includes(base) && (ownRoot === undefined || !source.includes(ownRoot))) return true;
  return leaf?.dir === true && ancestry(basePath).includes(leaf.id);
}

// upload() takes a local path unchecked (copy and move between providers pass one too): inside a tenant provider's
// directory it must be the current tenant's own file, whatever provider it is uploaded into.
function assertOwnSource(srcPath: unknown, tenant: string): void {
  if (typeof srcPath !== 'string') throw new InvalidArgument('the upload source must be a local path string', 'srcPath');
  const source = ancestry(srcPath);
  const leaf = identity(resolve(srcPath));
  for (const [provider, own] of tenantAreas(tenant)) {
    const basePath = localProviderOf(provider)?.BasePath;
    if (basePath !== undefined && reachesOthers(source, leaf, basePath, own)) {
      throw new InvalidArgument(`upload source ${JSON.stringify(srcPath)} lies in the files of fs "${provider.Name}" outside this tenant's own`, 'srcPath');
    }
  }
}

interface HeldDirectory {
  readonly holder: fs;
  readonly view: fsTenant;
  readonly key: DirectoryKey;
}

// Placed on every call: a holder's directory made or made again after boot has another identity.
function heldDirectories(): HeldDirectory[] {
  const held: HeldDirectory[] = [];
  for (const view of tenantProviders()) {
    const dedicated = Object.values(isPlainObject(view.Options.dedicated) ? view.Options.dedicated : {});
    for (const holder of [view.Backend, ...dedicated.map((name) => (typeof name === 'string' ? publishedFs(name) : undefined))]) {
      const directory = holder === undefined ? undefined : localProviderOf(holder)?.BasePath;
      const key = directory === undefined ? undefined : directoryKey(directory);
      if (holder !== undefined && key !== undefined) held.push({ holder, view, key });
    }
  }
  return held;
}

// A local provider that is neither a tenant provider, nor on one, nor a holder or on one.
const isForeign = (provider: fs): boolean => localProviderOf(provider) !== undefined && tenantViewOf(provider) === undefined && holdsTenantFiles(provider) === undefined;

function refuseTargetReach(target: FsTarget, held: readonly HeldDirectory[], action: string, tenant: string): void {
  const base = localProviderOf(target.fs)?.BasePath;
  const key = base === undefined ? undefined : directoryKey(join(base, target.path));
  if (key === undefined) return;
  // Listing or probing the folder above a holder shows names only; anything more would take the tenants' files with it.
  const takes = target.access.some((access) => access !== 'stat' && access !== 'list');
  const inside = held.find((candidate) => within(key, candidate.key));
  const found = inside ?? (takes ? held.find((candidate) => within(candidate.key, key)) : undefined);
  if (found !== undefined) {
    throw new InvalidOperation(
      `fs "${target.fs.Name}" path ${JSON.stringify(target.path)} ${inside === undefined ? 'holds' : 'lies in'} the directory of fs "${found.holder.Name}", which holds tenants' files, and this ${action} in tenant "${tenant}" reached it without the tenant's view; use the tenant provider "${found.view.Name}"`,
    );
  }
}

function refuseForeignReach(ctx: FsActionContext, tenant: string): void {
  const foreign = ctx.targets.filter((target) => isForeign(target.fs));
  if (foreign.length === 0) return;
  const held = heldDirectories();
  for (const target of foreign) refuseTargetReach(target, held, ctx.action, tenant);
}

function refuseUnzipIntoRoot(ctx: FsActionContext): void {
  const destination = ctx.action === 'unzip' ? ctx.targets.at(1) : undefined;
  const mapped = destination === undefined ? undefined : tenantViewOf(destination.fs)?.target(destination.path);
  if (mapped !== undefined && mapped.path === (mapped.prefix ?? '')) {
    throw new InvalidOperation(`fs "${mapped.fs.Name}": unzip into a directory below the tenant's root, not into the root itself`);
  }
}

/**
 * Refuses an action on a tenant provider, or on a provider on top of one, outside a tenant scope, before any other
 * middleware runs; inside a tenant, an action that reaches tenants' files without the tenant provider (its backend or a
 * dedicated provider by its own name, or another provider that sits on one of them), and an unzip into a tenant's whole
 * root (a check of its own, kept although `@spinajs/fs` already refuses a whole archive with an entry that resolves
 * outside the destination).
 */
@Injectable(FsMiddleware, {
  // While any tenant provider is published it runs for every provider: an upload into any of them checks its local source.
  when: (target: FsActionTarget) => tenantProviders().length > 0 || target.filesystems.some((provider) => provider instanceof fsTenant),
})
export class TenantFsGuard extends FsMiddleware {
  public override order = -1000;

  public before(ctx: FsActionContext): Promise<void> {
    const providers = [ctx.fs, ...ctx.targets.map((target) => target.fs)];
    for (const provider of providers) {
      const view = tenantViewOf(provider);
      if (view !== undefined) tenantOf(view.Name);
    }
    const scope = tenantScope();
    if (scope?.kind === 'tenant') {
      refuseFilesWithoutView(providers, ctx.action, scope.tenant.id);
      if (ctx.action === 'upload') assertOwnSource(ctx.args[0], scope.tenant.id);
      refuseForeignReach(ctx, scope.tenant.id);
    }
    refuseUnzipIntoRoot(ctx);
    return Promise.resolve();
  }
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

const withinFolders = (path: string, folders: readonly string[]): boolean => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));

const holdsFolder = (path: string, folders: readonly string[]): boolean => folders.some((folder) => folder.startsWith(`${path}/`));

// A wrapper over a tenant provider keeps the paths it is given, so an export written through it lies in the tenant's files.
const onView = (name: string, view: fsTenant): boolean => {
  const named = publishedFs(name);
  return named !== undefined && tenantViewOf(named) === view;
};

// A case-insensitive disk writes 'Exports/x' into an existing 'exports': the kept path would then not match the listed name.
async function refuseOtherCase(provider: fs, target: TenantExportTarget): Promise<void> {
  let dir = '';
  for (const segment of target.path.split('/')) {
    if (dir !== '' && !(await provider.isDir(dir))) return;
    const names = await provider.list(dir);
    if (!names.includes(segment)) {
      const twin = names.find((name) => name.toLowerCase() === segment.toLowerCase());
      if (twin !== undefined) throw new InvalidArgument(`tenancy: export path ${JSON.stringify(target.path)} names "${segment}" where "${twin}" exists; spell it as listed`, 'path');
      return;
    }
    dir = dir === '' ? segment : `${dir}/${segment}`;
  }
}

/** Writes exports to a file provider; inside a tenant's scope a tenant provider keeps them in the tenant's own files. */
@Injectable(TenantExportStore)
export class FsTenantExportStore extends TenantExportStore {
  public async open(target: TenantExportTarget): Promise<TenantExportWriter> {
    // One spelling per folder: a deletion keeps an export by comparing this path with the names a provider lists.
    if (target.path === '' || normalizeFsPath(target.path) !== target.path) {
      throw new InvalidArgument(`tenancy: export path ${JSON.stringify(target.path)} must be relative, with no '.', '..', '\\' or empty segment`, 'path');
    }
    const provider = getFs(target.fs);
    await refuseOtherCase(provider, target);
    if ((await provider.exists(target.path)) && (!(await provider.isDir(target.path)) || (await provider.hasEntries(target.path)))) {
      throw new ResourceDuplicated(`tenancy: ${target.fs}:${target.path} holds files already; an export goes to a folder that does not exist or is empty`);
    }
    const made = new Set<string>();
    const ready = async (file: string): Promise<string> => {
      const path = `${target.path}/${file}`;
      const parent = parentOf(path);
      if (!made.has(parent)) {
        await provider.mkdir(parent);
        made.add(parent);
      }
      return path;
    };
    return {
      append: async (file, lines) => provider.append(await ready(file), lines.map((line) => `${line}\n`).join('')),
      write: async (file, content) => provider.write(await ready(file), content),
    };
  }
}

async function filesUnder(view: fs, dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of await view.list(dir)) {
    const path = dir === '' ? name : `${dir}/${name}`;
    if (await view.isDir(path)) out.push(...(await filesUnder(view, path)));
    else out.push(path);
  }
  return out;
}

async function purgeFolder(view: fs, dir: string, keep: readonly string[]): Promise<void> {
  for (const name of await view.list(dir)) {
    const path = dir === '' ? name : `${dir}/${name}`;
    if (withinFolders(path, keep)) continue;
    if (holdsFolder(path, keep)) await purgeFolder(view, path, keep);
    else await view.rm(path);
  }
}

/**
 * The files a tenant keeps through every tenant provider, in its export and its deletion. It works through each tenant
 * provider inside the tenant's scope, so it reaches the tenant's prefix or dedicated provider only; the tenant's root stays, empty.
 */
@Injectable(TenantDataPart)
export class TenantFilesPart extends TenantDataPart {
  public readonly name = 'files';

  public readonly order = 300;

  public readonly module = '@spinajs/tenancy/fs';

  public async purge(context: TenantDataPartContext): Promise<void> {
    assertDeletingTenant(context, 'the files');
    for (const provider of tenantProviders()) {
      await purgeFolder(provider, '', context.keep.filter((k) => onView(k.fs, provider)).map((k) => k.path));
    }
  }

  public override async export(_context: TenantDataPartContext, target: TenantExportTarget, _writer: TenantExportWriter): Promise<number> {
    const destination = getFs(target.fs);
    let items = 0;
    for (const provider of tenantProviders()) {
      // An export written into this provider is not copied into itself.
      const skip = onView(target.fs, provider) ? [target.path] : [];
      for (const path of await filesUnder(provider, '')) {
        if (withinFolders(path, skip)) continue;
        await provider.copy(path, `${target.path}/files/${provider.Name}/${path}`, destination);
        items += 1;
      }
    }
    return items;
  }
}
