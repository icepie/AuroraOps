/* Deep link to a persisted message: /ops/agent?thread=<id>&message=<id>.
 * The page selects the thread and scrolls the anchored message into view. */
export function agentMessageUrl(threadId: number, messageId: string | number): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost';
  const url = new URL('/ops/agent', origin);
  url.searchParams.set('thread', String(threadId));
  url.searchParams.set('message', String(messageId));
  return url.toString();
}
