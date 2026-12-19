// Writes public/privacypolicy.html from docs/PRIVACY.md.
//   npx tsx scripts/privacy-html.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { privacyHtml } from '../src/lib/privacyHtml';

writeFileSync('public/privacypolicy.html', privacyHtml(readFileSync('docs/PRIVACY.md', 'utf8')));
console.log('Wrote public/privacypolicy.html');
