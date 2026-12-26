/**
 * The closed catalogue a UI document's screens are built from (plan 6.1
 * Task 2, shyden-labs/ShyTalk#432; app-shell design 5.2). Each list here is
 * reviewed code: a document may only name what is listed, so the server can
 * rearrange and reword screens but never invent a part, a behaviour or a
 * route.
 */

/** The layout parts. */
export const PARTS = ['column', 'row', 'card', 'text', 'image', 'button', 'list', 'spacer', 'divider'] as const;
export type Part = (typeof PARTS)[number];

/** Native blocks: whole native features placed as one node. Plan 6.2 adds `consentNotice` and the rest. */
export const BLOCKS: readonly string[] = [];

/** Data a `text` part may show, filled in by the app. */
export const BINDINGS = ['app.version'] as const;
export type Binding = (typeof BINDINGS)[number];

/** What a button may do. */
export const ACTIONS = ['openRoute', 'openSheet', 'goBack', 'blockAction'] as const;

/** Routes a document may arrange a screen for. */
export const SCREEN_ROUTES: readonly string[] = ['home'];

/** Routes a menu may link to; `rooms` returns with plan 7. */
export const MENU_ROUTES: readonly string[] = ['home'];

/** Images an `image` part may name, shipped in the app. */
export const ASSETS = ['brand.logo'] as const;

/** The sealed update screen's words, which every document must carry. */
export const REQUIRED_COPY = ['sealed.update.title', 'sealed.update.body', 'sealed.update.button'] as const;
