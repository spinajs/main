import { DI } from '@spinajs/di';
import type { IpcMain } from 'electron';
import { ElectronIpcBridge } from './ipc-bridge.js';

// Electron calls the handlers from outside DI, so the bridge is looked up here, on each call: an application registers
// its own one after this package is imported.
const bridge = () => DI.resolve(ElectronIpcBridge);

export function exposeIpcBridge(ipcMain: Pick<IpcMain, 'handle' | 'on'>): void {
  ipcMain.handle('__spinajsIpcBridge:call', (_event, method: string, service: string, resolveArgs: unknown[], ...args: unknown[]) => bridge().call(method, service, resolveArgs, ...args));

  ipcMain.on('__spinajsIpcBridge:callSync', (event, method: string, service: string, ...args: unknown[]) => {
    // The page is blocked until returnValue is set. The assignment throws for a value that cannot be cloned.
    try {
      event.returnValue = bridge().callSync(method, service, ...args);
    } catch (err) {
      // The text only: a cause may not clone, and then this assignment would throw too.
      event.returnValue = new Error(err instanceof Error ? err.message : String(err));
    }
  });
}
