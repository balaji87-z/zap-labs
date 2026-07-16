// Minimal, self-contained CAPTCHA for SEC_LEVEL=high. No third-party service, so
// the container stays offline/isolated. A simple arithmetic challenge: the token
// carries the expected answer, HMAC-signed with a per-instance secret so the
// client can't forge it. Single-use (consumed on verify) to stop replay.

import crypto from 'crypto';

const SECRET = crypto.randomBytes(32);
const used = new Set<string>();

export interface Challenge {
  token: string;
  question: string;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', SECRET).update(payload).digest('hex').slice(0, 16);
}

/** Issue a fresh arithmetic challenge. */
export function issue(): Challenge {
  const a = Math.floor(Math.random() * 9) + 1;
  const b = Math.floor(Math.random() * 9) + 1;
  const answer = a + b;
  const nonce = crypto.randomBytes(6).toString('hex');
  const payload = `${answer}.${nonce}`;
  const token = `${payload}.${sign(payload)}`;
  return { token, question: `What is ${a} + ${b}?` };
}

/** Verify a submitted answer against its token. Consumes the token on success. */
export function verify(token: string, answer: string): boolean {
  if (!token || used.has(token)) return false;
  const parts = String(token).split('.');
  if (parts.length !== 3) return false;
  const [ans, nonce, mac] = parts;
  if (sign(`${ans}.${nonce}`) !== mac) return false;
  if (String(answer).trim() !== ans) return false;
  used.add(token);
  return true;
}
