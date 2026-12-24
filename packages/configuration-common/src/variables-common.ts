import { Injectable, DI } from '@spinajs/di';
import { DateTime } from 'luxon';

export abstract class ConfigVariable {
  public abstract get Name(): string;
  public abstract Value(option?: string): string;
}

@Injectable(ConfigVariable)
export class DateTimeLogVariable extends ConfigVariable {
  public get Name(): string {
    return 'datetime';
  }
  public Value(option?: string): string {
    return DateTime.now().toFormat(option ?? 'dd/MM/yyyy HH:mm:ss.SSS ZZ');
  }
}

@Injectable(ConfigVariable)
export class DateLogVariable extends ConfigVariable {
  constructor(protected format?: string) {
    super();
  }

  public get Name(): string {
    return 'date';
  }
  public Value(option?: string): string {
    return DateTime.now().toFormat(option ?? this.format ?? 'dd/MM/yyyy');
  }
}

@Injectable(ConfigVariable)
export class TimeLogVariable extends ConfigVariable {
  constructor(protected format?: string) {
    super();
  }

  public get Name(): string {
    return 'time';
  }
  public Value(option?: string): string {
    return DateTime.now().toFormat(option ?? this.format ?? 'HH:mm:ss.SSS');
  }
}

@Injectable(ConfigVariable)
export class TimestampVariable extends ConfigVariable {
  public get Name(): string {
    return 'timestamp';
  }

  /**
   * @param option - 's' for unix seconds, otherwise milliseconds (default)
   */
  public Value(option?: string): string {
    const millis = DateTime.now().toMillis();
    return option === 's' ? String(Math.floor(millis / 1000)) : String(millis);
  }
}

@Injectable(ConfigVariable)
export class UtcDateTimeLogVariable extends ConfigVariable {
  public get Name(): string {
    return 'utcdatetime';
  }
  public Value(option?: string): string {
    return DateTime.utc().toFormat(option ?? 'dd/MM/yyyy HH:mm:ss.SSS ZZ');
  }
}

@Injectable(ConfigVariable)
export class UtcDateLogVariable extends ConfigVariable {
  public get Name(): string {
    return 'utcdate';
  }
  public Value(option?: string): string {
    return DateTime.utc().toFormat(option ?? 'dd/MM/yyyy');
  }
}

@Injectable(ConfigVariable)
export class UtcTimeLogVariable extends ConfigVariable {
  public get Name(): string {
    return 'utctime';
  }
  public Value(option?: string): string {
    return DateTime.utc().toFormat(option ?? 'HH:mm:ss.SSS');
  }
}

export interface IConfigVariable {
  [key: string]: unknown | (() => unknown);
}

export interface IConfiguStatiVariables {
  message?: string;
}

export type ConfVariables = IConfiguStatiVariables & IConfigVariable;

/**
 * Formats layout by filling vars from customVars prop
 * eg `Hello world {datetime} {message}` will be formatted using values
 * from customVars
 *
 * Only placeholders of the layout are expanded. A value is inserted as it is: log messages hold text from outside, and
 * a `${env:NAME}` in one must not print the variable.
 *
 * @param customVars - additional custom vars to look for
 * @param layout - message layout
 * @returns
 */
export function format(customVars: ConfVariables | null, layout: string): string {
  _refreshVars();

  // Conditional blocks ${?variable}...${/variable} go first: their condition is evaluated before the content is filled.
  const text = _replaceConditionals(layout, (varName, content) => {
    const value = customVars?.[varName];
    return _isSet(value) && value !== '' && value !== false ? content : '';
  });

  // A `${` matches up to the next `}`, so none after the last `}` can; without the cut each of those would
  // rescan the rest of the text.
  const end = text.lastIndexOf('}') + 1;
  const filled = text.slice(0, end).replace(LayoutRegexp, (_match, name: string, _option, option: string) => {
    const value = customVars?.[name];
    if (!_isSet(value)) {
      const variable = Vars.get(name);
      return variable ? variable.Value(option ?? null) : '';
    }
    if (typeof value === 'function') {
      return String(value(option ?? null));
    }

    // optional parameter eg. {object:property}
    const picked: unknown = option ? (value as Record<string, unknown>)[option] : value;
    return String((typeof picked === 'function' ? picked.call(value) : picked) ?? '');
  });

  return filled + text.slice(end);
}

/**
 * This reg is safe, checked in RegexBuddy
 */
// eslint-disable-next-line security/detect-unsafe-regex
const LayoutRegexp = /\$\{([^:\}]*)(:([^\}]*))?\}/gm;
const Vars: Map<string, ConfigVariable> = new Map<string, ConfigVariable>();
let VarsSource: ConfigVariable[] | null = null;
let VarsSourceLength = 0;

// DI returns the same cached array until a new ConfigVariable is registered or the cache is cleared,
// so the name map is rebuilt only when that array changes.
function _refreshVars() {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-call
  const resolved = DI.resolve(Array.ofType(ConfigVariable)) as ConfigVariable[];
  if (resolved === VarsSource && resolved.length === VarsSourceLength) {
    return;
  }

  Vars.clear();
  resolved.forEach((v: ConfigVariable) => Vars.set(v.Name, v));
  VarsSource = resolved;
  VarsSourceLength = resolved.length;
}

function _isSet(value: unknown) {
  return value !== undefined && value !== null;
}

/**
 * `text.replace(/\$\{\?([a-zA-Z0-9_]+)\}(.*?)\$\{\/\1\}/gs, (_, name, body) => fn(name, body))` in linear time: that
 * regex rescans the rest of the text from every opening tag left unclosed.
 */
function _replaceConditionals(text: string, fn: (name: string, body: string) => string): string {
  const closes = new Map<string, number[]>();
  for (const m of text.matchAll(/\$\{\/([a-zA-Z0-9_]+)\}/g)) {
    const at = closes.get(m[1]);
    if (at) at.push(m.index);
    else closes.set(m[1], [m.index]);
  }
  if (closes.size === 0) {
    return text;
  }

  // per name, the first close tag not yet passed; opening tags only move forward, so neither do these
  const next = new Map<string, number>();
  const open = /\$\{\?([a-zA-Z0-9_]+)\}/g;
  let out = '';
  let done = 0;
  let m: RegExpExecArray | null;
  while ((m = open.exec(text)) !== null) {
    const name = m[1];
    const at = closes.get(name);
    if (!at) continue;
    let k = next.get(name) ?? 0;
    while (k < at.length && at[k] < open.lastIndex) k++;
    next.set(name, k);
    if (k === at.length) continue;
    out += text.slice(done, m.index) + fn(name, text.slice(open.lastIndex, at[k]));
    done = at[k] + name.length + 4;
    open.lastIndex = done;
  }
  return out + text.slice(done);
}
