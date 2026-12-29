import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { searchAddress } from '../../src/lib/geocode';

/*
 * The address search of the host form, with the address service stood in for. What matters here is that a
 * service that cannot be reached, or turns the question away, is not taken for one that found nothing: the form
 * says "No matches" for the one and "Can't reach the address search" for the other.
 */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Let the address service answer every question with this. */
function serviceAnswers(answer: () => Response | Promise<Response>): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return answer();
  }) as typeof fetch;
  return asked;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('address search: what the service finds comes back as places, with the country each is in', async () => {
  const asked = serviceAnswers(() =>
    json([
      { display_name: 'Bahnhofstrasse, Zürich', lat: '47.37', lon: '8.54', address: { country_code: 'ch' } },
      { display_name: 'Nowhere', lat: 'north', lon: '8.54' },
    ]),
  );
  const places = await searchAddress('https://addresses.example', ' Bahnhofstrasse ');
  assert.deepEqual(places, [{ label: 'Bahnhofstrasse, Zürich', lat: 47.37, lng: 8.54, country: 'CH' }]);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^https:\/\/addresses\.example\/search\?.*q=Bahnhofstrasse$/);
});

test('address search: a service that answers with an empty list has found nothing, and so has one that answers with no list', async () => {
  serviceAnswers(() => json([]));
  assert.deepEqual(await searchAddress('https://addresses.example', 'Nowhere Street'), []);
  serviceAnswers(() => json({ error: 'not a list' }));
  assert.deepEqual(await searchAddress('https://addresses.example', 'Nowhere Street'), []);
});

test('address search: a service that turns the question away, or cannot be reached, fails instead of finding nothing', async () => {
  serviceAnswers(() => new Response('Too many requests', { status: 429 }));
  await assert.rejects(searchAddress('https://addresses.example', 'Nowhere Street'), /429/);
  serviceAnswers(() => new Response('Down for a moment', { status: 503 }));
  await assert.rejects(searchAddress('https://addresses.example', 'Nowhere Street'), /503/);
  serviceAnswers(() => {
    throw new TypeError('Failed to fetch');
  });
  await assert.rejects(searchAddress('https://addresses.example', 'Nowhere Street'), TypeError);
});

test('address search: without a service, or with fewer than three letters, nothing is asked', async () => {
  const asked = serviceAnswers(() => json([]));
  assert.deepEqual(await searchAddress('', 'Bahnhofstrasse'), []);
  assert.deepEqual(await searchAddress('https://addresses.example', ' ab '), []);
  assert.equal(asked.length, 0);
});
