import { test, expect } from '@playwright/test';
import { newUser, signUp } from './helpers.ts';
import { stubAi } from './aiStub.ts';

// Voice messages in the chat: recording with the microphone, the voice bubble with what the model
// heard, and the saved chat after a reload. Chromium's fake capture device stands in for the
// microphone (a test tone, no permission prompt); the AI endpoints are the stub in aiStub.ts, so
// no audio reaches a model.

test.use({
  permissions: ['microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});

test('record a voice message, see what was heard, then find it in the saved chat', async ({ page }) => {
  const user = newUser('Listener');
  await signUp(page, user);
  const stub = await stubAi(page, { text: 'Cats sleep most of the day.', transcript: 'How long do cats sleep?' });

  await page.goto('/ask');
  await page.getByRole('button', { name: 'Record a voice message' }).click();
  await expect(page.locator('.chat-input.recording')).toContainText('Recording');
  // Long enough to be kept: anything under MIN_SECONDS (useVoiceRecorder.ts) is dropped as a misclick.
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Send voice' }).click();

  const voice = page.locator('.bubble.user.voice');
  await expect(voice).toContainText('Voice message');
  await expect(voice.locator('audio')).toHaveCount(1);
  await expect(voice).toContainText('How long do cats sleep?');
  await expect(page.locator('.bubble.assistant')).toContainText('Cats sleep most of the day.');

  const [sent] = stub.voices();
  expect(sent?.mediaType).toMatch(/^audio\/(webm|ogg|mp4)$/);
  expect(sent?.bytes).toBeGreaterThan(0);
  expect(sent?.seconds).toBeGreaterThanOrEqual(1);

  // A typed follow-up sends only itself, not the recording before it.
  await expect(page).toHaveURL(/\/ask\/[0-9a-f-]{36}$/);
  const chatUrl = page.url();
  stub.setAnswer({ text: 'About fourteen hours.' });
  await page.getByPlaceholder('Ask about the posts…').fill('And kittens?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.locator('.bubble.assistant')).toHaveCount(2);
  expect(stub.messageCounts()).toEqual([1, 1]);

  // The saved chat keeps the transcript and the duration, not the audio. Wait for the first page
  // load to settle first: refresh tokens are single use (see ask.spec.ts).
  await page.goto('/');
  await expect(page.locator('.user-name')).toHaveText(user.name);
  await page.goto(chatUrl);
  await expect(voice).toContainText(/Voice message · 0:0\d/);
  await expect(voice).toContainText('How long do cats sleep?');
  await expect(voice.locator('audio')).toHaveCount(0);
  await expect(page.locator('.thread-list')).toContainText('How long do cats sleep?');
});

test('a cancelled recording sends nothing', async ({ page }) => {
  await signUp(page, newUser('Listener'));
  const stub = await stubAi(page, { text: 'Unused.' });

  await page.goto('/ask');
  await page.getByRole('button', { name: 'Record a voice message' }).click();
  await expect(page.locator('.chat-input.recording')).toContainText('Recording');
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Cancel' }).click();

  await expect(page.getByPlaceholder('Ask about the posts…')).toBeVisible();
  await expect(page.locator('.bubble')).toHaveCount(0);
  expect(stub.voices()).toEqual([]);
});
