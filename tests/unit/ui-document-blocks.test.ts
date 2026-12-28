import { describe, it, expect, vi } from 'vitest';
import { validateUiDocument } from '../../packages/ui-document/index.ts';

/**
 * Native blocks (plan 6.1 Task 2, shyden-labs/ShyTalk#432): `BLOCKS` is empty
 * until plan 6.2, so the catalogue is stood in here with one block, to show a
 * listed block passes, with its options, beside the parts.
 */
vi.mock('../../packages/ui-document/catalogue.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../packages/ui-document/catalogue.ts')>()),
  BLOCKS: ['consentNotice'],
}));

const words = {
  'nav.home': 'Home',
  'sealed.update.title': 'Update',
  'sealed.update.body': 'Too old',
  'sealed.update.button': 'Update now',
};

const withNode = (node: unknown): unknown => ({
  schemaVersion: 2,
  navigation: [{ id: 'home', route: 'home', label: 'nav.home' }],
  tokens: { 'color.background': '#16123A', 'color.text': '#FFFFFF', 'color.primary': '#A78BFA', 'color.onPrimary': '#16123A' },
  switches: {},
  copy: { en: words, id: words, th: words, vi: words, zh: words },
  screens: { home: { compact: { id: 'root', part: 'column', children: [node] } } },
});

const errors = (doc: unknown): string[] => {
  const result = validateUiDocument(doc);
  return result.ok ? [] : result.errors;
};

describe('the UI document: native blocks', () => {
  it('passes a listed block with its options', () => {
    expect(errors(withNode({ id: 'consent', block: 'consentNotice', options: { compact: true, purpose: 'service' } }))).toEqual([]);
  });

  it('passes a listed block with no options', () => {
    expect(errors(withNode({ id: 'consent', block: 'consentNotice' }))).toEqual([]);
  });

  it('still refuses a block the catalogue does not list', () => {
    expect(errors(withNode({ id: 'talk', block: 'chat' }))).toEqual(['screens.home.compact: block chat is not a native block']);
  });

  it('passes a button running an action of a listed block', () => {
    const button = {
      id: 'agree',
      part: 'button',
      props: { copy: 'nav.home', action: { do: 'blockAction', block: 'consentNotice', name: 'agree' } },
    };
    expect(errors(withNode(button))).toEqual([]);
  });

  it('refuses a block action naming no action', () => {
    const button = { id: 'agree', part: 'button', props: { copy: 'nav.home', action: { do: 'blockAction', block: 'consentNotice' } } };
    expect(errors(withNode(button))).toEqual(['screens.home.compact: action blockAction names no action']);
  });

  it('refuses a block holding children', () => {
    const block = { id: 'consent', block: 'consentNotice', children: [{ id: 'line', part: 'divider' }] };
    expect(errors(withNode(block))).toEqual(['screens.home.compact: block consentNotice holds no children']);
  });

  it('refuses a block given props', () => {
    expect(errors(withNode({ id: 'consent', block: 'consentNotice', props: { gap: 'size.s' } }))).toEqual([
      'screens.home.compact: block consentNotice takes no props, only options',
    ]);
  });

  it('refuses a part given options', () => {
    expect(errors(withNode({ id: 'line', part: 'divider', options: { thick: true } }))).toEqual([
      'screens.home.compact: divider takes no options, only props',
    ]);
  });

  it('refuses a node that is both a part and a block', () => {
    expect(errors(withNode({ id: 'both', part: 'text', block: 'consentNotice' }))).toEqual([
      'screens.home.compact: node both is both a part and a block',
    ]);
  });

  it('refuses a node that is neither a part nor a block', () => {
    expect(errors(withNode({ id: 'none' }))).toEqual(['screens.home.compact: node none is neither a part nor a block']);
  });
});
