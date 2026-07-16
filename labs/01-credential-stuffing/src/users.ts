// In-memory user store, seeded at boot. Exactly one account (the victim) reused
// a password that also appears in the leaked breach dump (see dump.ts) — that is
// the single credential-stuffing hit. Everything else is a decoy that fails here.

export interface User {
  email: string;
  password: string;
  victim: boolean;
  displayName: string;
}

// The victim's password is deliberately weak/common ("easy" lab) but ONLY the
// victim account accepts it — the lesson is password *reuse*, not brute force.
export const VICTIM_EMAIL = 'j.reyes@corp.local';
export const VICTIM_PASSWORD = 'sunshine';

// Decoy accounts exist on this app but their real passwords are NOT in the dump,
// so replaying the dump never logs them in.
export const USERS: User[] = [
  { email: VICTIM_EMAIL, password: VICTIM_PASSWORD, victim: true, displayName: 'Jordan Reyes' },
  { email: 'a.chen@corp.local', password: 'Q7!vmZ2pLx', victim: false, displayName: 'Amy Chen' },
  { email: 'm.okafor@corp.local', password: 'r9$Kd0wneT', victim: false, displayName: 'Musa Okafor' },
  { email: 's.novak@corp.local', password: 'Bx4^tGh1Qa', victim: false, displayName: 'Sara Novak' },
  { email: 'd.abbas@corp.local', password: 'Zp2&Ln8yWc', victim: false, displayName: 'Dana Abbas' },
  { email: 'l.moreau@corp.local', password: 'Jf6*Rt3kMv', victim: false, displayName: 'Luc Moreau' },
];

const BY_EMAIL = new Map(USERS.map((u) => [u.email.toLowerCase(), u]));

/** Returns the user iff the email+password pair is valid on THIS app. */
export function authenticate(email: string, password: string): User | null {
  const u = BY_EMAIL.get(String(email || '').trim().toLowerCase());
  if (!u) return null;
  return u.password === password ? u : null;
}

export function findByEmail(email: string): User | null {
  return BY_EMAIL.get(String(email || '').trim().toLowerCase()) || null;
}
