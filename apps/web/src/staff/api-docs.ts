/**
 * How the private API docs page sets up Swagger UI (shyden-labs/ShyTalk#100 AC3). One build is deployed to every
 * environment, so what differs is read where the page runs: the spec lists only the address the page is served
 * from, and "Try it out" is offered only on DEV, the one environment where trying a write is safe.
 */

/** Every method Swagger UI can send, offered on DEV. */
export const SUBMIT_METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

type Environment = 'dev' | 'test' | 'prod';

const ENVIRONMENTS: readonly string[] = ['dev', 'test', 'prod'];

interface Server {
  url: string;
  description?: string;
}

/** A spec's parameter, written out or by reference. */
type Parameter = { $ref?: string } & Record<string, unknown>;

/** The parts of a spec the page reads. */
interface Spec {
  servers?: Server[];
  components?: { parameters?: Record<string, object> };
  paths?: Record<string, Record<string, unknown>>;
}

const SHARED_PARAMETER = '#/components/parameters/';

/**
 * The path's and each operation's shared parameters written out in full. Swagger UI 5.36.0 draws path-level `$ref`
 * parameters empty (no name, type "any") once many operations are opened at once (shyden-labs/ShyTalk#696, measured
 * with all 33 open), so it is given them already resolved. A reference to a parameter the spec lacks is kept.
 */
function withSharedParameters<S extends Spec>(spec: S): S {
  const shared = spec.components?.parameters ?? {};
  const written = (list: unknown): unknown =>
    Array.isArray(list)
      ? list.map((parameter: Parameter) => {
          const name = parameter.$ref?.startsWith(SHARED_PARAMETER) ? parameter.$ref.slice(SHARED_PARAMETER.length) : undefined;
          return name !== undefined && name in shared ? structuredClone(shared[name]) : parameter;
        })
      : list;
  const paths = Object.fromEntries(
    Object.entries(spec.paths ?? {}).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(item).map(([key, value]) =>
          key === 'parameters'
            ? [key, written(value)]
            : [
                key,
                typeof value === 'object' && value !== null && 'parameters' in value
                  ? { ...value, parameters: written(value.parameters) }
                  : value,
              ],
        ),
      ),
    ]),
  );
  return spec.paths === undefined ? spec : { ...spec, paths };
}

/** The environment `/api/app/health` names, or null when its answer is not a healthy one. */
export function environmentOf(status: number, body: unknown): Environment | null {
  if (status !== 200 || typeof body !== 'object' || body === null) return null;
  const { environment } = body as { environment?: unknown };
  return typeof environment === 'string' && ENVIRONMENTS.includes(environment) ? (environment as Environment) : null;
}

/** The spec as this page shows it, and the methods it may try, for the page at `origin` in `environment`. */
export function forThisSite<S extends Spec>(
  spec: S,
  origin: string,
  environment: Environment | null,
): { spec: S; supportedSubmitMethods: string[] } {
  const named = spec.servers?.find((server) => server.url === origin);
  const server: Server = named?.description === undefined ? { url: origin } : { url: origin, description: named.description };
  return {
    spec: { ...withSharedParameters(spec), servers: [server] },
    supportedSubmitMethods: environment === 'dev' ? [...SUBMIT_METHODS] : [],
  };
}

/** The `React.createElement` Swagger UI hands its plugins. */
type CreateElement = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => unknown;

/** What Swagger UI gives its layout: the parts of its system this one reads. */
interface LayoutProps {
  errSelectors: { lastError: () => { get: (key: string) => string } | null };
  specSelectors: {
    isSwagger2: () => boolean;
    isOAS3: () => boolean;
    isOAS31: () => boolean;
    isOAS32: () => boolean;
    specStr: () => string;
    loadingStatus: () => string;
    servers: () => { size: number } | null;
    schemes: () => { size: number } | null;
    securityDefinitions: () => unknown;
  };
  getComponent: (name: string, container?: boolean) => unknown;
}

/**
 * A Swagger UI plugin (its documented `components` override) drawing Swagger UI 5.36.0's own `BaseLayout` with two
 * changes for axe (shyden-labs/ShyTalk#696): the operations sit in a `div`, not a second `<main>` inside the site's,
 * and get an `<h2>`, so the tag headings (`<h3>`) follow the title's `<h1>` one level down.
 */
export function docsLayout(system: { React: { createElement: CreateElement } }): {
  components: { BaseLayout: (props: LayoutProps) => unknown };
} {
  const h = system.React.createElement;
  function BaseLayout({ errSelectors, specSelectors: spec, getComponent }: LayoutProps): unknown {
    const part = (name: string, container = false) => getComponent(name, container);
    const [Row, Col, Errors] = [part('Row'), part('Col'), part('errors', true)];
    const waiting = (message: unknown) => h('div', { className: 'swagger-ui' }, h('div', { className: 'loading-container' }, message));
    const status = spec.loadingStatus();
    if (status === 'loading')
      return waiting(h('div', { className: 'info' }, h('div', { className: 'loading-container' }, h('div', { className: 'loading' }))));
    if (status === 'failed') {
      return waiting(
        h(
          'div',
          { className: 'info' },
          h('div', { className: 'loading-container' }, h('h4', { className: 'title' }, 'Failed to load API definition.'), h(Errors, null)),
        ),
      );
    }
    if (status === 'failedConfig') {
      const message = errSelectors.lastError()?.get('message') ?? '';
      return waiting(
        h(
          'div',
          { className: 'info failed-config' },
          h(
            'div',
            { className: 'loading-container' },
            h('h4', { className: 'title' }, 'Failed to load remote configuration.'),
            h('p', null, message),
          ),
        ),
      );
    }
    if (!spec.specStr()) return waiting(h('h4', null, 'No API definition provided.'));
    const servers = Boolean(spec.servers()?.size);
    const schemes = Boolean(spec.schemes()?.size);
    const security = Boolean(spec.securityDefinitions());
    const whole = (...children: unknown[]) => h(Row, null, h(Col, { mobile: 12, desktop: 12 }, ...children));
    return h(
      'div',
      { className: 'swagger-ui' },
      h(part('SvgAssets'), null),
      h(
        part('VersionPragmaFilter'),
        {
          isSwagger2: spec.isSwagger2(),
          isOAS3: spec.isOAS3(),
          isOAS31: spec.isOAS31(),
          isOAS32: spec.isOAS32(),
          alsoShow: h(Errors, null),
        },
        h(Errors, null),
        h(Row, { className: 'information-container' }, h(Col, { mobile: 12 }, h(part('InfoContainer', true), null))),
        servers || schemes || security
          ? h(
              'div',
              { className: 'scheme-container' },
              h(
                Col,
                { className: 'schemes wrapper', mobile: 12 },
                servers || schemes
                  ? h(
                      'div',
                      { className: 'schemes-server-container' },
                      servers ? h(part('ServersContainer', true), null) : null,
                      schemes ? h(part('SchemesContainer', true), null) : null,
                    )
                  : null,
                security ? h(part('AuthorizeBtnContainer', true), null) : null,
              ),
            )
          : null,
        h(part('FilterContainer', true), null),
        h(
          'div',
          { id: 'operations', tabIndex: '-1', style: { outline: 'none' } },
          h('h2', { className: 'visually-hidden' }, 'Operations'),
          whole(h(part('operations', true), null)),
          spec.isOAS31() || spec.isOAS32()
            ? h(Row, { className: 'webhooks-container' }, h(Col, { mobile: 12, desktop: 12 }, h(part('Webhooks', true), null)))
            : null,
          whole(h(part('Models', true), null)),
        ),
      ),
    );
  }
  return { components: { BaseLayout } };
}

/** Swagger UI's parameter fields, which it draws with no name. */
export const PARAMETER_CONTROLS = 'tr[data-param-name] :is(input, select, textarea):not([aria-label])';
/** Its server choice, inside a label with no text. */
export const SERVER_CHOICE = '#servers:not([aria-label])';
/** Each operation's response table, an unnamed region (33 alike, so none is a landmark of its own). */
export const RESPONSE_REGIONS = 'table.responses-table[role="region"]:not([aria-label])';
/** Its code samples, which scroll but take no focus. */
export const CODE_SAMPLES = '.highlight-code > pre:not([tabindex])';

/**
 * Names what Swagger UI draws unnamed (shyden-labs/ShyTalk#696): each parameter field after its parameter, the server
 * choice, each response table after its operation, and lets the keyboard reach the scrolling code samples. Swagger UI
 * draws these as operations open, so the page runs it on every change; attributes React does not own stay as set.
 */
/** The part of a page element this reads and writes (the root type-checks without the DOM's types). */
export interface DocsElement {
  textContent: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  closest(selector: string): DocsElement | null;
  querySelector(selector: string): DocsElement | null;
}

export function nameControls(root: { querySelectorAll(selector: string): Iterable<DocsElement> }): void {
  for (const field of root.querySelectorAll(PARAMETER_CONTROLS)) {
    const row = field.closest('tr');
    if (row !== null)
      field.setAttribute('aria-label', `${row.getAttribute('data-param-name') ?? ''} (${row.getAttribute('data-param-in') ?? ''})`);
  }
  for (const servers of root.querySelectorAll(SERVER_CHOICE)) servers.setAttribute('aria-label', 'Server');
  for (const table of root.querySelectorAll(RESPONSE_REGIONS)) {
    const operation = table.closest('.opblock');
    const method = operation?.querySelector('.opblock-summary-method')?.textContent ?? '';
    const path = operation?.querySelector('.opblock-summary-path')?.getAttribute('data-path') ?? '';
    table.setAttribute('aria-label', `Responses: ${method} ${path}`);
  }
  for (const sample of root.querySelectorAll(CODE_SAMPLES)) sample.setAttribute('tabindex', '0');
}
