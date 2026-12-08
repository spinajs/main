import { DateTime } from 'luxon';
import { Injectable } from '@spinajs/di';
import { BadRequest } from '@spinajs/exceptions';
import { IRouteParameter } from '../interfaces.js';
import { ArgHydrator } from '../route-args/ArgHydrator.js';
import _ from 'lodash';

@Injectable()
export class DateTimeHydrator extends ArgHydrator {
  public static override readonly ReadsValue: boolean = true;

  public async hydrate(input: unknown, parameter: IRouteParameter): Promise<DateTime | undefined> {
    if (isAbsent(input)) {
      // Only the manifest tells `at?: DateTime` from `at: DateTime`; an action typed `DateTime` must not receive undefined.
      return parameter.Required === false ? undefined : DateTime.invalid('no iso or unix timestamp');
    }

    const result = _.isString(input) || typeof input === 'number' ? parse(input) : undefined;
    if (!result?.isValid) {
      throw new BadRequest(`Argument '${parameter.Name}' is not a valid date`);
    }

    return result;
  }
}

/** No value: a missing key or field, `null`, or an empty or blank text ( `?at=`, an empty form field ). */
function isAbsent(input: unknown): boolean {
  return input === undefined || input === null || (_.isString(input) && input.trim() === '');
}

function parse(input: string | number): DateTime {
  const secondsFromEpoch = Number(input);
  if (!Number.isNaN(secondsFromEpoch)) {
    return DateTime.fromSeconds(secondsFromEpoch);
  }

  if (_.isString(input)) {
    if (input.startsWith('Date:')) {
      // handle HTTP header date format
      return DateTime.fromHTTP(input.substring(5).trim());
    }

    return DateTime.fromISO(input.trim());
  }

  return DateTime.invalid('no iso or unix timestamp');
}
