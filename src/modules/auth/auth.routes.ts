import express from 'express';
import { validateBody } from '../../shared/http/validate.ts';
import { createRateLimit } from '../../shared/http/rateLimit.ts';
import AuthController from './auth.controller.ts';
import { requireAuth } from './auth.middleware.ts';
import { forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, verifyEmailSchema } from './auth.schemas.ts';
import { getAuthConfig } from './auth.config.ts';

// Mounted at /api/auth (src/routes.ts).
const authRouter = express.Router();

// Slows down password guessing and mass sign-ups: one shared budget per client IP.
const authRateLimit = createRateLimit({
  name: 'auth',
  limit: () => getAuthConfig().rateLimitPerMinute,
  message: 'Too many attempts. Wait a minute and try again.',
});
// The client refreshes on every page load, so refresh has its own, looser budget: reloading the
// page must not use up the login attempts. A refresh token is 256 random bits, nothing to guess.
const refreshRateLimit = createRateLimit({
  name: 'refresh',
  limit: () => getAuthConfig().rateLimitPerMinute * 6,
  message: 'Too many attempts. Wait a minute and try again.',
});

authRouter.post('/register', authRateLimit, validateBody(registerSchema), AuthController.register);
authRouter.post('/login', authRateLimit, validateBody(loginSchema), AuthController.login);
authRouter.post('/refresh', refreshRateLimit, AuthController.refresh);
authRouter.post('/logout', AuthController.logout);
authRouter.get('/me', requireAuth, AuthController.me);

authRouter.get('/options', AuthController.options);
authRouter.post('/verify-email', authRateLimit, validateBody(verifyEmailSchema), AuthController.verifyEmail);
authRouter.post('/resend-verification', authRateLimit, requireAuth, AuthController.resendVerification);
authRouter.post('/forgot-password', authRateLimit, validateBody(forgotPasswordSchema), AuthController.forgotPassword);
authRouter.get('/google', authRateLimit, AuthController.googleStart);
authRouter.get('/google/callback', authRateLimit, AuthController.googleCallback);
authRouter.post('/reset-password', authRateLimit, validateBody(resetPasswordSchema), AuthController.resetPassword);

export default authRouter;
