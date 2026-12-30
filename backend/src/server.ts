import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';
import { z } from 'zod';
import { env } from './config';
import { requireAdmin, requireFirebaseUser } from './auth';
import { createSellerAccount, createSellerOnboardingLink, getSellerAccount, stripe } from './stripe';

export const prisma = new PrismaClient();
export const app = express();
app.use(helmet());
app.use(cors({ origin: env.APP_BASE_URL, credentials: true }));

// Raw-body webhook routes must be registered before express.json().
async function acceptWebhook(req: Request, res: Response, secret: string) {
 let event: Stripe.Event;
 try {
  event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'] as string, secret);
 } catch {
  return res.status(400).send('Invalid webhook signature');
 }
 try {
  await processStripeEvent(event);
  return res.json({ received: true });
 } catch {
  return res.status(500).send('Webhook processing failed');
 }
}
app.post('/webhooks/connect', express.raw({ type: 'application/json' }), (req, res) =>
 acceptWebhook(req, res, env.STRIPE_WEBHOOK_CONNECT_SECRET));
app.post('/webhooks/platform', express.raw({ type: 'application/json' }), (req, res) =>
 acceptWebhook(req, res, env.STRIPE_WEBHOOK_PLATFORM_SECRET));
app.use(express.json({ limit: '1mb' }));

const sellerSchema = z.object({
 country: z.string().regex(/^[A-Z]{2}$/)
});
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'globalmarket-pro-api' }));

// Every seller route is bound to the UID and email from a verified Firebase ID token.
// The client cannot choose another user's UID or supply an arbitrary email address.
app.post('/api/sellers/onboard', requireFirebaseUser, async (req, res) => {
 const user = req.firebaseUser!;
 const parsed = sellerSchema.safeParse(req.body);
 if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
 if (!user.email || user.email_verified !== true) return res.status(422).json({ error: 'A verified Firebase email is required before seller onboarding' });
 try {
  let seller = await prisma.seller.findUnique({ where: { userId: user.uid } });
  if (!seller) {
   const account = await createSellerAccount({ userId: user.uid, email: user.email, country: parsed.data.country });
   seller = await prisma.seller.create({ data: {
    userId: user.uid, email: user.email, country: parsed.data.country,
    stripeAccountId: account.id, status: 'ONBOARDING', payoutSchedule: 'daily'
   }});
  }
  if (!seller.stripeAccountId) return res.status(409).json({ error: 'Seller has no connected Stripe account' });
  const link = await createSellerOnboardingLink(seller.stripeAccountId);
  return res.json({ sellerId: seller.id, onboardingUrl: link.url, payoutSchedule: 'daily' });
 } catch {
  return res.status(500).json({ error: 'Unable to start seller onboarding' });
 }
});

app.get('/api/sellers/:sellerId/status', requireFirebaseUser, requireAdmin, async (req, res) => {
 const sellerId = Array.isArray(req.params.sellerId) ? req.params.sellerId[0] : req.params.sellerId;
 const seller = await prisma.seller.findUnique({ where: { id: sellerId } });
 if (!seller?.stripeAccountId) return res.status(404).json({ error: 'Seller not found' });
 try {
  const account = await getSellerAccount(seller.stripeAccountId);
  const ready = Boolean(account.payouts_enabled && account.details_submitted);
  const updated = await prisma.seller.update({ where: { id: seller.id }, data: {
   stripeDetailsSubmitted: Boolean(account.details_submitted),
   stripeChargesEnabled: Boolean(account.charges_enabled),
   stripePayoutsEnabled: Boolean(account.payouts_enabled),
   status: ready ? 'ACTIVE' : 'RESTRICTED'
  }});
  return res.json({
   id: updated.id, status: updated.status,
   detailsSubmitted: updated.stripeDetailsSubmitted,
   chargesEnabled: updated.stripeChargesEnabled,
   payoutsEnabled: updated.stripePayoutsEnabled,
   payoutSchedule: updated.payoutSchedule
  });
 } catch {
  return res.status(502).json({ error: 'Unable to retrieve connected account status' });
 }
});

async function processStripeEvent(event: Stripe.Event) {
 // Store event IDs for retry deduplication. Production should wrap this and
 // business-state updates in a database transaction with retry/reconciliation.
 const prior = await prisma.stripeWebhookEvent.findUnique({ where: { id: event.id } });
 if (prior) return;
 await prisma.stripeWebhookEvent.create({ data: { id: event.id, type: event.type } });
 if (event.type === 'account.updated') {
  const account = event.data.object as Stripe.Account;
  await prisma.seller.updateMany({ where: { stripeAccountId: account.id }, data: {
   stripeDetailsSubmitted: Boolean(account.details_submitted),
   stripeChargesEnabled: Boolean(account.charges_enabled),
   stripePayoutsEnabled: Boolean(account.payouts_enabled),
   status: account.payouts_enabled && account.details_submitted ? 'ACTIVE' : 'RESTRICTED'
  }});
 }
}
if (require.main === module) {
 app.listen(env.PORT, () => console.log(`GlobalMarket Pro API listening on ${env.PORT}`));
}
