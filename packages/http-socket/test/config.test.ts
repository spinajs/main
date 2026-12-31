import 'mocha';
import { expect } from 'chai';
import socketConfig from '../src/config/http-socket.js';

describe('http-socket shipped config', () => {
  it('names no socket controller directory', () => {
    expect(socketConfig.system.dirs.socketControllers).to.deep.equal([]);
  });
});
