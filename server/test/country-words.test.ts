import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countryName } from '../../shared/money';
import { countryInSentence } from '../../src/lib/country-words';

test('country words: a country that takes "the" gets it in a sentence, and no other does', () => {
  // Two of the four cities the demo is at home in are in these, and the host form names the country of the pin.
  assert.equal(countryInSentence('US'), 'the United States');
  assert.equal(countryInSentence('GB'), 'the United Kingdom');
  assert.equal(countryInSentence('AE'), 'the United Arab Emirates');
  assert.equal(countryInSentence('NL'), 'the Netherlands');
  assert.equal(countryInSentence('PH'), 'the Philippines');
  assert.equal(countryInSentence('BS'), 'the Bahamas');
  assert.equal(countryInSentence('DO'), 'the Dominican Republic');
  assert.equal(countryInSentence('KY'), 'the Cayman Islands');
  // Written small, as an address service sends it.
  assert.equal(countryInSentence('us'), 'the United States');

  for (const [code, name] of [['CH', 'Switzerland'], ['JP', 'Japan'], ['DE', 'Germany'], ['IR', 'Iran'], ['FR', 'France'], ['IE', 'Ireland'], ['IS', 'Iceland'], ['UA', 'Ukraine'], ['SD', 'Sudan'], ['TH', 'Thailand']]) {
    assert.equal(countryInSentence(code), name);
  }
});

test('country words: every country is its own name, with "the" before it or without, and never twice', () => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let known = 0;
  for (const first of letters) {
    for (const second of letters) {
      const code = first + second;
      const name = countryName(code, 'en');
      const said = countryInSentence(code);
      assert.ok(said === name || said === `the ${name}` || said === `the ${name.slice(4)}`, `${code}: "${said}" for "${name}"`);
      assert.ok(!/^the the /i.test(said), `${code}: "${said}"`);
      if (name !== code) known += 1;
    }
  }
  // The list of the machine this runs on knows the world, or the lines above have said nothing.
  assert.ok(known > 200, `only ${known} countries have a name here`);
});
