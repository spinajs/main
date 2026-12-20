import { registerPersonalData } from '../vendor/fake-privacy/index.js';
import { Visitor } from './loop.js';

for (const model of [Visitor]) registerPersonalData(model, 'Email');
