import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeStored, decodeStored } from '../src/database-codec.mjs';

test('PostgreSQL codec preserves NUL, unmatched surrogates and object keys losslessly', () => {
  const input = { log: 'hello\0world\ud800', valid: '你好🖥️', nested: ['\udc00', { 'key\0': '\0' }] };
  assert.deepEqual(decodeStored(JSON.parse(JSON.stringify(encodeStored(input)))), input);
  assert.equal(encodeStored(input).valid, input.valid);
  assert.ok(!JSON.stringify(encodeStored(input)).includes('\\u0000'));
});

test('PostgreSQL codec cannot confuse user objects with its own string markers', () => {
  const input = { $dtObject: [['user', 'value']], child: { $dtString: 'literal', nested: { $dtString: 'value' } } };
  assert.deepEqual(decodeStored(encodeStored(input)), input);
});
