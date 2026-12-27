import { describe, it, expect } from 'vitest';
import { validateUiDocument } from '../../packages/ui-document/index.ts';
import { contrastRatio } from '../../packages/ui-document/contrast.ts';
import {
  ACTIONS,
  ASSETS,
  BINDINGS,
  BLOCKS,
  MENU_ROUTES,
  PARTS,
  REQUIRED_COPY,
  SCREEN_ROUTES,
} from '../../packages/ui-document/catalogue.ts';

/**
 * Schema version 2: the document's screens, built from a closed catalogue of
 * layout parts, native blocks, bindings and actions (plan 6.1 Task 2,
 * shyden-labs/ShyTalk#432; app-shell design 5.2). One test per refusal, each
 * naming its exact reason, so publishing says plainly what is wrong.
 */

type Json = Record<string, unknown>;

const lines = (prefix: string): Json => ({
  'nav.home': `${prefix}Home`,
  'home.title': `${prefix}Welcome`,
  'home.logo': `${prefix}Logo`,
  'home.go': `${prefix}Go`,
  'sealed.update.title': `${prefix}Update`,
  'sealed.update.body': `${prefix}Too old`,
  'sealed.update.button': `${prefix}Update now`,
});

/** A valid version 2 document; each test breaks exactly one thing. */
function base(): Json {
  return {
    schemaVersion: 2,
    navigation: [{ id: 'home', route: 'home', label: 'nav.home' }],
    tokens: {
      'color.background': '#16123A',
      'color.text': '#FFFFFF',
      'color.primary': '#A78BFA',
      'color.onPrimary': '#16123A',
      'size.s': 8,
      'size.m': 16,
      'radius.card': 12,
    },
    switches: { 'rooms.voice': true },
    copy: { en: lines(''), id: lines('id '), th: lines('th '), vi: lines('vi '), zh: lines('zh ') },
    screens: {
      home: {
        compact: {
          id: 'root',
          part: 'column',
          props: { gap: 'size.m', padding: 'size.s', align: 'center' },
          children: [
            { id: 'logo', part: 'image', props: { asset: 'brand.logo', label: 'home.logo' } },
            { id: 'title', part: 'text', props: { copy: 'home.title', style: 'title' } },
            { id: 'version', part: 'text', props: { bind: 'app.version', style: 'caption' } },
            { id: 'go', part: 'button', props: { copy: 'home.go', action: { do: 'openRoute', route: 'home' }, variant: 'primary' } },
            { id: 'gap', part: 'spacer', props: { size: 'size.s' } },
            { id: 'line', part: 'divider' },
            { id: 'items', part: 'list', children: [{ id: 'card', part: 'card', props: { padding: 'size.m' }, children: [] }] },
          ],
        },
      },
    },
  };
}

const errors = (doc: unknown): string[] => {
  const result = validateUiDocument(doc);
  return result.ok ? [] : result.errors;
};

type Layout = { id: string; part?: string; block?: string; props?: Json; options?: Json; children?: Layout[] };
type Doc = Json & { screens: Record<string, Record<string, Layout>>; tokens: Json; copy: Record<string, Json>; navigation: Json[] };

const doc = (): Doc => base() as Doc;
/** What a test changes must be there: each helper fails by name rather than assert it. */
const need = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`the fixture has no ${what}`);
  return value;
};
/** The home screen, to change in place. */
const home = (d: Doc): Record<string, Layout> => need(d.screens.home, 'home screen');
/** The compact layout's root, to change in place. */
const root = (d: Doc): Layout => need(home(d).compact, 'compact layout');
const kids = (node: Layout): Layout[] => need(node.children, `children on ${node.id}`);
const props = (node: Layout): Json => need(node.props, `props on ${node.id}`);
/** The compact layout's child with this id, to change in place. */
const child = (d: Doc, id: string): Layout =>
  need(
    kids(root(d)).find((node) => node.id === id),
    `child ${id}`,
  );

describe('the catalogue', () => {
  it('lists the nine layout parts', () => {
    expect(PARTS).toEqual(['column', 'row', 'card', 'text', 'image', 'button', 'list', 'spacer', 'divider']);
  });

  it('has no native blocks until plan 6.2', () => {
    expect(BLOCKS).toEqual([]);
  });

  it('lists the bindings, actions, routes, assets and required words', () => {
    expect(BINDINGS).toEqual(['app.version']);
    expect(ACTIONS).toEqual(['openRoute', 'openSheet', 'goBack', 'blockAction']);
    expect(SCREEN_ROUTES).toEqual(['home']);
    expect(MENU_ROUTES).toEqual(['home']);
    expect(ASSETS).toEqual(['brand.logo']);
    expect(REQUIRED_COPY).toEqual(['sealed.update.title', 'sealed.update.body', 'sealed.update.button']);
  });
});

describe('the UI document, version 2: screens', () => {
  it('passes a document built from the catalogue', () => {
    expect(errors(base())).toEqual([]);
  });

  it('passes a medium layout with no expanded one', () => {
    const d = doc();
    home(d).medium = { id: 'root', part: 'row', children: [{ id: 'title', part: 'text', props: { copy: 'home.title' } }] };
    expect(errors(d)).toEqual([]);
  });

  it('refuses a part not in the catalogue', () => {
    const d = doc();
    kids(root(d)).push({ id: 'spin', part: 'carousel' });
    expect(errors(d)).toEqual(['screens.home.compact: part carousel is not in the catalogue']);
  });

  it('refuses a block that is not a native block', () => {
    const d = doc();
    kids(root(d)).push({ id: 'talk', block: 'chat' });
    expect(errors(d)).toEqual(['screens.home.compact: block chat is not a native block']);
  });

  it('refuses a copy key English lacks', () => {
    const d = doc();
    props(child(d, 'title')).copy = 'home.nope';
    expect(errors(d)).toEqual(['screens.home.compact: copy key home.nope is missing']);
  });

  it('refuses an image label English lacks', () => {
    const d = doc();
    props(child(d, 'logo')).label = 'home.nope';
    expect(errors(d)).toEqual(['screens.home.compact: copy key home.nope is missing']);
  });

  it('refuses a copy key given as a number', () => {
    const d = doc();
    props(child(d, 'title')).copy = 7;
    expect(errors(d)).toEqual(['screens.home.compact: copy must name a copy key']);
  });

  it('refuses a token the document lacks', () => {
    const d = doc();
    props(root(d)).gap = 'size.huge';
    expect(errors(d)).toEqual(['screens.home.compact: token size.huge is missing']);
  });

  it('refuses a raw colour where a token name is due', () => {
    const d = doc();
    props(root(d)).padding = '#ff0000';
    expect(errors(d)).toEqual(['screens.home.compact: padding must name a token']);
  });

  it('refuses a raw number where a token name is due', () => {
    const d = doc();
    props(root(d)).padding = 12;
    expect(errors(d)).toEqual(['screens.home.compact: padding must name a token']);
  });

  it('refuses a binding not in the catalogue', () => {
    const d = doc();
    props(child(d, 'version')).bind = 'member.password';
    expect(errors(d)).toEqual(['screens.home.compact: binding member.password is not in the catalogue']);
  });

  it('refuses a text with neither copy nor binding', () => {
    const d = doc();
    child(d, 'title').props = { style: 'title' };
    expect(errors(d)).toEqual(['screens.home.compact: text needs copy or bind']);
  });

  it('refuses a text style outside title, body and caption', () => {
    const d = doc();
    props(child(d, 'title')).style = 'shout';
    expect(errors(d)).toEqual(['screens.home.compact: style shout is not one of title, body, caption']);
  });

  it('refuses an image asset the app does not ship', () => {
    const d = doc();
    props(child(d, 'logo')).asset = 'https://example.test/logo.png';
    expect(errors(d)).toEqual(['screens.home.compact: asset https://example.test/logo.png is not shipped in the app']);
  });

  it('refuses an action not in the catalogue', () => {
    const d = doc();
    props(child(d, 'go')).action = { do: 'runScript', route: 'home' };
    expect(errors(d)).toEqual(['screens.home.compact: action runScript is not in the catalogue']);
  });

  it('refuses an action given as text', () => {
    const d = doc();
    props(child(d, 'go')).action = 'home';
    expect(errors(d)).toEqual(['screens.home.compact: action must be an action']);
  });

  it('refuses an openRoute to a route with no screen', () => {
    const d = doc();
    props(child(d, 'go')).action = { do: 'openRoute', route: 'profile' };
    expect(errors(d)).toEqual(['screens.home.compact: route profile has no screen']);
  });

  it('refuses an openSheet to a route with no screen', () => {
    const d = doc();
    props(child(d, 'go')).action = { do: 'openSheet', route: 'settings' };
    expect(errors(d)).toEqual(['screens.home.compact: route settings has no screen']);
  });

  it('refuses an openRoute naming no route', () => {
    const d = doc();
    props(child(d, 'go')).action = { do: 'openRoute' };
    expect(errors(d)).toEqual(['screens.home.compact: action openRoute names no route']);
  });

  it('passes a goBack action', () => {
    const d = doc();
    props(child(d, 'go')).action = { do: 'goBack' };
    expect(errors(d)).toEqual([]);
  });

  it('refuses a prop the part does not take', () => {
    const d = doc();
    props(child(d, 'title')).onPress = 'home';
    expect(errors(d)).toEqual(['screens.home.compact: text takes no prop onPress']);
  });

  it('refuses children on a part that holds none', () => {
    const d = doc();
    child(d, 'title').children = [{ id: 'inner', part: 'divider' }];
    expect(errors(d)).toEqual(['screens.home.compact: text holds no children']);
  });

  it.each([
    ['logo', 'asset', 'image needs asset'],
    ['logo', 'label', 'image needs label'],
    ['go', 'copy', 'button needs copy'],
    ['go', 'action', 'button needs action'],
  ])('refuses a %s without its %s', (id, prop, message) => {
    const d = doc();
    Reflect.deleteProperty(props(child(d, id)), prop);
    expect(errors(d)).toEqual([`screens.home.compact: ${message}`]);
  });

  it('refuses a blockAction on a block that is not a native block', () => {
    const d = doc();
    props(child(d, 'go')).action = { do: 'blockAction', block: 'chat', name: 'send' };
    expect(errors(d)).toEqual(['screens.home.compact: action blockAction block chat is not a native block']);
  });

  it('refuses an align outside start, center and end', () => {
    const d = doc();
    props(root(d)).align = 'middle';
    expect(errors(d)).toEqual(['screens.home.compact: align middle is not one of start, center, end']);
  });

  it('refuses a button variant outside primary and secondary', () => {
    const d = doc();
    props(child(d, 'go')).variant = 'danger';
    expect(errors(d)).toEqual(['screens.home.compact: variant danger is not one of primary, secondary']);
  });

  it('refuses two nodes in one layout sharing an id', () => {
    const d = doc();
    kids(root(d)).push({ id: 'title', part: 'divider' });
    expect(errors(d)).toEqual(['screens.home.compact: id title is used twice']);
  });

  it('finds a refusal deep in the tree', () => {
    const d = doc();
    kids(need(kids(child(d, 'items'))[0], 'card')).push({ id: 'deep', part: 'carousel' });
    expect(errors(d)).toEqual(['screens.home.compact: part carousel is not in the catalogue']);
  });

  it('checks the medium and expanded layouts too', () => {
    const d = doc();
    home(d).expanded = { id: 'root', part: 'carousel' };
    expect(errors(d)).toEqual(['screens.home.expanded: part carousel is not in the catalogue']);
  });

  it('refuses a screen under a route that is not a screen route', () => {
    const d = doc();
    d.screens.profile = { compact: { id: 'root', part: 'column' } };
    expect(errors(d)).toEqual(['screens.profile: profile is not a screen route']);
  });

  it('refuses a screen under a sealed route', () => {
    const d = doc();
    d.screens.update = { compact: { id: 'root', part: 'column' } };
    expect(errors(d)).toEqual(['screens.update: update is a sealed screen, built into the app']);
  });

  it('refuses the sealed update screen in navigation', () => {
    const d = doc();
    d.navigation.push({ id: 'x', route: 'update', label: 'nav.home' });
    expect(errors(d)).toEqual(['navigation x names sealed route update']);
  });

  it('refuses a navigation route with no screen', () => {
    const d = doc();
    delete (d.screens as Record<string, unknown>).home;
    expect(errors(d)).toEqual(['navigation home names route home, which has no screen']);
  });

  it.each(['sealed.update.title', 'sealed.update.body', 'sealed.update.button'])('refuses a document without %s', (key) => {
    const d = doc();
    for (const locale of ['en', 'id', 'th', 'vi', 'zh']) Reflect.deleteProperty(need(d.copy[locale], `copy.${locale}`), key);
    expect(errors(d)).toEqual([`copy.en is missing ${key}, which the sealed update screen needs`]);
  });

  it('refuses a colour token that is not #RRGGBB', () => {
    const d = doc();
    d.tokens['color.primary'] = 'violet';
    expect(errors(d)).toEqual(['tokens: color.primary must be #RRGGBB']);
  });

  it('refuses text on the background under 4.5:1', () => {
    const d = doc();
    d.tokens['color.text'] = '#5A5A7A';
    expect(errors(d)).toEqual(['tokens: color.text on color.background contrast 2.6:1 is under 4.5:1']);
  });

  it('refuses button text on the primary colour under 4.5:1', () => {
    const d = doc();
    d.tokens['color.onPrimary'] = '#FFFFFF';
    expect(errors(d)).toEqual(['tokens: color.onPrimary on color.primary contrast 2.7:1 is under 4.5:1']);
  });

  it('refuses a document missing a colour the contrast check needs', () => {
    const d = doc();
    delete d.tokens['color.onPrimary'];
    expect(errors(d)).toEqual(['tokens: color.onPrimary is missing']);
  });
});

describe('contrastRatio (WCAG 2.2 relative luminance)', () => {
  it('gives black on white 21:1', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBe(21);
  });

  it('gives a colour on itself 1:1', () => {
    expect(contrastRatio('#A78BFA', '#A78BFA')).toBe(1);
  });

  it('gives #767676 on white 4.54:1, the case a wrong luminance curve misses', () => {
    expect(contrastRatio('#767676', '#FFFFFF')).toBeCloseTo(4.54, 2);
  });

  it('gives #0A0A0A on white 19.8:1, through the linear part of the curve for the darkest channels', () => {
    expect(contrastRatio('#0A0A0A', '#FFFFFF')).toBeCloseTo(19.8, 1);
  });

  it('is the same either way round', () => {
    expect(contrastRatio('#FFFFFF', '#16123A')).toBe(contrastRatio('#16123A', '#FFFFFF'));
  });

  it('reads lower-case hex', () => {
    expect(contrastRatio('#ffffff', '#000000')).toBe(21);
  });

  it('refuses anything but #RRGGBB', () => {
    expect(() => contrastRatio('#FFF', '#000000')).toThrow('contrastRatio: #FFF is not #RRGGBB');
  });
});
