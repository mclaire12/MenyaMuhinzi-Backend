/**
 * Prisma's generated client imports use `.js` extensions. With `module: nodenext`,
 * TypeScript on Linux can emit `require("./foo.ts")` in dist, which Node cannot load.
 * Normalize those requires to `.js` after `tsc`.
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'dist', 'generated', 'prisma');
if (!fs.existsSync(root)) process.exit(0);

const pattern = /require\((['"])([^'"]+)\.ts\1\)/g;

function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      walk(file);
      continue;
    }
    if (!name.endsWith('.js')) continue;
    const source = fs.readFileSync(file, 'utf8');
    const fixed = source.replace(pattern, 'require($1$2.js$1)');
    if (fixed !== source) fs.writeFileSync(file, fixed);
  }
}

walk(root);