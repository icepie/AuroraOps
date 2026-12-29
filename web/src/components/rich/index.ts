/* Shared rich-content & file-preview components (import directly or from this barrel; not re-exported from components/ui to preserve lazy chunking). */
export { SyntaxCode } from './syntax-code';
export { CodeBlock } from './code-block';
export { Markdown } from './markdown';
export * from './diff-view';
export { DisclosureBody } from './disclosure-body';
export { ImagePreview } from './image-preview';
export { CsvPreview } from './csv-preview';
export { DocumentFilePreview } from './document-file-preview';
export { HtmlFilePreview } from './html-file-preview';
export { VideoFilePreview } from './video-file-preview';
export { FilePreviewHeader } from './file-preview-header';
export { resolveFileIconName } from './file-visuals';
export {
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  needsAttachmentRaster,
  rasterizeAttachment,
} from './attachment-raster';
export {
  cn,
  copyText,
  defaultRichT,
  highlightMarkdownCode,
  renderAnsiOutput,
  type RichTranslator,
  type Translator,
} from './utils';
