// The built-in sources register themselves with DI when their modules load; only their data types are public.
import './sections/access-matrix.js';
import './sections/entry-points.js';
import './sections/data-map.js';
import './sections/personal-reads.js';
import './sections/deletions.js';
import './sections/denials.js';
import './sections/security.js';
import './sections/integrity.js';

export * from './bundle.js';
export * from './controls.js';
export * from './write.js';
export type { AccessMatrixData } from './sections/access-matrix.js';
export type { EntryPointRow } from './sections/entry-points.js';
export type { EventRef, UnreadableTrail } from './sections/refs.js';
export type { PersonalReadsData } from './sections/personal-reads.js';
export type { DeletionsData, ErasureRef } from './sections/deletions.js';
export type { DeniedRecord, DenialsData } from './sections/denials.js';
export type { SecurityData } from './sections/security.js';
export type { TrailIntegrity } from './sections/integrity.js';
