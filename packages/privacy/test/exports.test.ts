import { expect } from 'chai';
import 'mocha';

import * as api from '../src/index.js';

describe('the package index', () => {
  it('exports the public surface and nothing else', () => {
    expect(Object.keys(api).sort()).to.deep.eq([
      'DataSubject',
      'DefaultPrivacyService',
      'ErasureFailed',
      'PRIVACY_CONFIGURATION_SCHEMA',
      'PersonalData',
      'PersonalDataRegistry',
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
});
