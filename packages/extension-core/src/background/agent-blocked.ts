/**
 * What kept an agent from a page:
 * - `otherExtension`: another extension's frame on the page, which the extension couldn't remove
 * - `pageNotAllowed`: a page agents can't use (a browser page, an incognito or discarded tab)
 * - `attachFailed`: the debugger couldn't attach for any other reason
 * - `inputTimeout`: Chrome didn't take the input in time
 */
export type AgentBlockedReason =
  | "otherExtension"
  | "pageNotAllowed"
  | "attachFailed"
  | "inputTimeout";

/** An error for the model with why the agent was blocked, which browser control reports as `agent blocked` */
export class AgentBlockedError extends Error {
  readonly reason: AgentBlockedReason;

  constructor(reason: AgentBlockedReason, message: string) {
    super(message);
    this.reason = reason;
  }
}
