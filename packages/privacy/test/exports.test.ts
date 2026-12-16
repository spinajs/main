import { expect } from 'chai';
import 'mocha';

import * as api from '../src/index.js';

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
      'RetentionFailed',
      'SubjectExportContributor',
      'applyRetention',
      'cascadePlan',
      'dataSubjectKey',
      'graphFromManifest',
      'graphFromOrm',
      'privacy',
      'registerDataSubject',
      'registerPersonalData',
      'tellPrivacyListeners',
    ]);
  });
});
