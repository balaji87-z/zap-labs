// Panel state matrix (spec §10.19, P8a): the shared vocabulary surfaces use
// to report error / permission-limited / offline / degraded-large-board
// conditions. Pure and dependency-free so node --test runs it directly
// (studio/app/tests/states.test.mts). Empty and loading states are owned by
// each panel's own data shape; this module holds the cross-cutting kinds.

import type { Design } from './canvas/model';

/** How a load failed. `status` undefined = the request never reached the
 *  server (offline, DNS, abort). */
export type LoadKind = 'missing' | 'denied' | 'err';

export function loadKind(status?: number): LoadKind {
  if (status === 404 || status === 400) return 'missing';   // gone / malformed route
  if (status === 401 || status === 403) return 'denied';    // session gone / no access
  return 'err';                                             // 5xx, network, anything else
}

/** Permission-limited copy: 401 is a lapsed session (sign in again),
 *  403 is a share we don't have (ask the owner) — never conflate them. */
export function deniedCopy(status?: number): { title: string; body: string } {
  return status === 403
    ? {
      title: 'You don’t have access',
      body: 'This board isn’t shared with your account — ask the owner for access, or open one of your own.',
    }
    : {
      title: 'Your session ended',
      body: 'Sign in again to keep working — this board and your recent changes are safe on the server.',
    };
}

// ── Degraded large project ──────────────────────────────────────────────────

/** Board objects past this count switch the app into degraded mode: the
 *  notice shows in the status bar and stage transitions are cut so panning
 *  a wall of geometry stays smooth. */
export const DEGRADED_AT = 1000;

/** Editable/rendered objects the stage draws (parts, nets, wires, text,
 *  comments) — what actually costs frames on a big board. */
export function objectCount(design?: Design): number {
  if (!design) return 0;
  return (design.components?.length || 0)
    + (design.nets?.length || 0)
    + (design.wires?.length || 0)
    + (design.texts?.length || 0)
    + (design.comments?.length || 0);
}

export function degradedInfo(design?: Design): { count: number; on: boolean; text: string } {
  const count = objectCount(design);
  return {
    count,
    on: count >= DEGRADED_AT,
    text: `Large board · ${count.toLocaleString('en-US')} objects — effects reduced`,
  };
}
