import { beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

process.env.FIREBASE_PROJECT_ID = 'demo-globalmarketpro';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';

let app: express.Express;
let uid = '';
let token = '';
const email = 'marketplace-auth-test@example.test';
const password = 'Test-Only-Password-123!';

async function signIn() {
 const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, returnSecureToken: true })
 });
 if (!response.ok) throw new Error(`Firebase Auth Emulator sign-in failed: ${response.status} ${await response.text()}`);
 return (await response.json() as { idToken: string }).idToken;
}

describe('Firebase Auth Emulator token verification', () => {
 beforeAll(async () => {
  const appInstance = initializeApp({ projectId: 'demo-globalmarketpro' });
  const adminAuth = getAuth(appInstance);
  const user = await adminAuth.createUser({ email, password, emailVerified: true });
  uid = user.uid;
  token = await signIn();
  const { requireFirebaseUser, requireAdmin } = await import('./auth');
  app = express();
  app.get('/whoami', requireFirebaseUser, (req, res) => res.json({
   uid: req.firebaseUser?.uid, email: req.firebaseUser?.email, emailVerified: req.firebaseUser?.email_verified
  }));
  app.get('/admin', requireFirebaseUser, requireAdmin, (_req, res) => res.json({ ok: true }));
 });
 it('verifies an emulator-issued Firebase ID token and derives the UID', async () => {
  const response = await request(app).get('/whoami').set('Authorization', `Bearer ${token}`);
  expect(response.status).toBe(200);
  expect(response.body.uid).toBe(uid);
  expect(response.body.emailVerified).toBe(true);
 });
 it('rejects invalid bearer tokens', async () => {
  const response = await request(app).get('/whoami').set('Authorization', 'Bearer invalid-token');
  expect(response.status).toBe(401);
 });
 it('enforces administrator custom claims in a newly issued token', async () => {
  await getAuth().setCustomUserClaims(uid, { admin: true });
  token = await signIn();
  const response = await request(app).get('/admin').set('Authorization', `Bearer ${token}`);
  expect(response.status).toBe(200);
 });
});
