import test from 'node:test';
import assert from 'node:assert/strict';
import { redactTerms, secretTerms } from '../src/redaction.mjs';

test('redaction terms cover raw, JSON-escaped and basic-auth representations without empty matches', () => {
  const secret = 'secret-"quoted"\\value';
  const terms = secretTerms([secret, secret, '', null]);
  assert.equal(terms.length, 3);
  assert.ok(terms[0].length >= terms.at(-1).length);
  const text = `raw=${secret}\njson=${JSON.stringify(secret).slice(1, -1)}\nauth=${Buffer.from(`:${secret}`).toString('base64')}`;
  const redacted = redactTerms(text, terms);
  assert.doesNotMatch(redacted, /secret-/);
  assert.equal(redacted.match(/\[REDACTED\]/g).length, 3);
  assert.equal(redactTerms('', []), '');
});
