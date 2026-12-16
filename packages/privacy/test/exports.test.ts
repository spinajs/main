import { expect } from 'chai';
import 'mocha';

import * as auditApi from '../src/audit/index.js';
import * as auditOrmApi from '../src/audit-orm/index.js';
import * as api from '../src/index.js';
import { registeredOnImport } from './support/audit.js';

describe('the package index', () => {
  it('exports the public surface and nothing else', () => {
    expect(Object.keys(api).sort()).to.deep.eq([
      'DataSubject',
      'DefaultPrivacyService',
      'ErasureFailed',
      'NoPersonalDataScope',
      'PRIVACY_CONFIGURATION_SCHEMA',
      'PersonalData',
      'PersonalDataRegistry',
      'PersonalDataScope',
      'PrivacyConfigError',
      'PrivacyListener',
      'PrivacyService',
      'SubjectExportContributor',
      'cascadePlan',
      'dataSubjectKey',
      'graphFromOrm',
      'privacy',
      'registerDataSubject',
      'registerPersonalData',
      'tellPrivacyListeners',
    ]);
  });

  it('exports the audit subpath and nothing else', () => {
    expect(Object.keys(auditApi).sort()).to.deep.eq(['PersonalDataSubjectResolver', 'PrivacyAuditRecorder']);
  });

  it('exports the audit-orm subpath and nothing else', () => {
    expect(Object.keys(auditOrmApi)).to.deep.eq(['PrivacyReadAuditBootstrapper']);
  });

  it('registers the recorder and the resolver when the subpath is imported', () => {
    expect(registeredOnImport).to.deep.eq({ listener: true, resolver: true });
  });
});
