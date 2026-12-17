import test from 'node:test';
import assert from 'node:assert/strict';
import { formatHashForRoute, parseHashRoute } from './hashRouter';

test('parseHashRoute resolves welcome and studio hashes accurately', () => {
  assert.equal(parseHashRoute(''), '/welcome');
  assert.equal(parseHashRoute('#/welcome'), '/welcome');
  assert.equal(parseHashRoute('#/studio'), '/studio');
  assert.equal(parseHashRoute('#/STUDIO'), '/studio');
  assert.equal(parseHashRoute('#/studio?tab=sheet'), '/studio');
  assert.equal(parseHashRoute('#/unknown'), '/welcome');
});

test('parseHashRoute supports ?autostart=1 shortcut to studio', () => {
  assert.equal(parseHashRoute('', '?autostart=1'), '/studio');
  assert.equal(parseHashRoute('#/welcome', '?autostart=1'), '/welcome');
});

test('formatHashForRoute produces canonical hash paths', () => {
  assert.equal(formatHashForRoute('/welcome'), '#/welcome');
  assert.equal(formatHashForRoute('/studio'), '#/studio');
});
