import { Hydrator, ValueHydrator } from './hydrators.js';

@Hydrator(ValueHydrator)
export default class { public amount!: string }
