import { DI } from '@spinajs/di';
import { CONFIGURATION_SCHEMA } from '@spinajs/configuration-common';

const cacheTtl = {
  type: 'number',
  default: 5 * 60 * 1000,
  description: 'Time in ms a fetched value is reused; 0 or less stores nothing (concurrent fetches still share one call).',
};

export const AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/aws.secretsManager.configuration.schema.json',
  $configurationModule: 'aws.secretsManager',
  description: 'aws-secrets:// protocol: SecretsManagerClient options and the value cache',
  type: 'object',
  // Every key but cacheTtl goes to the SecretsManagerClient as is.
  additionalProperties: true,
  properties: {
    cacheTtl: { ...cacheTtl },
  },
};

export const AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/aws.parameterStore.configuration.schema.json',
  $configurationModule: 'aws.parameterStore',
  description: 'aws-parameters:// protocol: SSMClient options and the value cache',
  type: 'object',
  // Every key but cacheTtl goes to the SSMClient as is.
  additionalProperties: true,
  properties: {
    cacheTtl: { ...cacheTtl },
  },
};

DI.register(AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA).asValue(CONFIGURATION_SCHEMA.key);
DI.register(AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA).asValue(CONFIGURATION_SCHEMA.key);
