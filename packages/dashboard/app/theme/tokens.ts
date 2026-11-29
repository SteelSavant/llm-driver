import type { ITheme } from '@xterm/xterm';

export const CONSOLE_COLORS = {
  ground: '#08090A',
  panel: '#101314',
  inset: '#050607',
  line: '#23292C',
  lineStrong: '#3A444A',
  lineFaint: '#1A1F22',
  ink: '#ECEFEC',
  mid: '#AAB3AD',
  accent: '#C8FF2E',
  onAccent: '#0A0F00',
  amber: '#FFB020',
  ice: '#7FE3FF',
  fault: '#FF6A4D',
  add: '#9BE86A',
  del: '#FF8E78',
  blue: '#6FA8FF',
  magenta: '#D59BFF',
} as const;

export function terminalTheme(accent: string): ITheme {
  const c = CONSOLE_COLORS;
  return {
    background: c.inset,
    foreground: c.ink,
    cursor: accent,
    cursorAccent: c.inset,
    selectionBackground: c.lineStrong,
    black: c.ground,
    red: c.fault,
    green: c.add,
    yellow: c.amber,
    blue: c.blue,
    magenta: c.magenta,
    cyan: c.ice,
    white: c.mid,
    brightBlack: c.lineStrong,
    brightRed: c.del,
    brightGreen: c.accent,
    brightYellow: c.amber,
    brightBlue: c.blue,
    brightMagenta: c.magenta,
    brightCyan: c.ice,
    brightWhite: c.ink,
  };
}
