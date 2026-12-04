const CI_VARIABLES = ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'CIRCLECI', 'TRAVIS', 'JENKINS_URL', 'TF_BUILD', 'BITBUCKET_BUILD_NUMBER', 'TEAMCITY_VERSION'];

export interface SwitchInput {
  env: Record<string, string | undefined>;
  enabled: boolean;
  environment: string;
  storeDisabled: boolean;
  testRunner: boolean;
}

export function truthy(value: string | undefined): boolean {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

/** The reason the ping must not run, or undefined when it may. */
export function disabledBy(input: SwitchInput): string | undefined {
  if (!input.enabled) return 'config';
  if (truthy(input.env.SPINAJS_USAGE_DISABLED)) return 'SPINAJS_USAGE_DISABLED';
  if (truthy(input.env.DO_NOT_TRACK)) return 'DO_NOT_TRACK';
  const ci = CI_VARIABLES.find((name) => truthy(input.env[name]));
  if (ci !== undefined) return ci;
  if (input.environment === 'test') return 'test environment';
  if (input.testRunner) return 'test runner';
  if (input.storeDisabled) return 'store';
  return undefined;
}

// mocha, jest and vitest (with globals) all define both; keeps every test suite silent without NODE_ENV=test.
export function runsUnderTestRunner(scope: object = globalThis): boolean {
  const globals = scope as { describe?: unknown; it?: unknown };
  return typeof globals.describe === 'function' && typeof globals.it === 'function';
}
