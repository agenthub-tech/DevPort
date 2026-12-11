import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTotal } from './format-total.mjs';

test('formats cents with two decimal places', () => assert.equal(formatTotal(1234), '12.34'));
test('preserves trailing zeroes', () => assert.equal(formatTotal(1200), '12.00'));
