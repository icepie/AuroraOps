/* RDev theme-aware xterm colors (CSS vars -> sRGB via probe + canvas so oklch/color-mix work in xterm.js). */
import type { ITheme } from '@xterm/xterm';

let colorProbe: HTMLSpanElement | null = null;
let colorContext: CanvasRenderingContext2D | null = null;

function resolveColor(value: string, fallback: string): string {
  if (!value || typeof document === 'undefined') return fallback;
  if (!colorProbe) {
    colorProbe = document.createElement('span');
    colorProbe.style.display = 'none';
    document.body.appendChild(colorProbe);
  }
  colorProbe.style.color = '';
  colorProbe.style.color = value;
  if (!colorProbe.style.color) return fallback;
  const computed = getComputedStyle(colorProbe).color;
  try {
    colorContext ??= document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    });
    if (!colorContext) return computed || fallback;
    colorContext.clearRect(0, 0, 1, 1);
    colorContext.fillStyle = computed;
    colorContext.fillRect(0, 0, 1, 1);
    const [red, green, blue, alpha] = colorContext.getImageData(0, 0, 1, 1).data;
    if (alpha === 0) return fallback;
    return `rgba(${red}, ${green}, ${blue}, ${alpha / 255})`;
  } catch {
    return computed || fallback;
  }
}

function cssVar(name: string): string {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function readTerminalFontFamily(): string {
  return (
    cssVar('--font-terminal') ||
    '"JetBrainsMono Nerd Font Mono", "MesloLGS NF", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace'
  );
}

export function readXtermTheme(): ITheme {
  const background = resolveColor(cssVar('--sidebar'), '#f9f9f9');
  const foreground = resolveColor(cssVar('--foreground'), '#2b2b2b');
  const selection = resolveColor(cssVar('--muted'), 'rgba(128,128,128,0.25)');
  const ansi = (i: number, fallback: string) => resolveColor(cssVar(`--ansi-${i}`), fallback);
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    selectionBackground: selection,
    selectionInactiveBackground: selection,
    black: ansi(0, '#000000'),
    red: ansi(1, '#a11616'),
    green: ansi(2, '#13704a'),
    yellow: ansi(3, '#7f6a00'),
    blue: ansi(4, '#1f5ca6'),
    magenta: ansi(5, '#8a2f8a'),
    cyan: ansi(6, '#0b6f88'),
    white: ansi(7, '#3d3d3d'),
    brightBlack: ansi(8, '#585858'),
    brightRed: ansi(9, '#d32f2f'),
    brightGreen: ansi(10, '#197c52'),
    brightYellow: ansi(11, '#a35f00'),
    brightBlue: ansi(12, '#2666b0'),
    brightMagenta: ansi(13, '#9b349b'),
    brightCyan: ansi(14, '#0f7798'),
    brightWhite: ansi(15, '#1f1f1f'),
  };
}
