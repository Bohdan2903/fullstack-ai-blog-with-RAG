import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { googleConfig } from './auth.config.ts';

// Google sign-in, OpenID Connect with the authorization code flow:
//   1. /api/auth/google sends the browser to Google with `state` (against CSRF), a PKCE challenge
//      (so a stolen code is useless) and a `nonce` (ties the ID token to this sign-in);
//   2. Google sends it back to /api/auth/google/callback with a code;
//   3. the server exchanges the code (with the client secret and the PKCE verifier) for an ID token
//      and checks its signature against Google's keys, the audience, the issuer and the nonce.
// The HTTP calls and the key set are injectable, so tests run the real checks without Google.

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export interface GoogleClient {
  authUrl(params: { state: string; codeChallenge: string; nonce: string }): string;
  // Exchanges the code and returns the verified profile; throws on any failure.
  profile(code: string, codeVerifier: string, nonce: string): Promise<GoogleProfile>;
}

export const randomValue = () => randomBytes(32).toString('base64url');
export const codeChallenge = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

// Fetched once and cached by jose (Google rotates its keys; jose refetches on an unknown key id).
let googleKeys: JWTVerifyGetKey | undefined;

export function createGoogleClient({
  clientId,
  clientSecret,
  redirectUri,
  fetchFn = fetch,
  keys,
}: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchFn?: typeof fetch;
  keys?: JWTVerifyGetKey;
}): GoogleClient {
  return {
    authUrl({ state, codeChallenge: challenge, nonce }) {
      const url = new URL(AUTH_ENDPOINT);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      }).toString();
      return url.toString();
    },

    async profile(code, codeVerifier, nonce) {
      const res = await fetchFn(TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: codeVerifier,
        }),
      });
      if (!res.ok) throw new Error(`token endpoint answered ${res.status}`);
      const { id_token: idToken } = (await res.json()) as { id_token?: unknown };
      if (typeof idToken !== 'string') throw new Error('no id_token in the token response');

      googleKeys ??= createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
      const { payload } = await jwtVerify(idToken, keys ?? googleKeys, {
        issuer: ISSUERS,
        audience: clientId,
        algorithms: ['RS256'],
      });
      if (payload.nonce !== nonce) throw new Error('nonce mismatch');
      const { sub, email, email_verified: verified, name } = payload as Record<string, unknown>;
      if (typeof sub !== 'string' || !sub || typeof email !== 'string' || !email) throw new Error('ID token without sub or email');
      return {
        sub,
        email: email.trim().toLowerCase(),
        emailVerified: verified === true || verified === 'true',
        name: typeof name === 'string' ? name : '',
      };
    },
  };
}

let override: GoogleClient | undefined;

// The client for the configured Google app, or null when Google sign-in is not set up.
export function getGoogleClient(): GoogleClient | null {
  if (override) return override;
  const config = googleConfig();
  return config ? createGoogleClient(config) : null;
}

// Tests install a client with a fake token endpoint and a local key set.
export function setGoogleClient(client: GoogleClient | undefined) {
  override = client;
}
