import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Vuetify stores theme colours and --v-border-color as "r, g, b" triplets.
// Used bare as a colour they make the whole declaration invalid, so a border silently disappears.
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : sources(full);
    return /\.(vue|css)$/.test(name) ? [full] : [];
  });
}

describe('Vuetify colour variables', () => {
  it('are always wrapped in rgb() or rgba() inside style blocks and stylesheets', () => {
    const appDir = join(__dirname, '..', '..');
    const offenders: string[] = [];
    for (const file of sources(appDir)) {
      const text = readFileSync(file, 'utf8');
      const css = file.endsWith('.css') ? text : (text.match(/<style[\s\S]*?<\/style>/g) ?? []).join('\n');
      for (const line of css.split('\n')) {
        // Allowed positions: directly inside rgb()/rgba() or as a fallback argument after a comma.
        if (/(^|[^(,\s]|[^,]\s)var\(--v-(theme-[a-z-]+|border-color)\b/.test(line)) {
          offenders.push(`${file}: ${line.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
