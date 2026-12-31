import { ipcMain } from 'electron';
import { exposeIpcBridge } from './ipc.js';

export * from './ipc-bridge.js';
export * from './variables.js';

exposeIpcBridge(ipcMain);
