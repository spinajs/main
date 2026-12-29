import { LogLevel, StrToLogLevel } from "@spinajs/log-common";
import { InvalidOption } from "@spinajs/exceptions";

/** The level an option names, or `fallback` when it is not set. `owner` and `option` go into the error. */
export function levelOf(owner: string, name: string | null | undefined, fallback: LogLevel, option: string): LogLevel {
  if (name === undefined || name === null) {
    return fallback;
  }
  const level = StrToLogLevel[name as keyof typeof StrToLogLevel];
  if (level === undefined) {
    throw new InvalidOption(`${owner}: invalid ${option} '${name}'`);
  }
  return level;
}
