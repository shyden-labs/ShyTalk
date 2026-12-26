import { describe, expect, it } from 'vitest';
import { environmentOf, forThisSite, SUBMIT_METHODS } from '../../apps/web/src/staff/api-docs.ts';

/**
 * How the private API docs page sets up Swagger UI (shyden-labs/ShyTalk#100 AC3): one build serves every
 * environment, so the page lists only the address it is served from, and offers "Try it out" only on DEV, where
 * writes are safe to try.
 */

const SPEC = {
  openapi: '3.1.1',
  info: { title: 'ShyTalk API', version: '0.1.0' },
  servers: [
    { url: 'https://dev.site.example', description: 'DEV (behind Cloudflare Access). Try writes here only.' },
    { url: 'https://site.example', description: 'Production.' },
  ],
  paths: {},
};

describe('forThisSite', () => {
  it('lists only the page own address, with the spec description for it', () => {
    const { spec } = forThisSite(SPEC, 'https://site.example', 'prod');
    expect(spec.servers).toEqual([{ url: 'https://site.example', description: 'Production.' }]);
  });

  it('lists an address the spec does not name, a pull request preview, without a description', () => {
    const { spec } = forThisSite(SPEC, 'https://691-dev.site.example', 'dev');
    expect(spec.servers).toEqual([{ url: 'https://691-dev.site.example' }]);
  });

  it('keeps the rest of the spec as it is, without changing the one it was given', () => {
    const { spec } = forThisSite(SPEC, 'https://site.example', 'prod');
    expect(spec.info).toEqual(SPEC.info);
    expect(SPEC.servers).toHaveLength(2);
  });

  it('offers every method to try on DEV', () => {
    expect(forThisSite(SPEC, 'https://dev.site.example', 'dev').supportedSubmitMethods).toEqual([...SUBMIT_METHODS]);
  });

  it.each(['test', 'prod', null] as const)('offers nothing to try in %s', (environment) => {
    expect(forThisSite(SPEC, 'https://site.example', environment).supportedSubmitMethods).toEqual([]);
  });
});

describe('environmentOf', () => {
  it.each(['dev', 'test', 'prod'] as const)('reads %s from the health answer', (environment) => {
    expect(environmentOf(200, { ok: true, environment })).toBe(environment);
  });

  it.each([
    ['a failed answer', 503, { ok: true, environment: 'dev' }],
    ['an unknown environment', 200, { ok: true, environment: 'staging' }],
    ['a body that is not an object', 200, 'dev'],
    ['no body', 200, null],
  ] as const)('reads %s as no environment, so nothing is offered to try', (_case, status, body) => {
    expect(environmentOf(status, body)).toBeNull();
  });
});
