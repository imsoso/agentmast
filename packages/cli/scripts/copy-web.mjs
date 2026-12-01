import { cpSync, existsSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../../web/dist');
const dest = resolve(here, '../dist/web');

if (!existsSync(src)) {
  console.warn('[copy-web] packages/web/dist not found — run `npm run build -w @agentdeck/web` first');
  process.exit(0);
}
rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log('[copy-web] copied web assets ->', dest);
