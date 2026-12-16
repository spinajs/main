import { Injectable } from '@spinajs/di';
import { dataMap } from '@spinajs/manifest';
import type { DataMap, Manifest } from '@spinajs/manifest';

import { EvidenceSource } from '../bundle.js';
import type { EvidenceSection } from '../bundle.js';

/** Which personal data the app holds, about whom, and how it is erased and kept: `dataMap(manifest)`. */
@Injectable(EvidenceSource)
export class DataMapSource extends EvidenceSource {
  public readonly id = 'data-map';
  public readonly missing = 'the manifest has no personalData section: no package declares @PersonalData or a data subject';

  public collect(manifest: Manifest): Promise<EvidenceSection<DataMap> | undefined> {
    if (manifest.personalData === undefined) return Promise.resolve(undefined);
    return Promise.resolve({ id: this.id, title: 'Personal data map', data: dataMap(manifest), sources: ['manifest'] });
  }
}
