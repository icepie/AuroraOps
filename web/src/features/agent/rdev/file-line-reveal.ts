/* Reveal a line inside the file preview scroll container by centering the row
 * carrying `[data-line="N"]`. Adapted from rdev's file-line-reveal.ts; only
 * the real preview container scrolls (never the outer conversation/dialog). */
export function revealFileLine(container: HTMLElement, line: number): boolean {
  if (!Number.isInteger(line) || line < 1 || container.clientHeight === 0) return false;
  const row = container.querySelector<HTMLElement>(`[data-line="${line}"]`);
  if (!row) return false;
  const bounds = row.getBoundingClientRect();
  if (bounds.height === 0 && bounds.width === 0) return false;
  container.scrollTop = Math.max(
    0,
    container.scrollTop +
      bounds.top -
      container.getBoundingClientRect().top -
      container.clientTop -
      Math.max(0, (container.clientHeight - bounds.height) / 2),
  );
  return true;
}

export function lineCountOf(text: string): number {
  if (!text) return 0;
  return text.split('\n').length;
}
