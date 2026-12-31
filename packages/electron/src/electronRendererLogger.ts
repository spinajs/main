import { Log, ILogEntry } from '@spinajs/log-common'
import { NewInstance } from '@spinajs/di';

@NewInstance()
export class ElectronRendererLogger extends Log {

    constructor(name: string) {
        super();
        
        this.Name = name;
        Log.Loggers.set(name, this);
    }

    public trace(message: string, ...args: any[]): void;
    public trace(err: Error, message: string, ...args: any[]): void;
    public trace(fields: object, message?: string, ...args: any[]): void;
    public trace(err: string | Error, message: string | any[], ...args: any[]): void;
    public trace(...args: unknown[]): void {
        void this.send("trace", args);
    }
    public debug(message: string, ...args: any[]): void;
    public debug(err: Error, message: string, ...args: any[]): void;
    public debug(fields: object, message?: string, ...args: any[]): void;
    public debug(err: string | Error, message: string | any[], ...args: any[]): void;
    public debug(...args: unknown[]): void {
        void this.send("debug", args);
    }
    public info(message: string, ...args: any[]): void;
    public info(err: Error, message: string, ...args: any[]): void;
    public info(fields: object, message?: string, ...args: any[]): void;
    public info(err: string | Error, message: string | any[], ...args: any[]): void;
    public info(...args: unknown[]): void {
        void this.send("info", args);
    }
    public warn(message: string, ...args: any[]): void;
    public warn(err: Error, message: string, ...args: any[]): void;
    public warn(fields: object, message?: string, ...args: any[]): void;
    public warn(err: string | Error, message: string | any[], ...args: any[]): void;
    public warn(...args: unknown[]): void {
        void this.send("warn", args);
    }
    public error(message: string, ...args: any[]): void;
    public error(err: Error, message: string, ...args: any[]): void;
    public error(fields: object, message?: string, ...args: any[]): void;
    public error(err: string | Error, message: string | any[], ...args: any[]): void;
    public error(...args: unknown[]): void {
        void this.send("error", args);
    }
    public fatal(message: string, ...args: any[]): void;
    public fatal(err: Error, message: string, ...args: any[]): void;
    public fatal(fields: object, message?: string, ...args: any[]): void;
    public fatal(err: string | Error, message: string | any[], ...args: any[]): void;
    public fatal(...args: unknown[]): void {
        void this.send("fatal", args);
    }
    public security(message: string, ...args: any[]): void;
    public security(err: Error, message: string, ...args: any[]): void;
    public security(fields: object, message?: string, ...args: any[]): void;
    public security(err: string | Error, message: string | any[], ...args: any[]): void;
    public security(...args: unknown[]): void {
        void this.send("security", args);
    }
    public success(message: string, ...args: any[]): void;
    public success(err: Error, message: string, ...args: any[]): void;
    public success(fields: object, message?: string, ...args: any[]): void;
    public success(err: string | Error, message: string | any[], ...args: any[]): void;
    public success(...args: unknown[]): void {
        void this.send("success", args);
    }

    // A log line never fails its caller. `call` can reject, and also throw at once: a preload that refuses `Log`, or no preload.
    private async send(level: string, args: unknown[]): Promise<void> {
        try {
            await window.ipc.__spinaJsIpcBridge.call(level, "Log", [this.Name], ...args);
        } catch (err) {
            console.warn("log line lost", err);
        }
    }

    /**
     *  @throws always not implemented     
     */
    public child(_name: string, _variables?: any): Log {
        throw new Error('Method not implemented.');
    }

    /**
     *  @throws always not implemented     
     */
    public write(_entry: ILogEntry): Promise<PromiseSettledResult<void>[]> {
        throw new Error('Method not implemented.');
    }


}