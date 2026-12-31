import { DateTime } from 'luxon';
import type { IConfigurationFileOptions } from './file.js';

export interface IConfiguratioDbSourceConfig {
  connection: string;
  table: string;

  /** Paths whose rows are ignored when a config file of the application sets the value. */
  fileWins?: string[];
}

export type ConfigurationEntryType = 'number' | 'float' | 'string' | 'json' | 'date' | 'datetime' | 'time' | 'boolean' | 'time-range' | 'date-range' | 'datetime-range' | 'range' | 'oneOf' | 'manyOf' | 'file';

export interface IConfigurationEntry {
  Id: number;
  Slug: string;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  Value: any;

  /** The default in code as stored text, written when the row was inserted. */
  Default?: string | null;

  // top level name, it will be merged with config as this group name
  Group: string;

  // int, float, string, json, date, time, datetime, boolean
  // if json, it will be parset as such
  Type: ConfigurationEntryType;

  /** 'shared', absent before the Scope column existed, or a branch name. */
  Scope?: string;
}

export interface IConfigurationEntryMeta {
  minDate?: DateTime;
  maxDate?: DateTime;

  min?: number;
  max?: number;

  oneOf?: string[];
  manyOf?: string[];

  file?: IConfigurationFileOptions;
}

declare module '@spinajs/configuration-common' {
  export interface IConfigEntryOptions {
    /**
     * Should value be exposed in db
     */
    expose?: boolean;

    /**
     * DB expose options
     */
    exposeOptions?: {
      group?: string;
      type: ConfigurationEntryType;
      meta?: IConfigurationEntryMeta;
      description?: string;
      label?: string;

      /**
       * Should we watch for config val change
       * Usefull if we dont need to restart app when value changes
       */
      watch?: boolean;
    };
  }
}
