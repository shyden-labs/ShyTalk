import { describe, expect, inject, it, vi } from 'vitest';
import { decodeJwt, jwtVerify } from 'jose';
import { APPLE_ISSUER, APPLE_TOKEN_URL, GOOGLE_ISSUER, GOOGLE_TOKEN_URL, issuer } from '../support/id-tokens.ts';

// No RSA key is made inside a test or hook: a 2048-bit key took up to 1,032 ms
// under load, past the 1 s limit (shyden-labs/ShyTalk#147). The run's global
// setup makes them once and hands them over.
vi.mock('jose', async (original) => ({
  ...(await original<typeof import('jose')>()),
  generateKeyPair: () => {
    throw new Error('a test made an RSA key; use the keys the global setup made');
  },
}));

describe('the ID-token keys made once for the run', () => {
  it('sign a token the provider key set accepts, without making a key', async () => {
    const provider = await issuer(inject('idTokenKeys'));
    const { payload } = await jwtVerify(await provider.idToken(), provider.keys);
    expect(payload['email']).toBe('ana@example.test');
  });

  it('sign a foreign token with a key outside the provider set', async () => {
    const provider = await issuer(inject('idTokenKeys'));
    await expect(jwtVerify(await provider.idToken({ foreign: true }), provider.keys)).rejects.toThrow('signature verification failed');
  });
});

describe("the stand-in for Google's and Apple's token endpoints", () => {
  interface Exchange {
    url: string;
    method: string;
    body: URLSearchParams;
  }
  const exchange = (url: string, form: Record<string, string>, method = 'POST'): Exchange => ({
    url,
    method,
    body: new URLSearchParams(form),
  });
  const ask = async (endpoint: { fetch: typeof fetch }, request: Exchange): Promise<Response> => endpoint.fetch(request.url, request);

  it('exchanges a granted code once for an ID token with its nonce, the client id as audience and Google as issuer', async () => {
    const endpoint = (await issuer(inject('idTokenKeys'))).tokenEndpoint();
    endpoint.grant('code-1', 'nonce-1', { email: 'bo@example.test' });

    const answer = await ask(endpoint, exchange(GOOGLE_TOKEN_URL, { code: 'code-1', client_id: 'web-client' }));
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { id_token: string; token_type: string; expires_in: number };
    expect(body.token_type).toBe('Bearer');
    expect(body.expires_in).toBe(3600);
    const claims = decodeJwt(body.id_token);
    expect(claims).toMatchObject({
      iss: GOOGLE_ISSUER,
      aud: 'web-client',
      nonce: 'nonce-1',
      email: 'bo@example.test',
      sub: 'google-sub-1',
    });

    const again = await ask(endpoint, exchange(GOOGLE_TOKEN_URL, { code: 'code-1', client_id: 'web-client' }));
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: 'invalid_grant' });
  });

  it("gives Apple's issuer and subject at Apple's token URL", async () => {
    const endpoint = (await issuer(inject('idTokenKeys'))).tokenEndpoint();
    endpoint.grant('apple-code', 'apple-nonce');

    const answer = await ask(endpoint, exchange(APPLE_TOKEN_URL, { code: 'apple-code', client_id: 'com.shyden.shytalk.web' }));
    const claims = decodeJwt(((await answer.json()) as { id_token: string }).id_token);
    expect(claims).toMatchObject({ iss: APPLE_ISSUER, sub: 'apple-sub-1', aud: 'com.shyden.shytalk.web', nonce: 'apple-nonce' });
  });

  it('answers invalid_grant for an unknown code, a missing code, a method other than POST and another URL', async () => {
    const endpoint = (await issuer(inject('idTokenKeys'))).tokenEndpoint();
    endpoint.grant('kept', 'n');
    const refused = [
      exchange(GOOGLE_TOKEN_URL, { code: 'unknown', client_id: 'c' }),
      exchange(GOOGLE_TOKEN_URL, { client_id: 'c' }),
      exchange(GOOGLE_TOKEN_URL, { code: 'kept', client_id: 'c' }, 'PUT'),
      exchange('https://example.test/token', { code: 'kept', client_id: 'c' }),
    ];
    for (const request of refused) {
      const answer = await ask(endpoint, request);
      expect(answer.status, `${request.method} ${request.url}`).toBe(400);
      expect(await answer.json()).toEqual({ error: 'invalid_grant' });
    }
    const missingClient = await ask(endpoint, exchange(GOOGLE_TOKEN_URL, { code: 'kept' }));
    expect(decodeJwt(((await missingClient.json()) as { id_token: string }).id_token)['aud']).toBe('');
  });

  it('keeps each request it was asked, in order', async () => {
    const endpoint = (await issuer(inject('idTokenKeys'))).tokenEndpoint();
    await ask(endpoint, exchange(GOOGLE_TOKEN_URL, { code: 'a' }));
    await ask(endpoint, exchange(APPLE_TOKEN_URL, { code: 'b' }));
    expect(endpoint.asked.map(({ url, form }) => [url, form.get('code')])).toEqual([
      [GOOGLE_TOKEN_URL, 'a'],
      [APPLE_TOKEN_URL, 'b'],
    ]);
  });
});
