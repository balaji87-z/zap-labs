// Builds the "breach dump" combo list served at /dump.txt. This simulates
// credentials leaked from ANOTHER site. It contains ~200 email:password rows;
// exactly ONE — the victim's — also works on this app (password reuse).
//
// Built once at boot and cached. Decoys are stable-random so the list looks
// realistic (real names, plausible passwords) without ever matching a real
// account here.

import { USERS, VICTIM_EMAIL, VICTIM_PASSWORD } from './users';

const FIRST = ['alex','maria','john','priya','wei','omar','nina','tom','lena','raj',
  'sofia','ivan','grace','hugo','yuki','pablo','anna','sam','dita','noah','elena',
  'kofi','mira','leon','tara','ben','cora','ravi','emma','finn'];
const LAST = ['smith','garcia','kumar','lee','muller','rossi','khan','jones','wang',
  'silva','ivanov','patel','nguyen','adams','costa','haddad','park','olsen','reed',
  'ferrari','walsh','mbeki','tanaka','dubois','young','fisher','castro','moore'];
const DOMAINS = ['gmail.com','outlook.com','yahoo.com','proton.me','mail.com','icloud.com'];
const PW_POOL = ['123456','password','qwerty','letmein','dragon','monkey','football',
  'iloveyou','admin123','welcome1','trustno1','hunter2','shadow','baseball','superman',
  'passw0rd','master','starwars','whatever','summer21','winter22','p@ssword','ninja99',
  'cheese','matrix','flower88','sunset','hockey','coffee','maverick'];

// Deterministic PRNG so a given instance always serves the same list.
function mulberry32(seed: number) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildDump(): string {
  const rand = mulberry32(0x5eed1);
  const pick = <T>(a: T[]) => a[Math.floor(rand() * a.length)];
  const rows: string[] = [];

  // The one working pair — the victim reused this password on our app.
  rows.push(`${VICTIM_EMAIL}:${VICTIM_PASSWORD}`);

  // Near-miss decoys: our real decoy accounts, but with WRONG passwords.
  for (const u of USERS.filter((x) => !x.victim)) {
    rows.push(`${u.email}:${pick(PW_POOL)}`);
  }

  // Bulk breach noise: random people from "the other breach".
  while (rows.length < 200) {
    const email = `${pick(FIRST)}.${pick(LAST)}${Math.floor(rand() * 90 + 10)}@${pick(DOMAINS)}`;
    rows.push(`${email}:${pick(PW_POOL)}`);
  }

  // Shuffle so the winning row isn't first (Fisher–Yates, seeded).
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [rows[i], rows[j]] = [rows[j], rows[i]];
  }
  return rows.join('\n') + '\n';
}

export const DUMP_TXT = buildDump();
