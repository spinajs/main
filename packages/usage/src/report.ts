import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

import { buildEvent } from './event.js';
import { gitOriginUrl, projectId, type GitRunner } from './identity.js';
import { spinajsPackages } from './packages.js';
import { defaultStoreDir, UsageStore, type UsageState } from './store.js';
import { disabledBy, runsUnderTestRunner, truthy } from './switches.js';
import { createTransport, POSTHOG_ENDPOINT, POSTHOG_PROJECT_KEY, type Transport } from './transport.js';

export interface UsageOptions {
  cwd: string;
  enabled: boolean;
  /** normalizeEnvironment() of APP_ENV: 'dev', 'prod', 'test' or any other name. */
  environment: string;
  env: Record<string, string | undefined>;
}

export interface UsageDeps {
  store: UsageStore;
  git: GitRunner;
  transport: Transport;
  stderr: (line: string) => void;
  now: () => Date;
  testRunner: boolean;
  projectKey: string;
  /** Last directory the package scan walks up to; the filesystem root when unset. */
  packagesRoot?: string;
}

export type UsageOutcome = 'sent' | 'failed' | 'skipped' | 'printed';

export const USAGE_NOTICE = 'Spinajs collects anonymous usage data (project hash, @spinajs package versions, Node version). Disable: SPINAJS_USAGE_DISABLED=1. Details: https://github.com/spinajs/main/tree/master/docs/usage';

const DAY_MS = 24 * 60 * 60 * 1000;

function defaultDeps(options: UsageOptions): UsageDeps {
  return {
    store: new UsageStore(defaultStoreDir(options.env, process.platform, homedir())),
    git: gitOriginUrl,
    transport: createTransport(),
    stderr: (line) => process.stderr.write(`${line}\n`),
    now: () => new Date(),
    testRunner: runsUnderTestRunner(),
    projectKey: POSTHOG_PROJECT_KEY,
  };
}

// A timestamp in the future (the clock moved back) counts as stale, or it would block pings until that date.
function isRecent(at: string, now: Date): boolean {
  const age = now.getTime() - Date.parse(at);
  return age >= 0 && age < DAY_MS;
}

function recentOnly(sent: Record<string, string> | undefined, now: Date): Record<string, string> {
  return Object.fromEntries(Object.entries(sent ?? {}).filter(([, at]) => isRecent(at, now)));
}

function sentRecently(state: UsageState, project: string, now: Date): boolean {
  const last = state.lastSent?.[project];
  return last !== undefined && isRecent(last, now);
}

// null, objects and arrays disable; scalars follow truthy().
function storeDisabled(state: UsageState): boolean {
  const flag = state.disabled;
  if (typeof flag === 'string' || typeof flag === 'number' || typeof flag === 'boolean') return truthy(String(flag));
  return flag !== undefined;
}

function ensureIds(state: UsageState): { machineId: string; pathSalt: string } {
  if (typeof state.machineId !== 'string' || state.machineId === '') state.machineId = randomUUID();
  if (typeof state.pathSalt !== 'string' || state.pathSalt === '') state.pathSalt = randomUUID();
  return { machineId: state.machineId, pathSalt: state.pathSalt };
}

async function showNotice(state: UsageState, deps: UsageDeps, debug: boolean): Promise<boolean> {
  if (state.noticeShown === true) return true;
  deps.stderr(USAGE_NOTICE);
  // A debug run sends nothing, so the notice stays due for the first run that sends. Its ids are still stored, so the printed event matches that send.
  if (!debug) state.noticeShown = true;
  // A machine that cannot remember the notice would see it on every start and be tracked without it on record.
  return deps.store.write(state);
}

export async function runUsage(options: UsageOptions, overrides: Partial<UsageDeps> = {}): Promise<UsageOutcome> {
  const deps = { ...defaultDeps(options), ...overrides };
  const state = await deps.store.read();
  if (state === undefined) return 'skipped';
  const reason = disabledBy({ env: options.env, enabled: options.enabled, environment: options.environment, storeDisabled: storeDisabled(state), testRunner: deps.testRunner });
  if (reason !== undefined) return 'skipped';

  // Without a collector key nothing is sent, so the notice waits for the first run that can send.
  const debug = truthy(options.env.SPINAJS_USAGE_DEBUG);
  if (!debug && deps.projectKey === '') return 'skipped';

  const now = deps.now();
  const { machineId, pathSalt } = ensureIds(state);
  if (!(await showNotice(state, deps, debug))) return 'skipped';

  const project = await projectId(options.cwd, deps.git, pathSalt);
  if (!debug && sentRecently(state, project, now)) return 'skipped';

  const event = buildEvent({ projectKey: deps.projectKey, projectId: project, machineId, packages: await spinajsPackages(options.cwd, deps.packagesRoot), environment: options.environment });
  if (debug) {
    deps.stderr(JSON.stringify(event));
    return 'printed';
  }

  // Recorded before the request: an app in a crash loop must not send on every restart.
  state.lastSent = { ...recentOnly(state.lastSent, now), [project]: now.toISOString() };
  if (!(await deps.store.write(state))) return 'skipped';
  return (await deps.transport(POSTHOG_ENDPOINT, JSON.stringify(event))) ? 'sent' : 'failed';
}

let reported = false;

/** Starts the ping in the background, once per process; never throws and never delays the caller. */
export function reportUsage(options: UsageOptions, overrides: Partial<UsageDeps> = {}): void {
  if (reported) return;
  reported = true;
  runUsage(options, overrides).catch(() => undefined);
}
