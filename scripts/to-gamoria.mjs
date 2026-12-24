// Copies the web build into a Gamoria checkout as public/games/kiteverse/.
// Usage: npm run build:gamoria -- ../gamoria
import { cpSync, existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '../gamoria');
if (!existsSync(resolve(root, 'public/js/games.js'))) {
  console.error(`Not a Gamoria checkout: ${root}`);
  process.exit(1);
}
const dst = resolve(root, 'public/games/kiteverse');
rmSync(dst, { recursive: true, force: true });
cpSync(resolve('dist'), dst, { recursive: true });
console.log(`KiteVerse copied to ${dst}`);
