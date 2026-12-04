export type EnvironmentClass = 'development' | 'production' | 'other';

export interface UsageEvent {
  api_key: string;
  event: 'spinajs_app_start';
  distinct_id: string;
  properties: {
    machineId: string;
    packages: Record<string, string>;
    node: number;
    platform: string;
    arch: string;
    env: EnvironmentClass;
    $geoip_disable: true;
    $process_person_profile: false;
  };
}

export interface EventInput {
  projectKey: string;
  projectId: string;
  machineId: string;
  packages: Record<string, string>;
  /** normalizeEnvironment() output: 'dev', 'prod' or any other name. */
  environment: string;
  runtime?: { node: string; platform: string; arch: string };
}

export function environmentClass(environment: string): EnvironmentClass {
  if (environment === 'dev') return 'development';
  if (environment === 'prod') return 'production';
  return 'other';
}

export function buildEvent(input: EventInput): UsageEvent {
  const runtime = input.runtime ?? { node: process.versions.node, platform: process.platform, arch: process.arch };
  return {
    api_key: input.projectKey,
    event: 'spinajs_app_start',
    // The project is the PostHog "person", so unique users count projects.
    distinct_id: input.projectId,
    properties: {
      machineId: input.machineId,
      packages: input.packages,
      node: Number(runtime.node.split('.')[0]),
      platform: runtime.platform,
      arch: runtime.arch,
      env: environmentClass(input.environment),
      $geoip_disable: true,
      $process_person_profile: false,
    },
  };
}
