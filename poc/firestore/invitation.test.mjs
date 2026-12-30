import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateInviteToken, invitationUrl, invitationToken } from './invitation.mjs';

const app = 'https://example.test/shoping_list/poc/app/';
const token = 'ab'.repeat(32);
test('uses 32 random bytes and encodes all leading zeroes', () => {
  const mock = { getRandomValues(bytes) {
    assert.equal(bytes.length, 32);
    bytes.fill(1);
    bytes[0] = 0;
    return bytes;
  }};
  assert.equal(generateInviteToken(mock), '00' + '01'.repeat(31));
  assert.match(generateInviteToken(), /^[0-9a-f]{64}$/);
});
test('puts token only in fragment and preserves app path', () => {
  const url = new URL(invitationUrl(app + '?list=old#other', token));
  assert.equal(url.search, '');
  assert.equal(url.pathname, '/shoping_list/poc/app/');
  assert.equal(invitationToken(url.href), token);
});
test('rejects invalid and ambiguous tokens', () => {
  for (const value of ['', 'a', 'g'.repeat(64), token + 'a', token.toUpperCase()]) {
    assert.throws(() => invitationUrl(app, value));
    assert.equal(invitationToken(app + '#invite=' + value), null);
  }
  assert.equal(invitationToken(app + '#invite=' + token + '&invite=' + token), null);
  assert.equal(invitationToken(app + '?invite=' + token), null);
  assert.throws(() => invitationUrl('http://example.test/app/', token));
});
