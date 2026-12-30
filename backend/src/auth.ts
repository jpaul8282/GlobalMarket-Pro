import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { DecodedIdToken, getAuth } from 'firebase-admin/auth';
import { NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      firebaseUser?: DecodedIdToken;
    }
  }
}

function firebaseAuth() {
  if (getApps().length === 0) {
    const emulator = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
    initializeApp({
      ...(!emulator ? { credential: applicationDefault() } : {}),
      ...(process.env.FIREBASE_PROJECT_ID ? { projectId: process.env.FIREBASE_PROJECT_ID } : {})
    });
  }
  return getAuth();
}

export async function requireFirebaseUser(req: Request, res: Response, next: NextFunction) {
  const header = req.header('authorization');
  const match = header?.match(/^Bearer\s+(.+)$/i);
  if (!match) return res.status(401).json({ error: 'A Firebase ID token is required' });

  try {
    req.firebaseUser = await firebaseAuth().verifyIdToken(match[1], true);
    return next();
  } catch {
    return res.status(401).json({ error: 'Firebase ID token is invalid, expired or revoked' });
  }
}

export function hasAdminRole(claims: DecodedIdToken | undefined) {
  const roles = claims?.roles;
  return claims?.admin === true || claims?.role === 'admin' ||
    (Array.isArray(roles) && roles.includes('admin'));
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const claims = req.firebaseUser;
  const isAdmin = hasAdminRole(claims);
  if (!claims) return res.status(401).json({ error: 'Authentication required' });
  if (!isAdmin) return res.status(403).json({ error: 'Administrator role required' });
  return next();
}
