import { logger } from './logger.js';

// Server-stamped audit trail: the user_id is taken from the cookie session
// server-side, never from client input — a caller can't file events as someone
// else. Actions are allowlisted and metadata size-capped by POST /api/audit.
export async function logAuditEvent(action, metadata = {}) {
  try {
    const res = await fetch('/api/audit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, metadata }),
    });
    if (!res.ok) {
      logger.warn('Audit log failed', { status: res.status });
    }
  } catch (err) {
    logger.warn('Audit log error', { error: err.message });
  }
}

export async function getAuditLogs(limit = 50) {
  // No server read endpoint (audit rows are write-only from clients; reads are
  // service-role). Kept for API compatibility — resolves empty.
  void limit;
  return [];
}
