/* HTML file preview in a sandboxed iframe. Adapted from rdev's
 * html-file-preview.tsx: remote HTML must not inherit the app origin or
 * reach its APIs, so the document is wrapped with a restrictive CSP and the
 * frame runs in an opaque origin (sandbox without allow-same-origin). */
import { useMemo } from 'react';

export function htmlPreviewDocument(content: string): string {
  // The policy must come before any authored resources.
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">${content}`;
}

export function HtmlFilePreview({ content, name }: { content: string; name: string }) {
  const doc = useMemo(() => htmlPreviewDocument(content), [content]);
  return (
    <iframe
      title={name}
      srcDoc={doc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="h-full min-h-[320px] w-full border-0 bg-white"
    />
  );
}
