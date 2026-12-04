export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
}

export function createLogger(write: (text: string) => void = (text) => process.stderr.write(text)): Logger {
  const line = (level: string, message: string): void => {
    write(`[spinajs-docs] ${level} ${message}\n`);
  };
  return {
    info: (message) => {
      line('info', message);
    },
    warn: (message) => {
      line('warn', message);
    },
    error: (message, error) => {
      line('error', error === undefined ? message : `${message}: ${describeError(error)}`);
    },
  };
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return typeof error === 'string' ? error : JSON.stringify(error);
}
