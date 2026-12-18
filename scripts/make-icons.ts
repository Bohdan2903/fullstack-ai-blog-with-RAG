// npm run client:icons
//
// Draws the site icons into client/public from the mark in the header (client/src/components/
// Header.tsx): a rounded square with three lines of text, plus a small spark for the AI agent.
// The header draws it at 15% opacity on the paper colour; an icon has no paper behind it, so the
// square is solid accent blue with the lines in white, which reads in a light or a dark tab.
//
// PNGs go to /icons/, not the site root: the server sends every /<name>.png at the root to the API,
// where the uploaded pictures live (client/Caddyfile, client/vite.config.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const PUBLIC = join(import.meta.dirname, '..', 'client', 'public');
const ICONS = join(PUBLIC, 'icons');
mkdirSync(ICONS, { recursive: true });

// Palette of client/src/styles.css (light theme).
const ACCENT = '#2f5bd0';
const PAPER = '#faf9f6';
const WHITE = '#ffffff';

// A four-point spark with curved sides, centred on (cx, cy).
const spark = (cx: number, cy: number, r: number) =>
  `<path d="M${cx} ${cy - r}Q${cx} ${cy} ${cx + r} ${cy}Q${cx} ${cy} ${cx} ${cy + r}Q${cx} ${cy} ${cx - r} ${cy}Q${cx} ${cy} ${cx} ${cy - r}Z" fill="${WHITE}"/>`;

// The mark on a 64-unit grid. `small` is for 16-32 px: thicker lines and no spark, which would be
// a smudge at that size. `scale` shrinks the drawing around the centre (padding for full-bleed
// icons); `square` drops the rounded corners for icons the platform masks itself.
function mark({ small = false, scale = 1, square = false } = {}): string {
  const stroke = small ? 7 : 5;
  const lines = small
    ? `<path d="M16 20h32M16 32h32M16 44h20" stroke="${WHITE}" stroke-width="${stroke}" stroke-linecap="round"/>`
    : `<path d="M17 21h30M17 32h30M17 43h16" stroke="${WHITE}" stroke-width="${stroke}" stroke-linecap="round"/>${spark(45, 43, 7.5)}`;
  const inner = scale === 1 ? lines : `<g transform="translate(32 32) scale(${scale}) translate(-32 -32)">${lines}</g>`;
  const bg = square ? `<rect width="64" height="64" fill="${ACCENT}"/>` : `<rect x="2" y="2" width="60" height="60" rx="15" fill="${ACCENT}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${bg}${inner}</svg>`;
}

const png = (svg: string, size: number) => sharp(Buffer.from(svg), { density: 72 * (size / 64) * 4 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

// An .ico holding PNG images (supported everywhere that still asks for favicon.ico).
function ico(images: { size: number; data: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries: Buffer[] = [];
  let offset = 6 + 16 * images.length;
  for (const { size, data } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

const write = (name: string, data: Buffer | string) => {
  writeFileSync(join(PUBLIC, name), data);
  console.log(`client/public/${name}`);
};

// Browsers that take SVG favicons get the detailed mark; it stays sharp at any size.
write('favicon.svg', `${mark()}\n`);
write('favicon.ico', ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(mark({ small: size <= 32 }), size) })))));
// iOS rounds the corners itself and shows transparency as black: a full square with padding.
write('icons/apple-touch-icon.png', await png(mark({ square: true, scale: 0.78 }), 180));
write('icons/icon-192.png', await png(mark(), 192));
write('icons/icon-512.png', await png(mark(), 512));
// Android crops maskable icons to a circle or a squircle: everything inside the central 80%.
write('icons/icon-maskable-512.png', await png(mark({ square: true, scale: 0.7 }), 512));

write(
  'site.webmanifest',
  `${JSON.stringify(
    {
      name: 'Posts: a blog with an AI agent',
      short_name: 'Posts',
      description: 'A blog whose "Ask the blog" agent answers questions about its posts, with citations.',
      start_url: '/',
      display: 'standalone',
      background_color: PAPER,
      theme_color: PAPER,
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    },
    null,
    2,
  )}\n`,
);
