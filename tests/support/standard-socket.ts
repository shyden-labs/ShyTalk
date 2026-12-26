/**
 * A socket whose `close` keeps the Workers runtime's rule (Cloudflare Workers, WebSockets, `close()`): a code from 1000 to
 * 4999, except 1004, 1005, 1006 and 1015, or no code at all; anything else throws an InvalidAccessError. A peer may close
 * with any code, so a handler that sends the peer's own code back throws for 1005 (no code given), 1006 (the link
 * dropped) and the other reserved codes (shyden-labs/ShyTalk#694). Unit tests only: the runtime's socket keeps the rule.
 */
export const PEER_CLOSE_CODES = [999, 1000, 1001, 1004, 1005, 1006, 1011, 1015, 4000, 5000] as const;

/** The codes the runtime refuses to send in a Close frame. */
export const RESERVED_CLOSE_CODES: readonly number[] = [1004, 1005, 1006, 1015];

/** Whether the runtime lets a socket send `code` in a Close frame. */
export const sendable = (code: number): boolean => code >= 1000 && code <= 4999 && !RESERVED_CLOSE_CODES.includes(code);

export class StandardSocket {
  sent: string[] = [];
  closed: [number | undefined, string | undefined][] = [];
  send(message: string): void {
    this.sent.push(message);
  }
  close(code?: number, reason?: string): void {
    if (code === undefined ? reason !== undefined : !sendable(code)) {
      throw new DOMException(`The close code ${String(code)} may not be sent.`, 'InvalidAccessError');
    }
    this.closed.push([code, reason]);
  }
}
