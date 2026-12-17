import { z } from 'zod';

// Request bodies of the auth routes (validated by shared/http/validate.ts). Unknown keys such as
// `role` are dropped, so a client can never choose its role.

const email = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .min(1, 'Email is required')
  .max(254, 'Email is too long')
  .pipe(z.email({ error: 'Enter a valid email address' }));

// bcrypt uses at most 72 bytes; longer passwords are refused instead of silently cut.
const newPassword = z
  .string({ error: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'Password must be at most 72 bytes');

// A token from a mail link (43 characters of base64url).
const mailToken = z.string({ error: 'The link is incomplete' }).trim().min(1, 'The link is incomplete').max(200);

export const registerSchema = z.object({
  email,
  password: newPassword,
  name: z
    .string({ error: 'Name is required' })
    .trim()
    .min(1, 'Name is required')
    .max(50, 'Name must be at most 50 characters'),
});

export const loginSchema = z.object({
  email,
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required').max(1024),
});

export const verifyEmailSchema = z.object({ token: mailToken });
export const forgotPasswordSchema = z.object({ email });
export const resetPasswordSchema = z.object({ token: mailToken, password: newPassword });
export const confirmAccountDeletionSchema = z.object({ token: mailToken });

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
