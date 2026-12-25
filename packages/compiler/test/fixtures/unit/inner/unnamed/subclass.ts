import { Hydrator, ValueHydrator } from './hydrators.js';

@Hydrator(ValueHydrator)
export class Money { public amount!: string }
export default class extends Money {}
