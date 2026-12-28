/**
 * How the private API docs page sets up Swagger UI (shyden-labs/ShyTalk#100 AC3). One build is deployed to every
 * environment, so what differs is read where the page runs: the spec lists only the address the page is served
 * from, and "Try it out" is offered only on DEV, the one environment where trying a write is safe.
 */

/** Every method Swagger UI can send, offered on DEV. */
export const SUBMIT_METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

type Environment = 'dev' | 'test' | 'prod';

const ENVIRONMENTS: ReadonlySet<string> = new Set(['dev', 'test', 'prod']);

interface Server {
  url: string;
  description?: string;
}

/** The environment `/api/app/health` names, or null when its answer is not a healthy one. */
export function environmentOf(status: number, body: unknown): Environment | null {
  if (status !== 200 || typeof body !== 'object' || body === null) return null;
  const { environment } = body as { environment?: unknown };
  return typeof environment === 'string' && ENVIRONMENTS.has(environment) ? (environment as Environment) : null;
}

/** The spec as this page shows it, and the methods it may try, for the page at `origin` in `environment`. */
export function forThisSite<S extends { servers?: Server[] }>(
  spec: S,
  origin: string,
  environment: Environment | null,
): { spec: S; supportedSubmitMethods: string[] } {
  const named = spec.servers?.find((server) => server.url === origin);
  const server: Server = named?.description === undefined ? { url: origin } : { url: origin, description: named.description };
  return {
    spec: { ...spec, servers: [server] },
    supportedSubmitMethods: environment === 'dev' ? [...SUBMIT_METHODS] : [],
  };
}
