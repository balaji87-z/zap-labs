import { supabase } from './supabase.js';
import { logger } from './logger.js';

export async function logAuditEvent(action, metadata = {}) {
  try {
    const { data: { user } } = await supabase.auth.getUser();

    const { error } = await supabase.from('audit_logs').insert({
      user_id: user?.id || null,
      action,
      metadata,
      user_agent: navigator.userAgent,
    });

    if (error) {
      logger.warn('Audit log failed', { error: error.message });
    }
  } catch (err) {
    logger.warn('Audit log error', { error: err.message });
  }
}

export async function getAuditLogs(limit = 50) {
  try {
    const { data, error } = await supabase
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    return data || [];
  } catch (err) {
    logger.error('Get audit logs failed', { error: err.message });
    return [];
  }
}
