import { registerConfigurationSchemaAtImport } from '@spinajs/configuration';

export interface AuditQueueKey {
  readonly id: string;
  readonly secret: string;
}

export interface AuditQueueSection {
  readonly maxMessageBytes: number;
  readonly signing?: { readonly keyId: string; readonly secret: string };
  readonly verify?: { readonly required: boolean; readonly keys: Readonly<Record<string, readonly AuditQueueKey[]>> };
}

const KEY_ID = { type: 'string', minLength: 1, maxLength: 64 };
// An HMAC key; a short one would be guessable from one signed message.
const SECRET = { type: 'string', minLength: 16, not: { pattern: '^[a-zA-Z0-9-]+://' } };
// propertyNames, not additionalProperties: the configuration's removeAdditional would drop a misspelt key silently, and a
// dropped `verify` turns signature checks off.
const closed = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> => ({ type: 'object', propertyNames: { enum: Object.keys(properties) }, properties, required });

export const AUDIT_QUEUE_CONFIGURATION_SCHEMA = {
  $id: 'spinajs/audit-queue.configuration.schema.json',
  $configurationModule: 'audit.queue',
  description: 'Audit queue sink configuration (audit.queue.*)',
  ...closed({
    // Upper size of one AuditBatchRecorded message; set it under the broker's own limit.
    maxMessageBytes: { type: 'integer', minimum: 1024, default: 200000 },
    signing: closed({ keyId: KEY_ID, secret: SECRET }, ['keyId', 'secret']),
    verify: closed(
      {
        required: { type: 'boolean', default: false },
        // By source, the keys its batches may be signed with.
        keys: { type: 'object', additionalProperties: { type: 'array', minItems: 1, items: closed({ id: KEY_ID, secret: SECRET }, ['id', 'secret']) } },
      },
      ['keys'],
    ),
  }),
};

registerConfigurationSchemaAtImport(AUDIT_QUEUE_CONFIGURATION_SCHEMA);
