import { fsNative } from '@spinajs/fs';
import { checkOptions } from '@spinajs/configuration';
import { fsFTP, IFtpConfig } from '../../src/index.js';
import type { FtpServer } from './ftp-server.js';

const quiet = new Proxy({}, { get: (_t, key) => (key === 'then' ? undefined : () => undefined) });

/** A provider connected to `server`, with its temp files in `tempDir`. */
export async function connect(server: FtpServer, tempDir: string): Promise<fsFTP> {
  const temp = new fsNative({ name: 'temp', basePath: tempDir });
  Object.defineProperty(temp, 'Logger', { value: quiet });

  const ftp = new fsFTP(checkOptions(fsFTP, { name: 'ftp-live', host: '127.0.0.1', port: server.port, user: 'u', password: 'p' } as IFtpConfig));
  Object.defineProperty(ftp, 'Logger', { value: quiet });
  Object.defineProperty(ftp, 'TempFs', { value: temp });
  await ftp.resolve();
  return ftp;
}
