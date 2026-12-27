/* global customElements, document -- the browser's, which ESLint's JavaScript rules do not know */
// Stands in for another product's embedded form, such as ShyDesk's <shydesk-support>: it draws its form in a shadow
// root, then the real Turnstile widget in the light DOM with Cloudflare's always-pass test site key
// (developers.cloudflare.com/turnstile/troubleshooting/testing/), which fills cf-turnstile-response once it answers.
const TEST_SITE_KEY = '1x00000000000000000000AA';

/** @typedef {{ render(holder: HTMLElement, options: { sitekey: string }): string | undefined }} Turnstile */
const page = /** @type {typeof globalThis & { onSmokeTurnstile?: () => void, turnstile?: Turnstile }} */ (globalThis);

customElements.define(
  'smoke-form',
  class extends HTMLElement {
    connectedCallback() {
      const shadow = this.attachShadow({ mode: 'open' });
      const form = document.createElement('form');
      form.append(document.createElement('slot'));
      shadow.append(form);
      const holder = document.createElement('div');
      this.append(holder);
      page.onSmokeTurnstile = () => {
        page.turnstile?.render(holder, { sitekey: TEST_SITE_KEY });
      };
      const api = document.createElement('script');
      api.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onSmokeTurnstile';
      document.head.append(api);
    }
  },
);
