import { test, expect } from '@playwright/test';
import { createPost, logIn, logOut, newUser, signUp } from './helpers.ts';

// Sign-up and login, writing a post, and what a second account may do with someone else's post.
// Everything here runs against the real backend: no AI endpoint is involved.

test('sign up, write a post, log out and log back in to find it', async ({ page }) => {
  const author = newUser('Author');
  await signUp(page, author);

  const title = `Tomatoes and basil ${Date.now()}`;
  const id = await createPost(page, {
    title,
    content: 'The garden grows tomatoes, basil and beans in early summer.',
  });

  await expect(page.locator('.post-page .content')).toContainText('tomatoes, basil and beans');
  await expect(page.locator('.post-page .meta').first()).toContainText(author.name);

  // The post is on the list, and still there for the same account after a fresh login.
  await page.goto('/');
  await expect(page.getByRole('link', { name: title })).toBeVisible();

  await logOut(page);
  await logIn(page, author);
  await page.goto(`/posts/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit' })).toBeVisible();
});

test('another user can read the post but not edit or delete it', async ({ page, request }) => {
  const author = newUser('Author');
  await signUp(page, author);
  const title = `Only mine ${Date.now()}`;
  const id = await createPost(page, { title, content: 'Written by the first account.' });

  // A second account in the same browser: logging out drops the first one's session.
  await logOut(page);
  const stranger = newUser('Stranger');
  await signUp(page, stranger);

  await page.goto(`/posts/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);

  // The edit page is reachable by typing its URL; the form refuses to open the post.
  await page.goto(`/posts/${id}/edit`);
  await expect(page.locator('.notice')).toContainText('You can edit only your own posts');
  await expect(page.locator('input[name="title"]')).toHaveCount(0);

  // Hiding the buttons is not the rule, the server is. A third account signs up over the API -
  // its own context, so the browser session above is untouched - and tries the write directly.
  const intruder = newUser('Intruder');
  const registered = await request.post('/api/auth/register', {
    data: { email: intruder.email, password: intruder.password, name: intruder.name },
  });
  expect(registered.status()).toBe(201);
  const { accessToken } = (await registered.json()) as { accessToken: string };

  const headers = { authorization: `Bearer ${accessToken}` };
  const edit = await request.put(`/api/posts/${id}`, { data: { title: 'Mine now' }, headers });
  expect(edit.status()).toBe(403);
  expect(((await edit.json()) as { message: string }).message).toBe('You can only change your own posts');
  expect((await request.delete(`/api/posts/${id}`, { headers })).status()).toBe(403);

  // The post is unchanged.
  await page.goto(`/posts/${id}`);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
});

test('writing a post needs a login', async ({ page }) => {
  await page.goto('/posts/new');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { level: 1, name: 'Log in' })).toBeVisible();
});
