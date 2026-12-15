export * from './schema.js';
export { PrivacyConfigError } from './errors.js';
export { DataSubject, PersonalData, registerDataSubject, registerPersonalData } from './decorators.js';
export type { DataSubjectOptions, PersonalDataCategory, PersonalDataOptions, PersonalModelOptions } from './decorators.js';
export { PersonalDataRegistry, dataSubjectKey } from './registry.js';
export type { DataSubjectSpec, ErasedValue, PersonalColumnSpec, PersonalModelSpec, Retention } from './registry.js';
