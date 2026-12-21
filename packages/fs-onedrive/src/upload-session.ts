import type { FileHandle } from 'node:fs/promises';
import { InvalidArgument, IOFail } from '@spinajs/exceptions';

/** Graph requires every fragment but the last to be a multiple of 320 KiB. */
export const FRAGMENT_UNIT = 320 * 1024;
export const DEFAULT_FRAGMENT_SIZE = 32 * FRAGMENT_UNIT;
/** Graph caps one fragment request below 60 MiB. */
export const MAX_FRAGMENT_SIZE = 60 * 1024 * 1024 - FRAGMENT_UNIT;
export const DEFAULT_SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
/** Graph refuses a single PUT .../content above 250 MB. */
export const MAX_SIMPLE_UPLOAD_LIMIT = 250 * 1000 * 1000;

export interface IUploadSource {
  size: number;
  /** Exactly `length` bytes from `offset`; fails when the source holds fewer. */
  read(offset: number, length: number): Promise<Buffer<ArrayBuffer>>;
}

export function bufferSource(data: Buffer<ArrayBuffer>): IUploadSource {
  return { size: data.length, read: async (offset, length) => data.subarray(offset, offset + length) };
}

export function fileSource(handle: FileHandle, size: number): IUploadSource {
  return {
    size,
    read: async (offset, length) => {
      const buffer = Buffer.alloc(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
        if (bytesRead === 0) {
          throw new IOFail('The local file got shorter during the upload');
        }
        filled += bytesRead;
      }
      return buffer;
    },
  };
}

export function checkUploadSizes(provider: string, fragmentSize: number, simpleUploadLimit: number): void {
  if (!Number.isInteger(fragmentSize) || fragmentSize <= 0 || fragmentSize % FRAGMENT_UNIT !== 0 || fragmentSize > MAX_FRAGMENT_SIZE) {
    throw new InvalidArgument(`fs onedrive ${provider}: uploadFragmentSize must be a multiple of ${FRAGMENT_UNIT} bytes up to ${MAX_FRAGMENT_SIZE}`, 'uploadFragmentSize');
  }
  if (!Number.isInteger(simpleUploadLimit) || simpleUploadLimit < 0 || simpleUploadLimit > MAX_SIMPLE_UPLOAD_LIMIT) {
    throw new InvalidArgument(`fs onedrive ${provider}: simpleUploadLimit must be between 0 and ${MAX_SIMPLE_UPLOAD_LIMIT} bytes`, 'simpleUploadLimit');
  }
}
