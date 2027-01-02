import { bindConfiguration, testHost } from '@spinajs/authz-testing';
import { Configuration } from '@spinajs/configuration';
import { Container } from '@spinajs/di';

import { ConfigRoleStore, ConfigRuleStore } from '../../src/index.js';

/** Holds `rbac` at `authz.rbac`; the schema fills its defaults and refuses nothing (`bootConfiguration` does). */
export function rbacConfiguration(rbac: unknown): Configuration {
  const configuration = new testHost.TestConfiguration();
  configuration.set('authz.rbac', rbac);
  return configuration;
}

function readingFrom<T extends object>(configuration: Configuration, store: T): T {
  const container = new Container();
  container.register(testHost.instance(configuration)).as(Configuration);
  return bindConfiguration(store, container);
}

export const configRoleStore = (configuration: Configuration): ConfigRoleStore => readingFrom(configuration, new ConfigRoleStore());

export const configRuleStore = (configuration: Configuration): ConfigRuleStore => readingFrom(configuration, new ConfigRuleStore());

/** A ConfigRuleStore whose `authz.rbac.rules` are `rules`, past the schema. */
export const ruleStoreOf = (rules: readonly unknown[]): ConfigRuleStore => configRuleStore(rbacConfiguration({ rules }));
