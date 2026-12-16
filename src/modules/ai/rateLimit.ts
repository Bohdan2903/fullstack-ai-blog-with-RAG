import { getConfig } from './config.ts';
import { createRateLimit } from '../../shared/http/rateLimit.ts';

export { resetRateLimits } from '../../shared/http/rateLimit.ts';

// Guards the routes that call a paid model: AI_RATE_LIMIT_PER_MINUTE requests per client IP.
export const aiRateLimit = createRateLimit({
  limit: () => getConfig().rateLimitPerMinute,
  message: 'Too many AI requests. Wait a minute and try again.',
});
