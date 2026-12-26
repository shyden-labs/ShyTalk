import { describe, expect, it } from 'vitest';
import {
  CODE_SAMPLES,
  type DocsElement,
  docsLayout,
  nameControls,
  PARAMETER_CONTROLS,
  RESPONSE_REGIONS,
  SERVER_CHOICE,
} from '../../apps/web/src/staff/api-docs.ts';

/**
 * The API docs page passes axe (shyden-labs/ShyTalk#696): Swagger UI's layout is drawn without a second `<main>` and
 * with a heading over its operations, and the fields, code samples and response tables it draws unnamed get names.
 */

interface Drawn {
  type: unknown;
  props: Record<string, unknown> | null;
  children: unknown[];
}

const createElement = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]): Drawn => ({
  type,
  props,
  children,
});

/** Every element drawn, depth first. */
function everything(node: unknown): Drawn[] {
  if (typeof node !== 'object' || node === null || !('type' in node)) return [];
  const drawn = node as Drawn;
  return [drawn, ...drawn.children.flatMap(everything)];
}

function textOf(node: Drawn): string {
  return node.children.map((child) => (typeof child === 'string' ? child : '')).join('');
}

/** Swagger UI's selectors for a spec in `status`, holding servers but no schemes or security. */
function props(status: string, { specStr = '{}', lastError = null as null | { get: (key: string) => string } } = {}) {
  return {
    errSelectors: { lastError: () => lastError },
    specSelectors: {
      isSwagger2: () => false,
      isOAS3: () => true,
      isOAS31: () => true,
      isOAS32: () => false,
      specStr: () => specStr,
      loadingStatus: () => status,
      servers: (): { size: number } | null => ({ size: 1 }),
      schemes: (): { size: number } | null => ({ size: 0 }),
      securityDefinitions: (): unknown => null,
    },
    getComponent: (name: string) => name,
  };
}

const { BaseLayout } = docsLayout({ React: { createElement } }).components;

describe('docsLayout', () => {
  it('draws the operations in a div, the site page holding the one main landmark', () => {
    const drawn = everything(BaseLayout(props('success')));
    expect(drawn.filter((node) => node.type === 'main')).toEqual([]);
    expect(drawn.find((node) => node.props?.id === 'operations')?.type).toBe('div');
  });

  it('puts a heading over the operations, so the tags under the title are not two levels down', () => {
    const operations = everything(BaseLayout(props('success'))).find((node) => node.props?.id === 'operations');
    const heading = operations?.children[0] as Drawn;
    expect(heading.type).toBe('h2');
    expect(textOf(heading)).toBe('Operations');
  });

  it('draws everything Swagger UI draws round the operations', () => {
    const types = everything(BaseLayout(props('success'))).map((node) => node.type);
    for (const part of [
      'SvgAssets',
      'InfoContainer',
      'ServersContainer',
      'FilterContainer',
      'operations',
      'Webhooks',
      'Models',
      'errors',
    ]) {
      expect(types).toContain(part);
    }
    expect(types).not.toContain('SchemesContainer');
    expect(types).not.toContain('AuthorizeBtnContainer');
  });

  it('draws the schemes and authorise button when the spec has them', () => {
    const shown = props('success');
    shown.specSelectors.schemes = () => ({ size: 1 });
    shown.specSelectors.securityDefinitions = () => ({});
    const types = everything(BaseLayout(shown)).map((node) => node.type);
    expect(types).toContain('SchemesContainer');
    expect(types).toContain('AuthorizeBtnContainer');
  });

  it('draws the schemes without a server list when the spec has schemes only', () => {
    const shown = props('success');
    shown.specSelectors.servers = () => null;
    shown.specSelectors.schemes = () => ({ size: 1 });
    const types = everything(BaseLayout(shown)).map((node) => node.type);
    expect(types).toContain('SchemesContainer');
    expect(types).not.toContain('ServersContainer');
  });

  it('draws only the authorise button when the spec has security but no servers or schemes', () => {
    const shown = props('success');
    shown.specSelectors.servers = () => ({ size: 0 });
    shown.specSelectors.securityDefinitions = () => ({});
    const drawn = everything(BaseLayout(shown));
    expect(drawn.map((node) => node.type)).toContain('AuthorizeBtnContainer');
    expect(drawn.some((node) => node.props?.className === 'schemes-server-container')).toBe(false);
  });

  it('draws no scheme bar when the spec has no servers, schemes or security', () => {
    const shown = props('success');
    shown.specSelectors.servers = () => null;
    shown.specSelectors.schemes = () => null;
    expect(everything(BaseLayout(shown)).some((node) => node.props?.className === 'scheme-container')).toBe(false);
  });

  it('draws the webhooks for a 3.2 spec', () => {
    const newer = props('success');
    newer.specSelectors.isOAS31 = () => false;
    newer.specSelectors.isOAS32 = () => true;
    expect(everything(BaseLayout(newer)).map((node) => node.type)).toContain('Webhooks');
  });

  it('leaves the webhooks out of a spec older than 3.1', () => {
    const older = props('success');
    older.specSelectors.isOAS31 = () => false;
    expect(everything(BaseLayout(older)).map((node) => node.type)).not.toContain('Webhooks');
  });

  it('shows the loading state while the spec loads', () => {
    const drawn = everything(BaseLayout(props('loading')));
    expect(drawn.some((node) => node.props?.className === 'loading')).toBe(true);
    expect(drawn.map((node) => node.type)).not.toContain('operations');
  });

  it('says so when the spec failed to load', () => {
    const drawn = everything(BaseLayout(props('failed')));
    expect(drawn.map(textOf)).toContain('Failed to load API definition.');
  });

  it('says so, with the reason, when the configuration failed to load', () => {
    const drawn = everything(BaseLayout(props('failedConfig', { lastError: { get: () => 'no answer' } })));
    expect(drawn.map(textOf)).toEqual(expect.arrayContaining(['Failed to load remote configuration.', 'no answer']));
  });

  it('says only that, when the configuration failed with no error to show', () => {
    const drawn = everything(BaseLayout(props('failedConfig')));
    expect(drawn.find((node) => node.type === 'p')?.children).toEqual(['']);
  });

  it('says so when there is no spec', () => {
    const drawn = everything(BaseLayout(props('success', { specStr: '' })));
    expect(drawn.map(textOf)).toContain('No API definition provided.');
  });
});

/** A stand-in element holding attributes and what `closest` and `querySelector` find from it. */
interface Stand extends DocsElement {
  attributes: Map<string, string>;
}

function element(found: Record<string, Stand> = {}, given: Record<string, string> = {}, textContent: string | null = ''): Stand {
  const attributes = new Map(Object.entries(given));
  return {
    attributes,
    textContent,
    // The DOM's dataset: data-param-name becomes paramName.
    dataset: Object.fromEntries(
      Object.entries(given)
        .filter(([key]) => key.startsWith('data-'))
        .map(([key, value]) => [key.slice(5).replaceAll(/-([a-z])/g, (_dash, letter: string) => letter.toUpperCase()), value]),
    ),
    setAttribute: (key, value) => void attributes.set(key, value),
    closest: (selector) => found[selector] ?? null,
    querySelector: (selector) => found[selector] ?? null,
  };
}

function rootFinding(lists: Record<string, Stand[]>) {
  return { querySelectorAll: (selector: string) => lists[selector] ?? [] };
}

describe('nameControls', () => {
  it('names a parameter field after its parameter and where it goes', () => {
    const field = element({ tr: element({}, { 'data-param-name': 'X-ShyTalk-Platform', 'data-param-in': 'header' }) });
    nameControls(rootFinding({ [PARAMETER_CONTROLS]: [field] }));
    expect(field.attributes.get('aria-label')).toBe('X-ShyTalk-Platform (header)');
  });

  it('names a parameter field with what its row gives, and leaves one outside a row', () => {
    const bare = element({ tr: element() });
    const loose = element();
    nameControls(rootFinding({ [PARAMETER_CONTROLS]: [bare, loose] }));
    expect(bare.attributes.get('aria-label')).toBe(' ()');
    expect(loose.attributes.has('aria-label')).toBe(false);
  });

  it('names a response table outside an operation, or in one without a method and path, as responses', () => {
    const loose = element();
    const bare = element({ '.opblock': element() });
    const blank = element({ '.opblock': element({ '.opblock-summary-method': element({}, {}, null) }) });
    nameControls(rootFinding({ [RESPONSE_REGIONS]: [loose, bare, blank] }));
    for (const table of [loose, bare, blank]) expect(table.attributes.get('aria-label')).toBe('Responses:  ');
  });

  it('names the server choice', () => {
    const servers = element();
    nameControls(rootFinding({ [SERVER_CHOICE]: [servers] }));
    expect(servers.attributes.get('aria-label')).toBe('Server');
  });

  it('lets the keyboard reach every scrolling code sample', () => {
    const sample = element();
    nameControls(rootFinding({ [CODE_SAMPLES]: [sample] }));
    expect(sample.attributes.get('tabindex')).toBe('0');
  });

  it('names each response table after its operation', () => {
    const operation = element({
      '.opblock-summary-method': element({}, {}, 'GET'),
      '.opblock-summary-path': element({}, { 'data-path': '/api/app/health' }),
    });
    const table = element({ '.opblock': operation });
    nameControls(rootFinding({ [RESPONSE_REGIONS]: [table] }));
    expect(table.attributes.get('aria-label')).toBe('Responses: GET /api/app/health');
  });

  it('finds only what is not named yet', () => {
    for (const selector of [PARAMETER_CONTROLS, SERVER_CHOICE, RESPONSE_REGIONS]) expect(selector).toContain(':not([aria-label])');
    expect(CODE_SAMPLES).toContain(':not([tabindex])');
  });
});
