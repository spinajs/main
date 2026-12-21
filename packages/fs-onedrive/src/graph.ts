import { GraphError } from '@microsoft/microsoft-graph-client';

/** The driveItem properties the provider reads. */
export interface IDriveItem {
  id: string;
  name: string;
  size?: number;
  cTag?: string;
  eTag?: string;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  file?: { mimeType?: string };
  folder?: { childCount?: number };
  root?: object;
  parentReference?: { driveId?: string; id?: string; path?: string };
}

export const isDriveItem = (value: unknown): value is IDriveItem => typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string';

export interface IDriveItemPage {
  value: IDriveItem[];
  '@odata.nextLink'?: string;
}

export const STAT_FIELDS = 'id,name,size,cTag,eTag,createdDateTime,lastModifiedDateTime,file,folder,root,parentReference';

export const isGraphStatus = (err: unknown, status: number): boolean => err instanceof GraphError && err.statusCode === status;
