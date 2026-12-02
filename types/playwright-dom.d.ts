// Playwright's own types (the end-to-end suite's browser, shyden-labs/repo-template#243) name these DOM
// types for code that runs inside a page. No script here runs in a page, and the DOM lib clashes
// with node's types, so each is declared as an opaque object; skipLibCheck stays off.
type Node = object;
type HTMLElement = object;
type SVGElement = object;
type HTMLElementTagNameMap = Record<string, never>;
