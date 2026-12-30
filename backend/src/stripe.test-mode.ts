import { createSellerAccount, createSellerOnboardingLink } from './stripe';

async function main() {
  const account = await createSellerAccount({
    userId: process.env.STRIPE_TEST_SELLER_UID ?? 'globalmarket-pro-ci-test-seller',
    email: process.env.STRIPE_TEST_SELLER_EMAIL ?? 'ci-seller@globalmarketpro.test',
    country: 'NL'
  });
  const onboarding = await createSellerOnboardingLink(account.id);
  if (!onboarding.url.startsWith('https://')) throw new Error('Stripe onboarding link was not HTTPS');
  console.log(`Stripe test-mode Connect onboarding passed for account ${account.id}; onboarding URL intentionally redacted.`);
}

main().catch(error => {
  console.error('Stripe test-mode onboarding check failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
