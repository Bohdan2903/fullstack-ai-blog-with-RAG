import { z } from 'zod';
import { ROLES } from '../auth/db/schema.ts';

export const usersQuerySchema = z.object({
  page: z.coerce.number({ error: 'page must be a number' }).int('page must be a whole number').min(1, 'page must be at least 1').default(1),
  limit: z.coerce
    .number({ error: 'limit must be a number' })
    .int('limit must be a whole number')
    .min(1, 'limit must be between 1 and 100')
    .max(100, 'limit must be between 1 and 100')
    .default(20),
  q: z.string().trim().max(100, 'q must be at most 100 characters').optional(),
});

export const roleSchema = z.object({
  role: z.enum(ROLES, { error: `role must be one of: ${ROLES.join(', ')}` }),
});

export type UsersQuery = z.infer<typeof usersQuerySchema>;
