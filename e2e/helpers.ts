import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

// Accounts and the steps every spec repeats. Each run signs new accounts up, so the specs never
// depend on data left behind by an earlier run.

export interface TestUser {
  name: string;
  email: string;
  password: string;
}

let created = 0;

// A new account for one test. The address is unique per run and ends in .test, which can never be
// a real domain, so nothing can reach a real mailbox even if mail were switched on by mistake.
export function newUser(label: string): TestUser {
  created += 1;
  return {
    name: `${label} ${created}`,
    email: `e2e-${Date.now()}-${created}@example.test`,
    password: 'e2e-password-123',
  };
}

// The header shows the name of whoever is logged in; it is the one signal both auth steps wait for.
const signedInAs = (page: Page, user: TestUser) => expect(page.locator('.user-name')).toHaveText(user.name);

// Signs the user up through the form. Registration logs the account in straight away, with an
// unconfirmed email (auth/access.ts), which is enough to write posts.
export async function signUp(page: Page, user: TestUser): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Name').fill(user.name);
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await signedInAs(page, user);
}

export async function logIn(page: Page, user: TestUser): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await signedInAs(page, user);
}

export async function logOut(page: Page): Promise<void> {
  // Log out lives in the account menu in the header.
  await page.getByRole('button', { name: /^Account menu for / }).click();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('link', { name: 'Sign up' })).toBeVisible();
}

export interface NewPost {
  title: string;
  content: string;
}

// Writes a post through the form and returns its id, read from the URL of the page it lands on.
export async function createPost(page: Page, { title, content }: NewPost): Promise<string> {
  await page.goto('/posts/new');
  await page.locator('input[name="title"]').fill(title);
  await page.locator('textarea[name="content"]').fill(content);
  await page.getByRole('button', { name: 'Create post' }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  const id = new URL(page.url()).pathname.split('/').pop();
  expect(id, 'the post page URL ends in the new post id').toBeTruthy();
  return id as string;
}
