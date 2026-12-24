/* PierreFileDiff: thin wrapper over the @pierre/diffs FileDiff renderer
 * (shiki highlighting, unified/split, hunk headers, line numbers).
 * Adapted from rdev/web/ui/components/agent/diff-view.tsx; theme is resolved
 * from the AuroraOps workspace theme (light/dark/system). */
import { useMemo, useSyncExternalStore, type CSSProperties } from 'react';
import { parsePatchFiles, type FileDiffMetadata, type FileDiffOptions } from '@pierre/diffs';
import { FileDiff } from '@pierre/diffs/react';
import { useWorkspace } from '../../../state/workspace';

export type DiffView = 'unified' | 'split';
export type DiffOverflow = 'scroll' | 'wrap';

/* bb DIFF_VIEW_STYLE. */
export const DIFF_VIEW_STYLE = {
  '--diffs-font-size': '12px',
  '--diffs-line-height': '18px',
} as CSSProperties;

/* bb defaultResolvedCodeTheme: the stock pierre theme pair. */
export const DIFF_THEME = {
  dark: 'pierre-dark',
  light: 'pierre-light',
} as const;

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

function subscribeSystemTheme(callback: () => void) {
  const query = window.matchMedia(SYSTEM_DARK_QUERY);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

function systemPrefersDark() {
  return typeof window !== 'undefined' && window.matchMedia(SYSTEM_DARK_QUERY).matches;
}

/* Resolved dark/light for the diff renderer: workspace preference plus the
 * system preference when set to "system". */
export function useThemeType(): 'dark' | 'light' {
  const theme = useWorkspace((s) => s.theme);
  const systemDark = useSyncExternalStore(subscribeSystemTheme, systemPrefersDark, () => false);
  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;
}

/* Renders the FIRST file of a unified patch (rdev fetches diffs per path).
 * Returns null when the patch parses to no file (caller shows its notice). */
export function PierreFileDiff({
  patch,
  view,
  overflow = 'scroll',
}: {
  patch: string;
  view: DiffView;
  overflow?: DiffOverflow;
}) {
  const themeType = useThemeType();
  const fileDiff = useMemo<FileDiffMetadata | null>(() => {
    try {
      return parsePatchFiles(patch)[0]?.files[0] ?? null;
    } catch {
      return null;
    }
  }, [patch]);
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      diffStyle: view,
      overflow,
      disableFileHeader: true,
      themeType,
      theme: DIFF_THEME,
    }),
    [view, overflow, themeType],
  );
  if (fileDiff === null) return null;
  return (
    <div style={DIFF_VIEW_STYLE}>
      <FileDiff fileDiff={fileDiff} options={options} disableWorkerPool />
    </div>
  );
}
