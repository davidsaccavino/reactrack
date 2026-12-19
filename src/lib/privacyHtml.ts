// Turns docs/PRIVACY.md into the page public/privacypolicy.html. Health
// Connect opens that page (inside the app, offline) when someone taps "Privacy
// policy" on its permission screen. Handles only what the policy uses:
// headings, paragraphs, bullet lists, bold, italics and links.
// Regenerate with: npx tsx scripts/privacy-html.ts (a test checks it's current).

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(s: string): string {
  return esc(s)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])_([^_]+)_(?=[\s.,)]|$)/g, '$1<i>$2</i>');
}

export function privacyHtml(md: string): string {
  const out: string[] = [];
  let para: string[] = [];
  let item: string[] | null = null;
  let inList = false;
  const flushPara = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const flushItem = () => { if (item) out.push(`<li>${inline(item.join(' '))}</li>`); item = null; };
  const closeList = () => { flushItem(); if (inList) out.push('</ul>'); inList = false; };
  let title = 'Privacy policy';
  for (const raw of md.split('\n')) {
    const line = raw.trimEnd();
    const h = /^(#{1,3}) (.*)$/.exec(line);
    if (h) {
      flushPara(); closeList();
      if (h[1].length === 1) title = h[2];
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    } else if (/^- /.test(line)) {
      flushPara(); flushItem();
      if (!inList) { out.push('<ul>'); inList = true; }
      item = [line.slice(2)];
    } else if (line === '') {
      flushPara(); closeList();
    } else if (item && /^\s+/.test(raw)) {
      item.push(line.trim());
    } else {
      closeList();
      para.push(line.trim());
    }
  }
  flushPara(); closeList();
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; margin: 0 auto; padding: 16px 20px 40px; max-width: 42em; color: #1d1b29; background: #fff; }
h1 { font-size: 1.5em; } h2 { font-size: 1.15em; margin-top: 1.6em; }
a { color: #5b4bd6; }
@media (prefers-color-scheme: dark) { body { color: #e8e6f3; background: #14121c; } a { color: #b3a8ff; } }
</style>
</head>
<body>
<!-- Generated from docs/PRIVACY.md by scripts/privacy-html.ts. Edit that file instead. -->
${out.join('\n')}
</body>
</html>
`;
}
