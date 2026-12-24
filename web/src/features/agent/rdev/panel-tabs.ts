/* Pure helpers for right-panel tab ordering. Keeping this separate from the
 * React layer makes drag-and-drop behavior testable. */
export function reorderPaths(paths: readonly string[], fromPath: string, toPath: string): string[] {
  if (fromPath === toPath) return paths.slice();
  const from = paths.indexOf(fromPath);
  const to = paths.indexOf(toPath);
  if (from < 0 || to < 0) return paths.slice();
  const next = paths.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function removePath(paths: readonly string[], path: string): { tabs: string[]; removedIndex: number } {
  const removedIndex = paths.indexOf(path);
  return { tabs: paths.filter((p) => p !== path), removedIndex };
}
