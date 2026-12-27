/**
 * The app's UI document: menus, colours, sizes, switches, words and screens,
 * sent by the server (plan 4 Task 5, shyden-labs/ShyTalk#78; screens from plan
 * 6.1 Task 2, shyden-labs/ShyTalk#432; live-app design D6, app-shell design
 * 5.2). `validateUiDocument` is the only way a document is accepted for
 * publishing.
 */
import * as v from 'valibot';
import { ACTIONS, ASSETS, BINDINGS, BLOCKS, MENU_ROUTES, PARTS, REQUIRED_COPY, SCREEN_ROUTES, type Part } from './catalogue.ts';
import { contrastRatio, isHexColour } from './contrast.ts';

export { MENU_ROUTES } from './catalogue.ts';

export const LOCALES = ['en', 'id', 'th', 'vi', 'zh'] as const;
export type Locale = (typeof LOCALES)[number];

/**
 * Screens the server alone opens (ban and suspension, update to continue,
 * App-Lock, cohort segregation, unsafe device, account deletion): built into
 * the app, never a menu route or a document's screen, held apart by a test,
 * and named in the refusal when a document tries one.
 */
export const SEALED_ROUTES: readonly string[] = ['ban', 'suspension', 'update', 'app-lock', 'cohort', 'unsafe-device', 'delete-account'];

/** What a button does: a value from `ACTIONS`, checked by `actionErrors`. */
export type Action =
  { do: 'openRoute' | 'openSheet'; route: string } | { do: 'goBack' } | { do: 'blockAction'; block: string; name: string };
export type PartNode = { id: string; part: Part; props?: Record<string, string | number | boolean | Action>; children?: Node[] };
export type BlockNode = { id: string; block: string; options?: Record<string, string | boolean> };
export type Node = PartNode | BlockNode;
/** A screen's layouts by window width; `compact` is the one every screen has. */
export type Screen = { compact: Node; medium?: Node; expanded?: Node };

const Text = v.pipe(v.string(), v.minLength(1));
const Lines = v.record(Text, Text);
const NavItem = v.strictObject({
  id: Text,
  route: Text,
  /** A copy key, so every menu label is translated. */
  label: Text,
});
// Names and values are read loosely here and checked against the catalogue by `screenErrors`, so a refusal names its reason.
const Prop = v.union([v.string(), v.number(), v.boolean(), v.record(v.string(), v.unknown())]);
/** A node as sent: one shape, so `layoutErrors` names what is wrong (a part and a block at once, or neither). */
type RawNode = {
  id: string;
  part?: string;
  block?: string;
  props?: Record<string, unknown>;
  options?: Record<string, string | boolean>;
  children?: RawNode[];
};
const NodeSchema: v.GenericSchema<unknown, RawNode> = v.lazy(() =>
  v.strictObject({
    id: Text,
    part: v.optional(Text),
    block: v.optional(Text),
    props: v.optional(v.record(Text, Prop)),
    options: v.optional(v.record(Text, v.union([v.string(), v.boolean()]))),
    children: v.optional(v.array(NodeSchema)),
  }),
) as v.GenericSchema<unknown, RawNode>;
const ScreenSchema = v.strictObject({ compact: NodeSchema, medium: v.optional(NodeSchema), expanded: v.optional(NodeSchema) });
const Schema = v.strictObject({
  schemaVersion: v.literal(2),
  navigation: v.array(NavItem),
  tokens: v.record(Text, v.union([v.string(), v.number()])),
  switches: v.record(Text, v.boolean()),
  copy: v.strictObject({ en: Lines, id: Lines, th: Lines, vi: Lines, zh: Lines }),
  screens: v.record(Text, ScreenSchema),
});
export type UiDocument = Omit<v.InferOutput<typeof Schema>, 'screens'> & { screens: Record<string, Screen> };

/** Version 1 is refused, not converted: no released app reads it (shyden-labs/ShyTalk#432 AC3; Shyden 2026-12-27). */
const isVersion1 = (input: unknown): boolean =>
  typeof input === 'object' && input !== null && (input as { schemaVersion?: unknown }).schemaVersion === 1;

export function validateUiDocument(input: unknown): { ok: true; doc: UiDocument } | { ok: false; errors: string[] } {
  if (isVersion1(input)) return { ok: false, errors: ['schemaVersion 1 is no longer read: publish a version 2 document'] };
  const parsed = v.safeParse(Schema, input);
  if (!parsed.success) return { ok: false, errors: parsed.issues.map((issue) => `${v.getDotPath(issue) ?? '(root)'}: ${issue.message}`) };
  const doc = parsed.output as UiDocument;
  const errors = [...copyErrors(doc), ...navigationErrors(doc), ...requiredCopyErrors(doc), ...tokenErrors(doc), ...screenErrors(doc)];
  return errors.length ? { ok: false, errors } : { ok: true, doc };
}

/** Each language's copy lists exactly English's keys. */
function copyErrors(doc: UiDocument): string[] {
  const errors: string[] = [];
  const english = Object.keys(doc.copy.en);
  for (const locale of LOCALES) {
    for (const key of english) if (!Object.hasOwn(doc.copy[locale], key)) errors.push(`copy.${locale} is missing ${key}`);
    for (const key of Object.keys(doc.copy[locale]))
      if (!english.includes(key)) errors.push(`copy.${locale} has ${key}, which English lacks`);
  }
  return errors;
}

/** Each menu item is listed once, names a menu route that is not sealed and has a screen, and labels itself with a copy key. */
function navigationErrors(doc: UiDocument): string[] {
  const errors: string[] = [];
  const english = Object.keys(doc.copy.en);
  const ids = new Set<string>();
  for (const item of doc.navigation) {
    if (ids.has(item.id)) errors.push(`navigation ${item.id} is listed twice`);
    ids.add(item.id);
    if (SEALED_ROUTES.includes(item.route)) errors.push(`navigation ${item.id} names sealed route ${item.route}`);
    else if (!MENU_ROUTES.includes(item.route)) errors.push(`navigation ${item.id} names route ${item.route}, which is not a menu route`);
    else if (!Object.hasOwn(doc.screens, item.route)) errors.push(`navigation ${item.id} names route ${item.route}, which has no screen`);
    if (!english.includes(item.label)) errors.push(`navigation ${item.id} label ${item.label} is not a copy key`);
  }
  return errors;
}

/** The sealed update screen is built into the app, but its words come from the document. */
const requiredCopyErrors = (doc: UiDocument): string[] =>
  REQUIRED_COPY.filter((key) => !Object.hasOwn(doc.copy.en, key)).map(
    (key) => `copy.en is missing ${key}, which the sealed update screen needs`,
  );

/** Text and its background, and button text and its button, each at least 4.5:1 (WCAG 2.2 1.4.3). */
const CONTRAST_PAIRS = [
  ['color.text', 'color.background'],
  ['color.onPrimary', 'color.primary'],
] as const;
const MIN_CONTRAST = 4.5;

/** Every colour is `#RRGGBB`, and the colours read against each other clearly. */
function tokenErrors(doc: UiDocument): string[] {
  const errors = Object.entries(doc.tokens)
    .filter(([name, value]) => name.startsWith('color.') && !isHexColour(value))
    .map(([name]) => `tokens: ${name} must be #RRGGBB`);
  for (const [foreground, background] of CONTRAST_PAIRS) {
    const missing = [foreground, background].filter((name) => !Object.hasOwn(doc.tokens, name));
    errors.push(...missing.map((name) => `tokens: ${name} is missing`));
    const [front, back] = [doc.tokens[foreground], doc.tokens[background]];
    if (!isHexColour(front) || !isHexColour(back)) continue;
    const ratio = contrastRatio(front, back);
    // Rounded down, so a ratio just under the line never reads as reaching it.
    if (ratio < MIN_CONTRAST)
      errors.push(
        `tokens: ${foreground} on ${background} contrast ${(Math.floor(ratio * 10) / 10).toFixed(1)}:1 is under ${String(MIN_CONTRAST)}:1`,
      );
  }
  return errors;
}

/** What a prop of a part takes. */
type PropRule = 'token' | 'copy' | 'bind' | 'action' | 'asset' | readonly string[];
interface PartRule {
  props: Record<string, PropRule>;
  /** Props the part cannot go without; `copy|bind` means either. */
  needs: readonly string[];
  children: boolean;
}
const ALIGN = ['start', 'center', 'end'] as const;
const BOX: PartRule = { props: { gap: 'token', padding: 'token', align: ALIGN }, needs: [], children: true };
const RULES: Record<Part, PartRule> = {
  column: BOX,
  row: BOX,
  card: BOX,
  text: { props: { copy: 'copy', bind: 'bind', style: ['title', 'body', 'caption'] }, needs: ['copy|bind'], children: false },
  image: { props: { asset: 'asset', label: 'copy' }, needs: ['asset', 'label'], children: false },
  button: { props: { copy: 'copy', action: 'action', variant: ['primary', 'secondary'] }, needs: ['copy', 'action'], children: false },
  list: { props: {}, needs: [], children: true },
  spacer: { props: { size: 'token' }, needs: [], children: false },
  divider: { props: {}, needs: [], children: false },
};

const TOKEN_NAME = /^[a-z]+\.[A-Za-z]+$/;
const isPart = (name: string): name is Part => (PARTS as readonly string[]).includes(name);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Each screen is under a screen route, and every layout of it is built from the catalogue. */
function screenErrors(doc: UiDocument): string[] {
  return Object.entries(doc.screens).flatMap(([route, screen]) => {
    if (SEALED_ROUTES.includes(route)) return [`screens.${route}: ${route} is a sealed screen, built into the app`];
    if (!SCREEN_ROUTES.includes(route)) return [`screens.${route}: ${route} is not a screen route`];
    return (['compact', 'medium', 'expanded'] as const).flatMap((width) => {
      const layout = screen[width];
      return layout === undefined ? [] : layoutErrors(doc, layout).map((error) => `screens.${route}.${width}: ${error}`);
    });
  });
}

/** One walk over a layout's tree: each node's id once, each node from the catalogue. */
function layoutErrors(doc: UiDocument, layout: RawNode): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  const visit = (node: RawNode): void => {
    if (ids.has(node.id)) errors.push(`id ${node.id} is used twice`);
    ids.add(node.id);
    if (node.part !== undefined && node.block !== undefined) errors.push(`node ${node.id} is both a part and a block`);
    else if (node.block !== undefined) errors.push(...blockErrors(node.block, node));
    else if (node.part === undefined) errors.push(`node ${node.id} is neither a part nor a block`);
    else if (!isPart(node.part)) errors.push(`part ${node.part} is not in the catalogue`);
    else {
      errors.push(...partErrors(doc, node.part, node));
      node.children?.forEach(visit);
    }
  };
  visit(layout);
  return errors;
}

/** A native block from the catalogue, placed with its options alone. */
function blockErrors(block: string, node: RawNode): string[] {
  if (!BLOCKS.includes(block)) return [`block ${block} is not a native block`];
  return [
    ...(node.props === undefined ? [] : [`block ${block} takes no props, only options`]),
    ...(node.children === undefined ? [] : [`block ${block} holds no children`]),
  ];
}

/** A part takes only its own props, each naming what the catalogue and the document hold. */
function partErrors(doc: UiDocument, part: Part, node: RawNode): string[] {
  const rule = RULES[part];
  const props: Record<string, unknown> = node.props ?? {};
  const errors = Object.entries(props).flatMap(([name, value]) => {
    const kind = rule.props[name];
    return kind === undefined ? [`${part} takes no prop ${name}`] : propErrors(doc, name, kind, value);
  });
  for (const need of rule.needs) {
    const either = need.split('|');
    if (!either.some((name) => Object.hasOwn(props, name))) errors.push(`${part} needs ${either.join(' or ')}`);
  }
  if (node.options !== undefined) errors.push(`${part} takes no options, only props`);
  if (!rule.children && node.children !== undefined) errors.push(`${part} holds no children`);
  return errors;
}

function propErrors(doc: UiDocument, name: string, kind: PropRule, value: unknown): string[] {
  if (typeof kind !== 'string') return kind.includes(value as string) ? [] : [`${name} ${String(value)} is not one of ${kind.join(', ')}`];
  switch (kind) {
    case 'token':
      if (typeof value !== 'string' || !TOKEN_NAME.test(value)) return [`${name} must name a token`];
      return Object.hasOwn(doc.tokens, value) ? [] : [`token ${value} is missing`];
    case 'copy':
      if (typeof value !== 'string') return [`${name} must name a copy key`];
      return Object.hasOwn(doc.copy.en, value) ? [] : [`copy key ${value} is missing`];
    case 'bind':
      return (BINDINGS as readonly unknown[]).includes(value) ? [] : [`binding ${String(value)} is not in the catalogue`];
    case 'asset':
      return (ASSETS as readonly unknown[]).includes(value) ? [] : [`asset ${String(value)} is not shipped in the app`];
    case 'action':
      return actionErrors(doc, value);
  }
}

/** An action from the closed list, naming a route with a screen or a native block's action. */
function actionErrors(doc: UiDocument, value: unknown): string[] {
  if (!isRecord(value)) return ['action must be an action'];
  const what = value.do;
  if (!(ACTIONS as readonly unknown[]).includes(what)) return [`action ${String(what)} is not in the catalogue`];
  if (what === 'openRoute' || what === 'openSheet') {
    if (typeof value.route !== 'string') return [`action ${what} names no route`];
    return Object.hasOwn(doc.screens, value.route) ? [] : [`route ${value.route} has no screen`];
  }
  if (what === 'blockAction') {
    if (typeof value.block !== 'string' || !BLOCKS.includes(value.block))
      return [`action blockAction block ${String(value.block)} is not a native block`];
    if (typeof value.name !== 'string') return ['action blockAction names no action'];
  }
  return [];
}
