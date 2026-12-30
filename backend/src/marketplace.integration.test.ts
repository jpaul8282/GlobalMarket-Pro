import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { PrismaClient } from '@prisma/client';
import type Stripe from 'stripe';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://globalmarket:local-dev-only@localhost:5432/globalmarket';
process.env.STRIPE_SECRET_KEY ??= 'sk_test_integration_placeholder';
process.env.STRIPE_WEBHOOK_CONNECT_SECRET ??= 'whsec_connect_test';
process.env.STRIPE_WEBHOOK_PLATFORM_SECRET ??= 'whsec_platform_test';
process.env.APP_BASE_URL ??= 'https://marketplace.test';
process.env.API_BASE_URL ??= 'https://api.marketplace.test';
process.env.PLATFORM_FEE_BPS ??= '1000';

vi.mock('./auth', () => ({
 requireFirebaseUser: (req: any, _res: any, next: any) => {
  req.firebaseUser = { uid: req.header('x-test-uid') ?? 'buyer-test', email: 'buyer@example.test', email_verified: true };
  next();
 },
 requireAdmin: (req: any, res: any, next: any) => req.header('x-test-admin') === 'true'
  ? next() : res.status(403).json({ error: 'Administrator role required' })
}));
vi.mock('./stripe', () => ({
 stripe: {
  paymentIntents: { create: vi.fn(), retrieve: vi.fn() },
  refunds: { create: vi.fn() },
  webhooks: { constructEvent: vi.fn() }
 },
 createSellerAccount: vi.fn(), createSellerOnboardingLink: vi.fn(), getSellerAccount: vi.fn()
}));

const prisma = new PrismaClient();
let app: Express;
let processStripeEvent: (event: Stripe.Event) => Promise<void>;
let stripe: typeof import('./stripe').stripe;
let stripeModule: typeof import('./stripe');
let sellerId: string;
let productId: string;

describe('marketplace PostgreSQL integration', () => {
 beforeAll(async () => {
  await prisma.$connect();
  const server = await import('./server');
  stripeModule = await import('./stripe');
  app = server.app;
  processStripeEvent = server.processStripeEvent;
  stripe = stripeModule.stripe;
 });
 beforeEach(async () => {
  await prisma.stripeWebhookEvent.deleteMany();
  await prisma.refund.deleteMany();
  await prisma.order.deleteMany();
  await prisma.product.deleteMany();
  await prisma.seller.deleteMany();
  const seller = await prisma.seller.create({ data: {
   userId: 'seller-test', email: 'seller@example.test', country: 'NL', stripeAccountId: 'acct_test_seller',
   status: 'ACTIVE', stripeChargesEnabled: true, stripePayoutsEnabled: true, stripeDetailsSubmitted: true
  }});
  sellerId = seller.id;
  const product = await prisma.product.create({ data: {
   sellerId, title: 'Integration test item', currency: 'eur', priceMinor: 2500
  }});
  productId = product.id;
  vi.mocked(stripe.paymentIntents.create).mockReset();
  vi.mocked(stripe.paymentIntents.retrieve).mockReset();
  vi.mocked(stripe.refunds.create).mockReset();
  vi.mocked(stripeModule.createSellerAccount).mockReset();
  vi.mocked(stripeModule.createSellerOnboardingLink).mockReset();
 });
 afterAll(async () => { await prisma.$disconnect(); });

 it('creates a seller record from verified Firebase identity and returns Stripe-hosted onboarding', async () => {
  vi.mocked(stripeModule.createSellerAccount).mockImplementation(async () => ({ id: 'acct_new_seller' } as any));
  vi.mocked(stripeModule.createSellerOnboardingLink).mockImplementation(async () => ({
   url: 'https://connect.stripe.com/setup/test-link'
  } as any));
  const response = await request(app).post('/api/sellers/onboard').set('x-test-uid', 'new-seller-user')
   .send({ country: 'NL' });
  expect(response.status).toBe(200);
  expect(response.body.onboardingUrl).toBe('https://connect.stripe.com/setup/test-link');
  const seller = await prisma.seller.findUnique({ where: { userId: 'new-seller-user' }});
  expect(seller?.stripeAccountId).toBe('acct_new_seller');
  expect(seller?.payoutSchedule).toBe('daily');
  expect(stripeModule.createSellerAccount).toHaveBeenCalledWith({
   userId: 'new-seller-user', email: 'buyer@example.test', country: 'NL'
  });
 });

 it('uses the database price and records the platform fee on a destination checkout', async () => {
  vi.mocked(stripe.paymentIntents.create).mockImplementation(async () => ({
   id: 'pi_test_1', client_secret: 'pi_test_1_secret', amount: 5000, currency: 'eur'
  } as any));
  const response = await request(app).post('/api/orders/checkout').set('x-test-uid', 'buyer-test')
   .send({ productId, quantity: 2, requestId: 'b6f08d7e-6c8b-4c0a-a111-9a9e49f0a100' });
  expect(response.status).toBe(201);
  expect(response.body.amountMinor).toBe(5000);
  expect(response.body.platformFeeMinor).toBe(500);
  expect(stripe.paymentIntents.create).toHaveBeenCalledWith(expect.objectContaining({
   amount: 5000, application_fee_amount: 500, transfer_data: { destination: 'acct_test_seller' }
  }), expect.objectContaining({ idempotencyKey: expect.stringContaining('globalmarket-order-') }));
  const order = await prisma.order.findUnique({ where: { id: response.body.orderId }});
  expect(order?.status).toBe('PENDING');
  expect(order?.platformFeeMinor).toBe(500);
 });

 it('marks a paid order once using a transactionally deduplicated webhook', async () => {
  const order = await prisma.order.create({ data: {
   sellerId, productId, buyerUserId: 'buyer-test', checkoutRequestId: 'buyer-test:webhook',
   quantity: 1, currency: 'eur', amountMinor: 2500, platformFeeMinor: 250, stripePaymentIntentId: 'pi_webhook_1'
  }});
  const event = { id: 'evt_payment_succeeded_1', type: 'payment_intent.succeeded', data: { object: { id: 'pi_webhook_1' }}} as unknown as Stripe.Event;
  await processStripeEvent(event);
  await processStripeEvent(event);
  expect((await prisma.order.findUnique({ where: { id: order.id }}))?.status).toBe('PAID');
  expect(await prisma.stripeWebhookEvent.count({ where: { id: event.id }})).toBe(1);
  expect((await prisma.stripeWebhookEvent.findUnique({ where: { id: event.id }}))?.processedAt).not.toBeNull();
 });

 it('creates a partial refund that reverses the connected transfer and application fee', async () => {
  const order = await prisma.order.create({ data: {
   sellerId, productId, buyerUserId: 'buyer-test', checkoutRequestId: 'buyer-test:refund',
   quantity: 1, currency: 'eur', amountMinor: 2500, platformFeeMinor: 250, stripePaymentIntentId: 'pi_refund_1', status: 'PAID'
  }});
  vi.mocked(stripe.refunds.create).mockImplementation(async () => ({
   id: 're_test_1', status: 'pending', amount: 1000
  } as any));
  const response = await request(app).post(`/api/admin/orders/${order.id}/refunds`).set('x-test-admin', 'true')
   .send({ requestId: 'b6f08d7e-6c8b-4c0a-a111-9a9e49f0a101', amountMinor: 1000, reason: 'integration test' });
  expect(response.status).toBe(202);
  expect(stripe.refunds.create).toHaveBeenCalledWith(expect.objectContaining({
   payment_intent: 'pi_refund_1', amount: 1000, reverse_transfer: true, refund_application_fee: true
  }), expect.objectContaining({ idempotencyKey: expect.stringContaining('globalmarket-refund-') }));
  expect((await prisma.refund.findUnique({ where: { id: response.body.refundId }}))?.status).toBe('PENDING');
 });

 it('reconciles partial refund totals from the Stripe charge.refunded webhook', async () => {
  const order = await prisma.order.create({ data: {
   sellerId, productId, buyerUserId: 'buyer-test', checkoutRequestId: 'buyer-test:refund-webhook',
   quantity: 1, currency: 'eur', amountMinor: 2500, platformFeeMinor: 250,
   stripePaymentIntentId: 'pi_refund_webhook', status: 'PAID'
  }});
  await prisma.refund.create({ data: {
   orderId: order.id, amountMinor: 1000, currency: 'eur',
   idempotencyKey: 'refund-webhook-idempotency', stripeRefundId: 're_webhook_1', status: 'PENDING'
  }});
  const event = {
   id: 'evt_charge_refunded_1', type: 'charge.refunded',
   data: { object: {
    payment_intent: 'pi_refund_webhook', amount_refunded: 1000,
    refunds: { data: [{ id: 're_webhook_1', status: 'succeeded' }] }
   }}
  } as unknown as Stripe.Event;
  await processStripeEvent(event);
  const updatedOrder = await prisma.order.findUnique({ where: { id: order.id }});
  const updatedRefund = await prisma.refund.findUnique({ where: { stripeRefundId: 're_webhook_1' }});
  expect(updatedOrder?.refundedAmountMinor).toBe(1000);
  expect(updatedOrder?.status).toBe('PARTIALLY_REFUNDED');
  expect(updatedRefund?.status).toBe('SUCCEEDED');
 });

 it('blocks refunds unless the requester is an administrator', async () => {
  const order = await prisma.order.create({ data: {
   sellerId, productId, buyerUserId: 'buyer-test', checkoutRequestId: 'buyer-test:denied',
   quantity: 1, currency: 'eur', amountMinor: 2500, platformFeeMinor: 250, stripePaymentIntentId: 'pi_refund_2', status: 'PAID'
  }});
  const response = await request(app).post(`/api/admin/orders/${order.id}/refunds`)
   .send({ requestId: 'b6f08d7e-6c8b-4c0a-a111-9a9e49f0a102' });
  expect(response.status).toBe(403);
 });
});
