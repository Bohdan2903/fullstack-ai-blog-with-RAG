import { getConfig } from './config.ts';
import { createRateLimit } from '../../shared/http/rateLimit.ts';

export { resetRateLimits } from '../../shared/http/rateLimit.ts';

// Guards the routes that call a paid model: AI_RATE_LIMIT_PER_MINUTE requests per client IP.
export const aiRateLimit = createRateLimit({
  name: 'ai',
  limit: () => getConfig().rateLimitPerMinute,
  message: 'Too many AI requests. Wait a minute and try again.',
});

// Search is public and calls no model, but each request embeds the query on the CPU: on a small
// instance with standard CPU credits, unlimited searches would slow the whole site down.
export const searchRateLimit = createRateLimit({
  name: 'search',
  limit: () => getConfig().searchRateLimitPerMinute,
  message: 'Too many searches. Wait a minute and try again.',
});
