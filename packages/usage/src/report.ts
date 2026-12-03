import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';

import { buildEvent } from './event.js';
import { gitOriginUrl, projectId, type GitRunner } from './identity.js';
import { spinajsPackages } from './packages.js';
import { defaultStoreDir, UsageStore } from './store.js';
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

function recentOnly(sent: Record<string, string> | undefined, now: Date): Record<string, string> {
  return Object.fromEntries(Object.entries(sent ?? {}).filter(([, at]) => now.getTime() - Date.parse(at) < DAY_MS));
}

export async function runUsage(options: UsageOptions, overrides: Partial<UsageDeps> = {}): Promise<UsageOutcome> {
  const deps = { ...defaultDeps(options), ...overrides };
  const state = await deps.store.read();
  const reason = disabledBy({ env: options.env, enabled: options.enabled, environment: options.environment, storeDisabled: state.disabled === true, testRunner: deps.testRunner });
  if (reason !== undefined) return 'skipped';

  const now = deps.now();
  state.machineId ??= randomUUID();
  if (state.noticeShown !== true) {
    deps.stderr(USAGE_NOTICE);
    state.noticeShown = true;
    // A machine that cannot remember the notice would see it on every start and be tracked without it on record.
    if (!(await deps.store.write(state))) return 'skipped';
  }

  const project = await projectId(options.cwd, deps.git);
  const last = state.lastSent?.[project];
  if (last !== undefined && now.getTime() - Date.parse(last) < DAY_MS) return 'skipped';

  const event = buildEvent({ projectKey: deps.projectKey, projectId: project, machineId: state.machineId, packages: await spinajsPackages(options.cwd, deps.packagesRoot), environment: options.environment });
  if (truthy(options.env.SPINAJS_USAGE_DEBUG)) {
    deps.stderr(JSON.stringify(event));
    return 'printed';
  }
  if (deps.projectKey === '') return 'skipped';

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
