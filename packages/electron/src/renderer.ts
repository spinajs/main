import { DI, IContainer } from '@spinajs/di';
import { Log, LOG, LOG_IMPLEMENTATION } from '@spinajs/log-common';
import { ElectronRendererLogger } from './electronRendererLogger.js';
import './electronRendererConfiguration.js';

export * from './electronEmail.js';
export * from "./electronRendererIntl.js"
export * from './electronRendererConfiguration.js';
export * from './electronRendererLogger.js';
export * from './electronTemplates.js';

export interface IIpcRendererBridge {

    /**
     * Calls asynchronously method on given service
     * 
     * @param method method to call on service
     * @param service service name 
     * @param resovleArgs service resolve args ( if its about to create )
     * @param args args to method invoked on service
     */
    call<T>(method: string, service: string, resovleArgs: any[], ...args: any[]): Promise<T>;

    /**
     * Calls synchronously method on given service
     * 
     * @param method method to call on service
     * @param service service name
     * @param resovleArgs servie resolve args ( if its about to create )
     * @param args args to method invoked on service
     */
    callSync<T>(method: string, service: string, ...args: any[]): T;
}

export interface IpcRenderer {
    __spinaJsIpcBridge: IIpcRendererBridge;
}

declare global {
    interface Window {
        ipc: IpcRenderer;
    }
}

const logFactoryFunction = (container: IContainer, logName: string) => {
    if (ElectronRendererLogger.Loggers.has(logName)) {
        return ElectronRendererLogger.Loggers.get(logName);
    }
    return container.resolve(LOG_IMPLEMENTATION, [logName]);
};

// register as string identifier to allow for
// resolving logs without referencing class
// to avoid circular dependencies in some @spinajs packages
// it should not be used in production code
DI.register(logFactoryFunction).asToken(LOG);

// register log factory function as Log class
// this way we can create or return already created
// log objects
DI.register(logFactoryFunction).as(Log);

// register Log class as string literal
// so we can resolve Log class
// it should not be used in production code
DI.register(ElectronRendererLogger).asToken(LOG_IMPLEMENTATION);
