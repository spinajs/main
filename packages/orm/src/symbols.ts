/**
 * Symbols used for metadata storage
 */
export const MODEL_DESCTRIPTION_SYMBOL = Symbol.for('MODEL_DESCRIPTOR');
export const MIGRATION_DESCRIPTION_SYMBOL = Symbol.for('MIGRATION_DESCRIPTOR');
export const SCHEMA_SYMBOL = Symbol.for('ORM_SCHEMA_SYMBOL');

/**
 * A migration class name carries its own creation timestamp - `SomeName_yyyy_MM_dd_HH_mm_ss` -
 * and that timestamp is the only ordering the runner has.
 *
 * Lives in this leaf rather than in `migration-runner.ts`: `migration-environment.ts` needs it too, and importing it
 * from the runner would add a require cycle.
 */
export const MIGRATION_FILE_REGEXP = /(.*)_([0-9]{4}_[0-9]{2}_[0-9]{2}_[0-9]{2}_[0-9]{2}_[0-9]{2})/;
