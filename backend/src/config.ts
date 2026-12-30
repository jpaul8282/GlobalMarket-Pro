import 'dotenv/config';
import { z } from 'zod';
const schema = z.object({
 NODE_ENV: z.enum(['development','test','production']).default('development'),
 PORT: z.coerce.number().int().positive().default(4242),
 DATABASE_URL: z.string().min(1),
 STRIPE_SECRET_KEY: z.string().startsWith('sk_test_', 'This stage only accepts Stripe test-mode secret keys'),
 STRIPE_WEBHOOK_CONNECT_SECRET: z.string().min(1),
 STRIPE_WEBHOOK_PLATFORM_SECRET: z.string().min(1),
 APP_BASE_URL: z.string().url(),
 API_BASE_URL: z.string().url(),
 FIREBASE_PROJECT_ID: z.string().min(1).default('globalmarket-pro'),
 PLATFORM_FEE_BPS: z.coerce.number().int().min(0).max(9999)
});
export const env = schema.parse(process.env);
