// Simple drawings of the seven stool types, after the chart clinicians use
// (1 hardest, 7 watery). Drawn in the text color, so they follow the theme and
// a selected row, and hidden from screen readers: the words beside each one
// say the same thing.
import type { StoolForm } from '../types';

// Type 6: a fluffy blob with a ragged edge, made from points around an ellipse.
const RAGGED = Array.from({ length: 26 }, (_, i) => {
  const a = (i / 26) * 2 * Math.PI, r = i % 2 ? 0.72 : 1;
  return `${(30 + 24 * r * Math.cos(a)).toFixed(1)},${(12 + 8.5 * r * Math.sin(a)).toFixed(1)}`;
}).join(' ');

const FILL = { fill: 'currentColor', fillOpacity: 0.3, stroke: 'currentColor', strokeWidth: 1.6 } as const;

export default function StoolPicture({ form, width = 60 }: { form: StoolForm; width?: number }) {
  return (
    <svg className="stool-pic" viewBox="0 0 60 24" width={width} height={(width * 24) / 60} aria-hidden="true" focusable="false"
      strokeLinecap="round" strokeLinejoin="round">
      {form === 1 && <g {...FILL}>
        <circle cx="8" cy="12" r="4" /><circle cx="19" cy="9" r="3.5" /><circle cx="29.5" cy="14" r="4" />
        <circle cx="40.5" cy="10" r="3.5" /><circle cx="51" cy="13" r="4" />
      </g>}
      {form === 2 && <path {...FILL} d="M6 13 A5 5 0 0 1 14 8 A5 5 0 0 1 23 7 A5 5 0 0 1 32 7 A5 5 0 0 1 41 7 A5 5 0 0 1 50 8
        A5 5 0 0 1 54 14 A5 5 0 0 1 47 18 A5 5 0 0 1 38 18 A5 5 0 0 1 29 18 A5 5 0 0 1 20 18 A5 5 0 0 1 11 18 A5 5 0 0 1 6 13 Z" />}
      {form === 3 && <g>
        <rect {...FILL} x="5" y="6" width="50" height="12" rx="6" />
        <path d="M14 6 l2 4 M24 6 l-1.5 4 M34 6 l2 3.5 M44 6 l-2 4 M19 18 l1 -3 M39 18 l-1 -3" stroke="currentColor" strokeWidth="1.4" fill="none" />
      </g>}
      {form === 4 && <path d="M7 15 C17 4, 30 21, 53 9" stroke="currentColor" strokeWidth="8" fill="none" strokeOpacity="0.75" />}
      {form === 5 && <g {...FILL}>
        <ellipse cx="12" cy="12" rx="7" ry="5.5" /><ellipse cx="30" cy="13" rx="8" ry="6" /><ellipse cx="48" cy="11" rx="7" ry="5" />
      </g>}
      {form === 6 && <polygon {...FILL} points={RAGGED} />}
      {form === 7 && <g fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M4 9 q5 -4 10 0 t10 0 t10 0 t10 0 t10 0" />
        <path d="M4 16 q5 -4 10 0 t10 0 t10 0 t10 0 t10 0" />
        <circle cx="16" cy="21.5" r="1" fill="currentColor" /><circle cx="41" cy="21.5" r="1" fill="currentColor" />
      </g>}
    </svg>
  );
}
