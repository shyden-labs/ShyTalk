import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { parse } from 'yaml';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { handle, type WebEnv } from '../../workers/web/src/web.ts';
import { API_ROUTES } from '../../workers/web/src/api-routes.ts';
import { DOOR_SECRET_HEADER, type D1Like } from '../../packages/environment/index.ts';
import { PLATFORM_HEADER, VERSION_HEADER } from '../../workers/web/src/app/floor.ts';
import { PERMISSIONS } from '../../workers/web/src/staff/permissions.ts';

/**
 * ShyTalk's API docs (shyden-labs/ShyTalk#100): `docs/api/openapi.yaml` is hand-written, and this contract test holds
 * it to the Worker. Every route the Worker declares under `/api/` is documented and every documented route is
 * declared; each documented operation is sent to `handle()` with stood-in bindings and its answer must be one the
 * spec lists, its JSON body valid against that answer's schema; every method the spec leaves out answers 405 naming
 * the one it documents.
 */

type SpecResponse = { $ref?: string; content?: Record<string, { schema: object }> };
type Parameter = { $ref?: string; in?: string; name?: string; schema?: { $ref?: string; type?: string } };
type Operation = { parameters?: Parameter[]; responses: Record<string, SpecResponse> };
type Spec = {
  openapi: string;
  paths: Record<string, Record<string, Operation> & { parameters?: Parameter[] }>;
  components?: { schemas?: Record<string, object>; responses?: Record<string, SpecResponse>; parameters?: Record<string, Parameter> };
};

// Better Auth reads its tables before any session, which no stand-in database can satisfy: every request here is signed out.
vi.mock('../../workers/web/src/app/wiring.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workers/web/src/app/wiring.ts')>()),
  sessionReader: () => () => Promise.resolve(null),
}));
vi.mock('../../workers/web/src/app/session.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workers/web/src/app/session.ts')>()),
  appSession: () => Promise.resolve(null),
}));

const spec = parse(readFileSync(new URL('../../docs/api/openapi.yaml', import.meta.url), 'utf8')) as Spec;

const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;
const SECRET = 'the-door-secret';

/** A Worker with every binding sign-in needs, its database answering nothing. */
const env = (): WebEnv => ({
  ENVIRONMENT_NAME: 'dev',
  DOOR_SECRET: SECRET,
  ASSETS: { fetch: () => Promise.resolve(new Response('page')) },
  DB: {
    prepare: () => ({
      first: <T>() => Promise.resolve({ name: 'dev' } as T),
      bind: () => ({
        first: () => Promise.resolve(null),
        all: () => Promise.resolve({ results: [], meta: { changes: 0 } }),
        raw: () => Promise.resolve([]),
        run: () => Promise.resolve({ results: [], meta: { changes: 0 } }),
      }),
      all: () => Promise.resolve({ results: [], meta: { changes: 0 } }),
      raw: () => Promise.resolve([]),
      run: () => Promise.resolve({ results: [], meta: { changes: 0 } }),
    }),
    batch: () => Promise.resolve([]),
    exec: () => Promise.resolve({}),
  } as D1Like,
  SITE_ORIGIN: 'https://site.example.test',
  BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
  GOOGLE_CLIENT_IDS: 'web.apps.googleusercontent.com',
  APPLE_AUDIENCES: 'com.shyden.shytalk',
  SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  TOTP_KEY: 'a-test-totp-key-that-is-long-enough',
  // Bound as in every deployed Worker; no route here reaches the announcer itself.
  ANNOUNCER: {} as NonNullable<WebEnv['ANNOUNCER']>,
  ANNOUNCE_SECRET: 'a-test-announce-secret',
});

/** `path` with each `{parameter}` filled in. */
const filled = (path: string): string => path.replace(/\{[^}]+\}/g, 'example');

/** The website names itself, so the version floor (shyden-labs/ShyTalk#77) lets it through to the route itself. */
const AS_WEBSITE = { [PLATFORM_HEADER]: 'web' };

const send = (method: string, path: string, named: Record<string, string> = AS_WEBSITE): Promise<Response> =>
  handle(
    new Request(`https://site.example.test${filled(path)}`, {
      method: method.toUpperCase(),
      headers: { [DOOR_SECRET_HEADER]: SECRET, 'content-type': 'application/json', ...named },
      ...(method === 'get' ? {} : { body: '{' }),
    }),
    env(),
  );

/** The spec's shared schemas, registered under `spec`, so a body schema's `#/components/schemas/X` reads `spec#/$defs/X`. */
const ajv = new Ajv2020({ strict: true, allErrors: true });
const schemas = spec.components?.schemas ?? {};
const rehomed = <T>(schema: T): T => JSON.parse(JSON.stringify(schema).replaceAll('"#/components/schemas/', '"spec#/$defs/')) as T;
addFormats.default(ajv);
ajv.addSchema({ $id: 'spec', $defs: rehomed(schemas) });

/** `response`, or the shared response its `$ref` names. */
const resolved = (response: SpecResponse): SpecResponse =>
  response.$ref === undefined ? response : (spec.components?.responses?.[response.$ref.replace('#/components/responses/', '')] ?? {});

const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  METHODS.filter((method) => item[method] !== undefined).map((method) => ({ path, method, operation: item[method] as Operation })),
);

describe('docs/api/openapi.yaml', () => {
  it('is OpenAPI 3.1', () => {
    expect(spec.openapi).toMatch(/^3\.1\.\d+$/);
  });

  it('lists every staff permission the Worker grants', () => {
    expect(spec.components?.schemas?.['StaffPermission']).toEqual({ enum: [...PERMISSIONS] });
  });

  it.each([...API_ROUTES])('documents %s, a route the Worker declares', (path) => {
    expect(Object.keys(spec.paths)).toContain(path);
  });

  it.each(Object.keys(spec.paths))('%s is a route the Worker declares', (path) => {
    expect(API_ROUTES).toContain(path);
  });

  it.each(Object.entries(spec.paths))('%s documents at least one method', (_path, item) => {
    expect(METHODS.filter((method) => item[method] !== undefined).length).toBeGreaterThan(0);
  });

  it.each(operations.map(({ path, method, operation }) => [method.toUpperCase(), path, operation] as const))(
    '%s %s answers as documented',
    async (method, path, operation) => {
      const response = await send(method.toLowerCase(), path);
      const documented = operation.responses[String(response.status)];
      expect(documented, `${method} ${path} answered ${response.status}, which the spec does not list`).toBeDefined();
      const schema = documented === undefined ? undefined : resolved(documented).content?.['application/json']?.schema;
      if (schema === undefined) return;
      const body: unknown = await response.json();
      const valid = ajv.validate(rehomed(schema), body);
      expect(valid, `${method} ${path} ${response.status}: ${ajv.errorsText()}`).toBe(true);
    },
  );

  /** Each path's documented methods, upper case and in `METHODS` order, as a 405's `allow` header lists them. */
  const allowed = (path: string): string[] =>
    METHODS.filter((method) => spec.paths[path]?.[method] !== undefined).map((method) => method.toUpperCase());

  it.each(
    Object.keys(spec.paths).flatMap((path) =>
      METHODS.filter((other) => !allowed(path).includes(other.toUpperCase())).map(
        (other) => [other.toUpperCase(), path, allowed(path).join(', ')] as const,
      ),
    ),
  )('%s %s answers 405 allowing only %s', async (other, path, allowed) => {
    const response = await send(other.toLowerCase(), path);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe(allowed);
  });

  /** The app's operations held to the version floor: every one under /api/app/ but health. */
  const floored = operations.filter(({ path }) => path.startsWith('/api/app/') && path !== '/api/app/health');

  /** The header names an operation documents, its path's own parameters included, each `$ref` followed. */
  const headers = (path: string, operation: Operation): string[] =>
    [...(spec.paths[path]?.parameters ?? []), ...(operation.parameters ?? [])]
      .map((parameter) =>
        parameter.$ref === undefined ? parameter : spec.components?.parameters?.[parameter.$ref.replace('#/components/parameters/', '')],
      )
      .filter((parameter) => parameter?.in === 'header')
      .map((parameter) => parameter?.name ?? '');

  // Swagger UI shows a parameter whose schema names no type as "any" (shyden-labs/ShyTalk#696), though a header is text.
  it.each(
    Object.entries(spec.paths).flatMap(([path, item]) =>
      [
        ...(item.parameters ?? []),
        ...Object.values(item).flatMap((operation) => (Array.isArray(operation) ? [] : (operation.parameters ?? []))),
      ].map((parameter) => [path, parameter.name ?? parameter.$ref ?? '', parameter] as const),
    ),
  )('%s documents its parameter %s with a type', (_path, _name, given) => {
    const parameter = given.$ref === undefined ? given : spec.components?.parameters?.[given.$ref.replace('#/components/parameters/', '')];
    const schema = parameter?.schema;
    const named =
      schema?.$ref === undefined
        ? schema
        : (spec.components?.schemas?.[schema.$ref.replace('#/components/schemas/', '')] as { type?: string });
    expect(named?.type, `${parameter?.name ?? ''}'s schema`).toEqual(expect.any(String));
  });

  it('holds some operations to the version floor', () => {
    expect(floored.length).toBeGreaterThan(0);
  });

  it.each(floored.map(({ path, method, operation }) => [method.toUpperCase(), path, operation] as const))(
    '%s %s documents the headers the version floor reads',
    (_method, path, operation) => {
      expect(headers(path, operation)).toEqual(expect.arrayContaining([PLATFORM_HEADER, VERSION_HEADER]));
    },
  );

  it.each(floored.map(({ path, method, operation }) => [method.toUpperCase(), path, operation] as const))(
    '%s %s answers a caller that does not name itself as documented',
    async (method, path, operation) => {
      const response = await send(method.toLowerCase(), path, {});
      expect(response.status).toBe(426);
      const documented = operation.responses['426'];
      expect(documented, `${method} ${path} does not document 426`).toBeDefined();
      const schema = documented === undefined ? undefined : resolved(documented).content?.['application/json']?.schema;
      expect(schema, `${method} ${path}'s 426 has no JSON schema`).toBeDefined();
      const body: unknown = await response.json();
      expect(ajv.validate(rehomed(schema as object), body), `${method} ${path} 426: ${ajv.errorsText()}`).toBe(true);
    },
  );
});
