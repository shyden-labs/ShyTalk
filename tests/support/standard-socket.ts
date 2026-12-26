/**
 * A socket whose `close` keeps the WebSocket standard's rule (WHATWG WebSockets, the `close()` method, step 1): a code
 * other than 1000 or 3000 to 4999 throws an InvalidAccessError. A peer may still close with any code, so a handler that
 * sends the peer's own code back throws for 1001 (a page leaving), 1005 (no code given), 1006 (the link dropped) and 1011
 * (shyden-labs/ShyTalk#694). Unit tests only: the runtime's own socket keeps the same rule.
 */
export const PEER_CLOSE_CODES = [1000, 1001, 1005, 1006, 1011, 4000] as const;

export class StandardSocket {
  sent: string[] = [];
  closed: [number | undefined, string | undefined][] = [];
  send(message: string): void {
    this.sent.push(message);
  }
  close(code?: number, reason?: string): void {
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
      throw new DOMException(
        `The close code must be either 1000, or between 3000 and 4999. ${String(code)} is neither.`,
        'InvalidAccessError',
      );
    }
    this.closed.push([code, reason]);
  }
}
