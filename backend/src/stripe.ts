import Stripe from 'stripe';
import { env } from './config';
export const stripe = new Stripe(env.STRIPE_SECRET_KEY);
export async function createSellerAccount(input: { userId: string; email: string; country: string }) {
 return stripe.accounts.create({
  type: 'express', country: input.country.toUpperCase(), email: input.email,
  capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
  settings: { payouts: { schedule: { interval: 'daily' } } },
  metadata: { product: 'GlobalMarket Pro', firebase_uid: input.userId }
 }, { idempotencyKey: `globalmarket-seller-${input.userId}` });
}
export async function createSellerOnboardingLink(accountId: string) {
 return stripe.accountLinks.create({
  account: accountId,
  refresh_url: `${env.APP_BASE_URL}/seller/onboarding/refresh`,
  return_url: `${env.APP_BASE_URL}/seller/onboarding/complete`,
  type: 'account_onboarding'
 });
}
export async function getSellerAccount(accountId: string) { return stripe.accounts.retrieve(accountId); }
