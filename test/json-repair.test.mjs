// AI answers that are almost JSON: repaired before they fail a design run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repairJson, parseLooseJson } from '../dist/shared.mjs';

test('a stray quote inside a sentence is escaped', () => {
  const bad = '{"directions":[{"name":"Step inside","concept":"RJ says "a 3D world your kid walks into" before a line is read","vibe":"bold"}]}';
  assert.throws(() => JSON.parse(bad));
  const j = parseLooseJson(bad);
  assert.equal(j.directions[0].concept, 'RJ says "a 3D world your kid walks into" before a line is read');
  assert.equal(j.directions[0].vibe, 'bold');
});

test('raw new lines, trailing commas and comments', () => {
  const j = parseLooseJson('{"a":"line one\nline two", // note\n "b":[1,2,],}');
  assert.deepEqual(j, { a: 'line one\nline two', b: [1, 2] });
});

test('an answer cut off mid-way is closed', () => {
  const j = parseLooseJson('{"directions":[{"name":"A","why":"because');
  assert.equal(j.directions[0].name, 'A');
  assert.equal(j.directions[0].why, 'because');
});

test('valid JSON passes through unchanged', () => {
  const ok = '{"x":"a \\"quoted\\" word","y":[1,{"z":null}]}';
  assert.equal(repairJson(ok), ok);
});
