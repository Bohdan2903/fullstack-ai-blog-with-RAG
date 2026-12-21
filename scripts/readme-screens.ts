// npm run docs:screens [-- baseUrl]     SCREENS=ask,admin npm run docs:screens takes only those
//
// Screenshots for the README, taken from the React client with every /api request answered in the
// browser: the demo posts of docs/demo/posts.json, a signed-in demo user, a scripted chat answer
// and demo admin numbers. Nothing reaches a server, a model or a mailbox (CLAUDE.md), so the
// screens are reproducible and show the UI, not live data.
//
// Needs the client dev server: npm --prefix client run dev -- --host 127.0.0.1 --port 5174
// and Google Chrome (Playwright drives the installed one, no browser download).
import { chromium, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5174';
const OUT = join(import.meta.dirname, '..', 'docs', 'screenshots');
mkdirSync(OUT, { recursive: true });

// ---- demo data -------------------------------------------------------------------------------

const demo = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'docs', 'demo', 'posts.json'), 'utf8')) as {
  author: string;
  title: string;
  content: string;
}[];

const users = {
  Anna: { id: 'b1f0c9a2-0000-4000-8000-000000000001', email: 'anna@example.com', name: 'Anna' },
  Max: { id: 'b1f0c9a2-0000-4000-8000-000000000002', email: 'max@example.com', name: 'Max' },
  Olga: { id: 'b1f0c9a2-0000-4000-8000-000000000003', email: 'olga@example.com', name: 'Olga' },
} as const;
type Author = keyof typeof users;

const me = { ...users.Anna, role: 'admin' as const, emailVerified: true };

// The five demo posts; the prompt-injection one (demo post 6) is left out of the pictures.
const extra: Record<string, { tags: string[]; picture?: string; day: string }> = {
  'Why I moved my blog search to vector embeddings': { tags: ['rag', 'search', 'embeddings'], picture: 'cover-search.jpg', day: '2026-12-15' },
  'Three mistakes I made with RAG': { tags: ['rag', 'vector-search'], day: '2026-12-14' },
  'Learning to bake sourdough bread': { tags: ['baking'], picture: 'cover-bread.jpg', day: '2026-12-11' },
  'Three days in Lisbon': { tags: ['travel'], picture: 'cover-lisbon.jpg', day: '2026-12-08' },
  'Streaming LLM answers to the browser': { tags: ['ai', 'streaming'], day: '2026-12-16' },
};

const posts = demo
  .filter((p) => extra[p.title])
  .map((p, i) => {
    const x = extra[p.title]!;
    const at = `${x.day}T10:${String(10 + i).padStart(2, '0')}:00.000Z`;
    return {
      _id: `6b2149${String(i + 1).padStart(2, '0')}2c77c6f7276599d0`.slice(0, 24),
      author: p.author,
      authorId: users[p.author as Author].id,
      title: p.title,
      content: p.content,
      tags: x.tags,
      ...(x.picture ? { picture: x.picture } : {}),
      createdAt: at,
      updatedAt: at,
      __v: 0,
    };
  })
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

const byTitle = (t: string) => posts.find((p) => p.title === t)!;
const source = (t: string) => ({ postId: byTitle(t)._id, title: t, author: byTitle(t).author });

// ---- cover pictures (abstract, generated) ----------------------------------------------------

async function cover(a: string, b: string, shapes: string): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
    <rect width="1200" height="675" fill="url(#g)"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 82 }).toBuffer();
}

const covers: Record<string, Buffer> = {
  'cover-search.jpg': await cover('#1e3a5f', '#4f7cac',
    Array.from({ length: 40 }, (_, i) => `<circle cx="${(i * 137) % 1200}" cy="${(i * 89) % 675}" r="${4 + (i % 5) * 3}" fill="#fff" fill-opacity="${0.15 + (i % 4) * 0.12}"/>`).join('')),
  'cover-bread.jpg': await cover('#8a5a2b', '#e0b07a',
    '<ellipse cx="600" cy="360" rx="330" ry="190" fill="#f3d9b1" fill-opacity=".55"/><path d="M380 330 Q600 250 820 330 M420 390 Q600 320 780 390" stroke="#7a4a1f" stroke-width="14" fill="none" stroke-linecap="round" stroke-opacity=".6"/>'),
  'cover-lisbon.jpg': await cover('#f2b134', '#e0603a',
    '<rect x="0" y="470" width="1200" height="205" fill="#1f4e79" fill-opacity=".85"/><circle cx="900" cy="230" r="110" fill="#fff4d6" fill-opacity=".8"/><rect x="180" y="300" width="120" height="170" fill="#fff" fill-opacity=".35"/><rect x="330" y="250" width="150" height="220" fill="#fff" fill-opacity=".45"/><rect x="510" y="330" width="110" height="140" fill="#fff" fill-opacity=".3"/>'),
};

// ---- scripted chat ---------------------------------------------------------------------------

const question = 'What did Anna write about RAG, and what went wrong for her?';
const answer =
  'Anna has two posts about search and RAG. In "Three mistakes I made with RAG" she lists what went wrong [1]: ' +
  'her Atlas vector index had 1536 dimensions while her embedding model returns 384, so every query quietly returned zero results; ' +
  'edited posts kept their old chunks, so the assistant quoted text that no longer existed; ' +
  'and the model answered even when the retrieved chunks were unrelated. She fixed the last one with a grading step that checks ' +
  'relevance first and an honest "not found" answer. Her other post explains the setup itself [2]: 800-character chunks with a ' +
  '100-character overlap, all-MiniLM-L6-v2 embeddings with 384 dimensions, stored in MongoDB Atlas Vector Search.';
const sources = [
  source('Three mistakes I made with RAG'),
  source('Why I moved my blog search to vector embeddings'),
  source('Streaming LLM answers to the browser'),
];
const toolOutput = posts
  .filter((p) => p.author === 'Anna')
  .map((p) => `"${p.title}" by Anna (author id ${p.authorId}), id ${p._id}`)
  .join('\n');

function chatStream(): string {
  const chunks: unknown[] = [
    { type: 'start' },
    { type: 'start-step' },
    { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'posts_by_author' },
    { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'posts_by_author', input: { author: 'Anna' } },
    { type: 'tool-output-available', toolCallId: 'call-1', output: toolOutput },
    { type: 'finish-step' },
    { type: 'start-step' },
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: answer },
    { type: 'text-end', id: 't1' },
    { type: 'finish-step' },
    { type: 'data-sources', data: { sources } },
    { type: 'finish' },
  ];
  return `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`;
}

const now = Date.now();
const iso = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();
const olderThreads = [
  { threadId: 'demo-thread-2', title: 'How do I keep a streamed answer from looking frozen?', updatedAt: iso(90), turnCount: 2 },
  { threadId: 'demo-thread-3', title: 'Where should I eat in Lisbon?', updatedAt: iso(60 * 26), turnCount: 1 },
];

// ---- admin numbers (demo) --------------------------------------------------------------------

const days = Array.from({ length: 7 }, (_, i) => new Date(now - (6 - i) * 86_400_000).toISOString().slice(0, 10));
const adminStats = {
  users: { total: 3, verified: 3, admins: 1, google: 1, newLast7Days: 2 },
  posts: { total: posts.length, withoutOwner: 0, newLast7Days: 3, topAuthors: [{ name: 'Anna', count: 2 }, { name: 'Max', count: 2 }, { name: 'Olga', count: 1 }] },
  chats: { total: 3 },
  ai: {
    enabled: true,
    configured: true,
    provider: 'gemini',
    model: 'gemini-flash-lite-latest',
    dailyLimit: 100,
    userDailyLimit: 20,
    usedToday: 7,
    cooldownSeconds: 0,
    last7Days: days.map((day, i) => ({ day, count: [3, 0, 5, 9, 4, 12, 7][i]! })),
    topUsersToday: [
      { userId: users.Anna.id, name: 'Anna', count: 4 },
      { userId: users.Max.id, name: 'Max', count: 2 },
      { userId: users.Olga.id, name: 'Olga', count: 1 },
    ],
  },
  features: { email: true, google: true },
};
const adminUsers = {
  items: [
    { ...users.Olga, role: 'user', emailVerified: true, hasPassword: false, google: true, createdAt: iso(60 * 30) },
    { ...users.Max, role: 'user', emailVerified: true, hasPassword: true, google: false, createdAt: iso(60 * 24 * 5) },
    { ...users.Anna, role: 'admin', emailVerified: true, hasPassword: true, google: false, createdAt: iso(60 * 24 * 12) },
  ],
  total: 3,
  page: 1,
  limit: 20,
  pages: 1,
};

// ---- the fake API ----------------------------------------------------------------------------

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function fakeApi(page: Page, signedIn: boolean): Promise<void> {
  let chatThreadId = '';
  await page.route('**/*.jpg', (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const body = covers[name];
    return body ? route.fulfill({ status: 200, contentType: 'image/jpeg', body }) : route.fulfill({ status: 404 });
  });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace(/^\/api/, '');
    const method = req.method();

    if (path === '/auth/options') return json(route, 200, { google: true, email: true });
    if (path === '/auth/refresh') return signedIn ? json(route, 200, { accessToken: 'screenshot-token', user: me }) : json(route, 401, { message: 'Not logged in' });
    if (path === '/auth/me') return signedIn ? json(route, 200, me) : json(route, 401, { message: 'Not logged in' });

    if (path === '/posts/tags') {
      const counts = new Map<string, number>();
      posts.forEach((p) => p.tags.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1)));
      return json(route, 200, [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count));
    }
    if (path === '/posts' && method === 'GET') {
      const tag = url.searchParams.get('tag');
      const items = tag ? posts.filter((p) => p.tags.includes(tag)) : posts;
      return json(route, 200, { items, total: items.length, page: 1, limit: 10, pages: 1 });
    }
    const one = path.match(/^\/posts\/([^/]+)$/);
    if (one && method === 'GET') {
      const post = posts.find((p) => p._id === one[1]);
      return post ? json(route, 200, post) : json(route, 404, { message: 'Post not found' });
    }

    if (path === '/ai/chat' && method === 'POST') {
      chatThreadId = String((req.postDataJSON() as { threadId?: string }).threadId ?? 'demo-thread-1');
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1', 'cache-control': 'no-cache' },
        body: chatStream(),
      });
    }
    if (path === '/ai/threads') {
      const current = chatThreadId ? [{ threadId: chatThreadId, title: question, updatedAt: iso(0), turnCount: 1 }] : [];
      return json(route, 200, [...current, ...olderThreads]);
    }
    // The saved chat as the server rebuilds it (ai.service.ts turnToUIMessages): text and sources.
    if (chatThreadId && path === `/ai/threads/${chatThreadId}`) {
      return json(route, 200, {
        threadId: chatThreadId,
        title: question,
        updatedAt: iso(0),
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: question }] },
          { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: answer }, { type: 'data-sources', data: { sources } }] },
        ],
      });
    }

    if (path === '/admin/stats') return json(route, 200, adminStats);
    if (path.startsWith('/admin/users')) return json(route, 200, adminUsers);

    // Anything else stays in the browser too: nothing here talks to a real server.
    return json(route, 404, { message: `Not part of the screenshot fixture: ${method} ${path}` });
  });
}

// ---- the shots -------------------------------------------------------------------------------

const browser = await chromium.launch({ channel: 'chrome' });
// SCREENS=ask,admin takes only those.
const only = process.env.SCREENS?.split(',');

async function shot(
  name: string,
  opts: { path: string; height?: number; dark?: boolean; mobile?: boolean; signedIn?: boolean; act?: (page: Page) => Promise<void> },
): Promise<void> {
  if (only && !only.includes(name)) return;
  const context = await browser.newContext({
    viewport: opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: opts.height ?? 820 },
    deviceScaleFactor: 2,
    colorScheme: opts.dark ? 'dark' : 'light',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await fakeApi(page, opts.signedIn ?? true);
  await page.goto(BASE + opts.path);
  await page.waitForLoadState('networkidle');
  page.on('console', (m) => { if (m.type() === 'error') console.log(`[${name}] console: ${m.text()}`); });
  try {
    if (opts.act) await opts.act(page);
  } catch (err) {
    await page.screenshot({ path: join(OUT, `${name}-failed.png`) });
    throw err;
  }
  await page.waitForTimeout(400);
  const png = await page.screenshot();
  // Half the pixels of the 2x capture: sharp edges, smaller files.
  await sharp(png).resize({ width: opts.mobile ? 390 * 1.5 : 1280 * 1.25 }).png({ compressionLevel: 9, palette: true, quality: 90 }).toFile(join(OUT, `${name}.png`));
  console.log(`docs/screenshots/${name}.png`);
  await context.close();
}

await shot('posts', { path: '/' });
await shot('posts-dark', { path: '/', dark: true });
await shot('post', { path: `/posts/${byTitle('Why I moved my blog search to vector embeddings')._id}` });
await shot('login', { path: '/login', signedIn: false });
await shot('ask', {
  path: '/ask',
  height: 1080,
  dark: true,
  act: async (page) => {
    const box = page.getByRole('textbox').last();
    await box.fill(question);
    await box.press('Enter');
    await page.waitForURL(/\/ask\/.+/);
    await page.locator('.bubble.assistant .sources').waitFor({ timeout: 10_000 });
  },
});
await shot('admin', { path: '/admin' });
await shot('posts-mobile', { path: '/', mobile: true });

await browser.close();
