import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { PrismaClient, RefundStatus } from '@prisma/client';
import Stripe from 'stripe';
import { z } from 'zod';
import { env } from './config';
import { requireAdmin, requireFirebaseUser } from './auth';
import { createSellerAccount, createSellerOnboardingLink, getSellerAccount, stripe } from './stripe';

export const prisma = new PrismaClient();
export const app = express();
app.use(helmet());
app.use(cors({ origin: env.APP_BASE_URL, credentials: true }));

async function acceptWebhook(req: Request, res: Response, secret: string) {
 let event: Stripe.Event;
 try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'] as string, secret); }
 catch { return res.status(400).send('Invalid webhook signature'); }
 try { await processStripeEvent(event); return res.json({ received: true }); }
 catch { return res.status(500).send('Webhook processing failed'); }
}
app.post('/webhooks/connect', express.raw({ type: 'application/json' }), (req, res) => acceptWebhook(req, res, env.STRIPE_WEBHOOK_CONNECT_SECRET));
app.post('/webhooks/platform', express.raw({ type: 'application/json' }), (req, res) => acceptWebhook(req, res, env.STRIPE_WEBHOOK_PLATFORM_SECRET));
app.use(express.json({ limit: '1mb' }));

const sellerSchema = z.object({ country: z.string().regex(/^[A-Z]{2}$/) });
const productSchema = z.object({
 title: z.string().trim().min(1).max(120), description: z.string().trim().max(2000).optional(),
 currency: z.string().regex(/^[A-Z]{3}$/), priceMinor: z.number().int().positive().max(100_000_000)
});
const checkoutSchema = z.object({ productId: z.string().min(1), quantity: z.number().int().min(1).max(10), requestId: z.string().uuid() });
const refundSchema = z.object({ requestId: z.string().uuid(), amountMinor: z.number().int().positive().optional(), reason: z.string().trim().max(500).optional() });

app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'globalmarket-pro-api' }));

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
 } catch { return res.status(500).json({ error: 'Unable to start seller onboarding' }); }
});

app.get('/api/sellers/:sellerId/status', requireFirebaseUser, requireAdmin, async (req, res) => {
 const sellerId = Array.isArray(req.params.sellerId) ? req.params.sellerId[0] : req.params.sellerId;
 const seller = await prisma.seller.findUnique({ where: { id: sellerId } });
 if (!seller?.stripeAccountId) return res.status(404).json({ error: 'Seller not found' });
 try {
  const account = await getSellerAccount(seller.stripeAccountId);
  const ready = Boolean(account.payouts_enabled && account.details_submitted);
  const updated = await prisma.seller.update({ where: { id: seller.id }, data: {
   stripeDetailsSubmitted: Boolean(account.details_submitted), stripeChargesEnabled: Boolean(account.charges_enabled),
   stripePayoutsEnabled: Boolean(account.payouts_enabled), status: ready ? 'ACTIVE' : 'RESTRICTED'
  }});
  return res.json({ id: updated.id, status: updated.status, detailsSubmitted: updated.stripeDetailsSubmitted,
   chargesEnabled: updated.stripeChargesEnabled, payoutsEnabled: updated.stripePayoutsEnabled, payoutSchedule: updated.payoutSchedule });
 } catch { return res.status(502).json({ error: 'Unable to retrieve connected account status' }); }
});

app.post('/api/products', requireFirebaseUser, async (req, res) => {
 const parsed = productSchema.safeParse(req.body);
 if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
 const seller = await prisma.seller.findUnique({ where: { userId: req.firebaseUser!.uid } });
 if (!seller || seller.status !== 'ACTIVE' || !seller.stripeAccountId || !seller.stripeChargesEnabled) {
  return res.status(403).json({ error: 'An active, verified Stripe seller account is required to publish products' });
 }
 const product = await prisma.product.create({ data: { ...parsed.data, currency: parsed.data.currency.toLowerCase(), sellerId: seller.id } });
 return res.status(201).json(product);
});

app.get('/api/products/:productId', async (req, res) => {
 const productId = Array.isArray(req.params.productId) ? req.params.productId[0] : req.params.productId;
 const product = await prisma.product.findFirst({ where: { id: productId, active: true }, select: {
  id: true, title: true, description: true, currency: true, priceMinor: true, seller: { select: { status: true } }
 }});
 if (!product || product.seller.status !== 'ACTIVE') return res.status(404).json({ error: 'Product not found' });
 return res.json({ id: product.id, title: product.title, description: product.description, currency: product.currency, priceMinor: product.priceMinor });
});

app.post('/api/orders/checkout', requireFirebaseUser, async (req, res) => {
 const user = req.firebaseUser!;
 const parsed = checkoutSchema.safeParse(req.body);
 if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
 const product = await prisma.product.findFirst({ where: { id: parsed.data.productId, active: true }, include: { seller: true } });
 if (!product || product.seller.status !== 'ACTIVE' || !product.seller.stripeAccountId || !product.seller.stripeChargesEnabled) {
  return res.status(404).json({ error: 'Product is unavailable for checkout' });
 }
 const amountMinor = product.priceMinor * parsed.data.quantity;
 if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return res.status(400).json({ error: 'Invalid order amount' });
 const platformFeeMinor = Math.floor(amountMinor * env.PLATFORM_FEE_BPS / 10000);
 if (platformFeeMinor >= amountMinor) return res.status(400).json({ error: 'Platform fee must be lower than the order amount' });
 const checkoutRequestId = `${user.uid}:${parsed.data.requestId}`;
 try {
  let order = await prisma.order.findUnique({ where: { checkoutRequestId } });
  if (order && order.buyerUserId !== user.uid) return res.status(409).json({ error: 'Checkout request conflict' });
  if (!order) order = await prisma.order.create({ data: {
   sellerId: product.sellerId, productId: product.id, buyerUserId: user.uid, checkoutRequestId,
   quantity: parsed.data.quantity, currency: product.currency, amountMinor, platformFeeMinor, status: 'PENDING'
  }});
  let intent: Stripe.PaymentIntent;
  if (order.stripePaymentIntentId) intent = await stripe.paymentIntents.retrieve(order.stripePaymentIntentId);
  else {
   intent = await stripe.paymentIntents.create({
    amount: order.amountMinor, currency: order.currency, automatic_payment_methods: { enabled: true },
    application_fee_amount: order.platformFeeMinor, transfer_data: { destination: product.seller.stripeAccountId },
    metadata: { orderId: order.id, buyerUserId: user.uid, sellerId: product.sellerId }
   }, { idempotencyKey: `globalmarket-order-${order.id}` });
   order = await prisma.order.update({ where: { id: order.id }, data: { stripePaymentIntentId: intent.id }});
  }
  if (!intent.client_secret) return res.status(502).json({ error: 'Stripe did not return a payment client secret' });
  return res.status(201).json({ orderId: order.id, clientSecret: intent.client_secret,
   amountMinor: order.amountMinor, platformFeeMinor: order.platformFeeMinor, currency: order.currency });
 } catch { return res.status(502).json({ error: 'Unable to create checkout payment' }); }
});

app.get('/api/orders/:orderId', requireFirebaseUser, async (req, res) => {
 const orderId = Array.isArray(req.params.orderId) ? req.params.orderId[0] : req.params.orderId;
 const order = await prisma.order.findUnique({ where: { id: orderId }, include: { refunds: true } });
 if (!order) return res.status(404).json({ error: 'Order not found' });
 if (order.buyerUserId !== req.firebaseUser!.uid && !isAdmin(req.firebaseUser)) return res.status(403).json({ error: 'Not authorized to view this order' });
 return res.json(order);
});

app.post('/api/admin/orders/:orderId/refunds', requireFirebaseUser, requireAdmin, async (req, res) => {
 const parsed = refundSchema.safeParse(req.body);
 if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
 const orderId = Array.isArray(req.params.orderId) ? req.params.orderId[0] : req.params.orderId;
 const order = await prisma.order.findUnique({ where: { id: orderId } });
 if (!order || !order.stripePaymentIntentId) return res.status(404).json({ error: 'Paid order not found' });
 if (!['PAID', 'PARTIALLY_REFUNDED'].includes(order.status)) return res.status(409).json({ error: 'Order is not refundable in its current state' });
 const remaining = order.amountMinor - order.refundedAmountMinor;
 const amountMinor = parsed.data.amountMinor ?? remaining;
 if (amountMinor <= 0 || amountMinor > remaining) return res.status(400).json({ error: 'Refund amount exceeds the refundable balance' });
 const idempotencyKey = `globalmarket-refund-${order.id}-${parsed.data.requestId}`;
 try {
  let refund = await prisma.refund.findUnique({ where: { idempotencyKey }});
  if (!refund) refund = await prisma.refund.create({ data: {
   orderId: order.id, amountMinor, currency: order.currency, reason: parsed.data.reason,
   idempotencyKey, status: 'REQUESTED'
  }});
  if (refund.amountMinor !== amountMinor) return res.status(409).json({ error: 'Refund request ID was already used with a different amount' });
  if (refund.stripeRefundId) return res.json({ refundId: refund.id, stripeRefundId: refund.stripeRefundId, status: refund.status });
  const stripeRefund = await stripe.refunds.create({
   payment_intent: order.stripePaymentIntentId, amount: refund.amountMinor,
   reverse_transfer: true, refund_application_fee: true, reason: 'requested_by_customer',
   metadata: { orderId: order.id, refundId: refund.id, requestReason: parsed.data.reason ?? '' }
  }, { idempotencyKey });
  const saved = await prisma.refund.update({ where: { id: refund.id }, data: {
   stripeRefundId: stripeRefund.id, status: mapRefundStatus(stripeRefund.status)
  }});
  return res.status(202).json({ refundId: saved.id, stripeRefundId: saved.stripeRefundId, status: saved.status });
 } catch { return res.status(502).json({ error: 'Unable to submit refund to Stripe; retry with the same requestId' }); }
});

function mapRefundStatus(status: Stripe.Refund.Status | null | undefined): RefundStatus {
 if (status === 'succeeded') return 'SUCCEEDED';
 if (status === 'failed' || status === 'canceled') return 'FAILED';
 return 'PENDING';
}
function isAdmin(claims: Request['firebaseUser'] | undefined) {
 const roles = claims?.roles;
 return claims?.admin === true || claims?.role === 'admin' || (Array.isArray(roles) && roles.includes('admin'));
}

export async function processStripeEvent(event: Stripe.Event) {
 await prisma.$transaction(async tx => {
  const inserted = await tx.stripeWebhookEvent.createMany({ data: [{ id: event.id, type: event.type, attempts: 1 }], skipDuplicates: true });
  if (inserted.count === 0) return;
  if (event.type === 'account.updated') {
   const account = event.data.object as Stripe.Account;
   await tx.seller.updateMany({ where: { stripeAccountId: account.id }, data: {
    stripeDetailsSubmitted: Boolean(account.details_submitted), stripeChargesEnabled: Boolean(account.charges_enabled),
    stripePayoutsEnabled: Boolean(account.payouts_enabled),
    status: account.payouts_enabled && account.details_submitted ? 'ACTIVE' : 'RESTRICTED'
   }});
  } else if (event.type === 'payment_intent.succeeded') {
   const intent = event.data.object as Stripe.PaymentIntent;
   await tx.order.updateMany({ where: { stripePaymentIntentId: intent.id }, data: { status: 'PAID' }});
  } else if (event.type === 'payment_intent.payment_failed' || event.type === 'payment_intent.canceled') {
   const intent = event.data.object as Stripe.PaymentIntent;
   await tx.order.updateMany({ where: { stripePaymentIntentId: intent.id, status: 'PENDING' }, data: {
    status: event.type === 'payment_intent.canceled' ? 'CANCELLED' : 'FAILED'
   }});
  } else if (event.type === 'charge.refunded') {
   const charge = event.data.object as Stripe.Charge;
   const paymentIntentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
   if (paymentIntentId) {
    const order = await tx.order.findFirst({ where: { stripePaymentIntentId: paymentIntentId }});
    if (order) {
     const refunded = Math.min(charge.amount_refunded, order.amountMinor);
     await tx.order.update({ where: { id: order.id }, data: {
      refundedAmountMinor: refunded, status: refunded >= order.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED'
     }});
    }
   }
   for (const stripeRefund of charge.refunds?.data ?? []) {
    await tx.refund.updateMany({ where: { stripeRefundId: stripeRefund.id }, data: { status: mapRefundStatus(stripeRefund.status) }});
   }
  } else if (event.type === 'refund.updated') {
   const stripeRefund = event.data.object as Stripe.Refund;
   await tx.refund.updateMany({ where: { stripeRefundId: stripeRefund.id }, data: { status: mapRefundStatus(stripeRefund.status) }});
  }
  await tx.stripeWebhookEvent.update({ where: { id: event.id }, data: { processedAt: new Date() }});
 });
}

if (require.main === module) app.listen(env.PORT, () => console.log(`GlobalMarket Pro API listening on ${env.PORT}`));
