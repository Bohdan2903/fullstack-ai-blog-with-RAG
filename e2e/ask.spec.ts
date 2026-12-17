import { test, expect } from '@playwright/test';
import { createPost, newUser, signUp } from './helpers.ts';
import { stubAi } from './aiStub.ts';

// The chat: asking a question, the answer with its sources, and finding the chat again in the
// sidebar after a reload. The AI endpoints are answered by the stub in aiStub.ts, so no model is
// called; sign-up and the posts behind the citations are real.

test('ask a question, then open the saved chat again', async ({ page }) => {
  const user = newUser('Reader');
  await signUp(page, user);
  const postTitle = `Growing basil ${Date.now()}`;
  const postId = await createPost(page, { title: postTitle, content: 'Basil likes warm nights and damp soil.' });

  const stub = await stubAi(page, {
    text: 'Basil likes warm nights and damp soil [1].',
    sources: [{ postId, title: postTitle, author: user.name }],
  });

  await page.goto('/ask');
  await expect(page.locator('.threads')).toContainText('No saved chats yet.');

  const question = 'What does basil need?';
  await page.getByPlaceholder('Ask about the posts…').fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  // The answer, and the post it cites as a link back to that post.
  await expect(page.locator('.bubble.assistant')).toContainText('Basil likes warm nights');
  const citation = page.locator('.sources').getByRole('link', { name: postTitle });
  await expect(citation).toBeVisible();
  await expect(citation).toHaveAttribute('href', `/posts/${postId}`);
  expect(stub.questions()).toEqual([question]);

  // A saved chat gets its own URL, so it can be opened again later.
  await expect(page).toHaveURL(/\/ask\/[0-9a-f-]{36}$/);
  const chatUrl = page.url();
  await expect(page.locator('.thread-list')).toContainText(question);

  // Open it from scratch: the page is loaded again and the turn comes from the saved chat, not
  // from what is still in the browser's memory. Each page load refreshes the session, and refresh
  // tokens are single use, so wait for the first load to settle before navigating again -
  // otherwise the second load presents the token the first one just rotated and is logged out.
  await page.goto('/');
  await expect(page.locator('.user-name')).toHaveText(user.name);
  await page.goto(chatUrl);
  await expect(page.locator('.bubble.user')).toContainText(question);
  await expect(page.locator('.bubble.assistant')).toContainText('Basil likes warm nights');
  await expect(page.locator('.thread-list li.active')).toContainText(question);
  // Opening a saved chat asks nothing: the stub saw only the one question from before.
  expect(stub.questions()).toEqual([question]);
});

test('a second question continues the same chat', async ({ page }) => {
  const user = newUser('Reader');
  await signUp(page, user);
  const stub = await stubAi(page, { text: 'First answer.' });

  await page.goto('/ask');
  await page.getByPlaceholder('Ask about the posts…').fill('First question?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.bubble.assistant')).toContainText('First answer.');
  const chatUrl = page.url();

  stub.setAnswer({ text: 'Second answer.' });
  await page.getByPlaceholder('Ask about the posts…').fill('Second question?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.bubble.assistant')).toHaveCount(2);

  // Both turns belong to one chat, under the URL the first answer created.
  expect(page.url()).toBe(chatUrl);
  await page.reload();
  await expect(page.locator('.bubble.user')).toHaveCount(2);
  await expect(page.locator('.thread-list li')).toHaveCount(1);
  await expect(page.locator('.thread-list')).toContainText('First question?');
});

test('the chat needs a login', async ({ page }) => {
  await page.goto('/ask');
  await expect(page).toHaveURL(/\/login/);
});
