// Hardware Lab API — projects CRUD, components, nets, validation, AI.
// Mounted under /api/hardware. Follows existing ZAP-LABS conventions:
// {ok,…} responses, safeIdParam, service-role writes, rate-limited mutations.
const express = require('express');
const { rateLimiter } = require('./ratelimit');

const mutationLimiter = rateLimiter({ windowMs: 60_000, max: 60 });

// ── helpers ──────────────────────────────────────────────────────────────────

function safeIdParam(v) {
  const s = String(v ?? '');
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}

function publicView(p) {
  if (!p) return null;
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    mode: p.mode,
    targetPlatform: p.target_platform,
    powerSource: p.power_source,
    design: p.design,
    revision: p.revision,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

const VALID_MODES = ['ai_assisted', 'manual', 'hybrid'];
const VALID_PLATFORMS = ['esp32', 'arduino', 'generic'];
const VALID_POWER = ['usb', 'battery', 'external'];

function validateEnum(value, valid, field) {
  if (value !== undefined && !valid.includes(value)) {
    return `Invalid ${field}: must be one of ${valid.join(', ')}`;
  }
  return null;
}

function validateDesign(design) {
  if (design === undefined) return null;
  if (design === null || typeof design !== 'object' || Array.isArray(design)) {
    return 'design must be an object';
  }
  return null;
}

// ── router factory ───────────────────────────────────────────────────────────

module.exports = function hardwareRoutes(resolveUserId, { SUPABASE_URL, SERVICE_KEY } = {}) {
  const r = express.Router();

  const auth = async (req, res) => {
    try {
      const userId = await resolveUserId(req);
      if (!userId) { res.status(401).json({ ok: false, error: 'Sign in to use Hardware Lab' }); return null; }
      return userId;
    } catch (e) {
      console.error('[hardware] auth error:', e.message);
      res.status(500).json({ ok: false, error: 'Auth failed: ' + e.message });
      return null;
    }
  };

  const sb = () => ({
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    'Content-Type': 'application/json',
  });

  // ── projects ──────────────────────────────────────────────────────────────

  r.get('/projects', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?user_id=eq.${userId}&order=updated_at.desc&limit=100`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] list failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true, projects: (data || []).map(publicView) });
    } catch (e) {
      console.error('[hardware] list exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load projects: ' + e.message });
    }
  });

  r.post('/projects', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const { name, description, mode, targetPlatform, powerSource } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ ok: false, error: 'Name is required' });
    }
    const modeErr = validateEnum(mode, VALID_MODES, 'mode');
    const platformErr = validateEnum(targetPlatform, VALID_PLATFORMS, 'targetPlatform');
    const powerErr = validateEnum(powerSource, VALID_POWER, 'powerSource');
    if (modeErr || platformErr || powerErr) {
      return res.status(400).json({ ok: false, error: modeErr || platformErr || powerErr });
    }
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects`,
        {
          method: 'POST',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({
            user_id: userId,
            name: name.trim(),
            description: description || '',
            mode: mode || 'manual',
            target_platform: targetPlatform || 'esp32',
            power_source: powerSource || 'usb',
            design: {},
            revision: 1,
          }),
        },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] create failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true, project: publicView(data[0]) });
    } catch (e) {
      console.error('[hardware] create exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to create project: ' + e.message });
    }
  });

  r.get('/projects/:id', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&limit=1`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] get failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      res.json({ ok: true, project: publicView(data[0]) });
    } catch (e) {
      console.error('[hardware] get exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load project: ' + e.message });
    }
  });

  r.patch('/projects/:id', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { name, description, mode, targetPlatform, powerSource, design } = req.body || {};
    const designErr = validateDesign(design);
    const modeErr = validateEnum(mode, VALID_MODES, 'mode');
    const platformErr = validateEnum(targetPlatform, VALID_PLATFORMS, 'targetPlatform');
    const powerErr = validateEnum(powerSource, VALID_POWER, 'powerSource');
    if (designErr || modeErr || platformErr || powerErr) {
      return res.status(400).json({ ok: false, error: designErr || modeErr || platformErr || powerErr });
    }
    const updates = { updated_at: new Date().toISOString() };
    if (name !== undefined) updates.name = String(name).trim();
    if (description !== undefined) updates.description = String(description);
    if (mode !== undefined) updates.mode = String(mode);
    if (targetPlatform !== undefined) updates.target_platform = String(targetPlatform);
    if (powerSource !== undefined) updates.power_source = String(powerSource);
    if (design !== undefined) updates.design = design;
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}`,
        {
          method: 'PATCH',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify(updates),
        },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] update failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      res.json({ ok: true, project: publicView(data[0]) });
    } catch (e) {
      console.error('[hardware] update exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to update project: ' + e.message });
    }
  });

  r.delete('/projects/:id', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}`,
        { method: 'DELETE', headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] delete failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true });
    } catch (e) {
      console.error('[hardware] delete exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to delete project: ' + e.message });
    }
  });

  // ── component catalog ─────────────────────────────────────────────────────

  r.get('/components', async (req, res) => {
    // Public catalog — no auth required (RLS allows public read)
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_component_catalog?order=category.asc,name.asc&limit=500`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] catalog failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true, components: data || [] });
    } catch (e) {
      console.error('[hardware] catalog exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load catalog: ' + e.message });
    }
  });

  // ── nets ──────────────────────────────────────────────────────────────────

  r.post('/projects/:id/nets', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { name, connections } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ ok: false, error: 'Net name is required' });
    }
    if (connections !== undefined && !Array.isArray(connections)) {
      return res.status(400).json({ ok: false, error: 'connections must be an array' });
    }
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_nets`,
        {
          method: 'POST',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({
            project_id: id,
            name: name.trim(),
            connections: connections || [],
          }),
        },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] net create failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true, net: data[0] });
    } catch (e) {
      console.error('[hardware] net create exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to create net: ' + e.message });
    }
  });

  r.delete('/projects/:id/nets/:netId', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    const netId = safeIdParam(req.params.netId);
    if (!id || !netId) return res.status(400).json({ ok: false, error: 'Invalid id' });
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_nets?id=eq.${netId}&project_id=eq.${id}`,
        { method: 'DELETE', headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] net delete failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true });
    } catch (e) {
      console.error('[hardware] net delete exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to delete net: ' + e.message });
    }
  });

  // ── validation ────────────────────────────────────────────────────────────

  r.get('/projects/:id/validation', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_validations?project_id=eq.${id}&order=created_at.desc&limit=100`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] validation failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true, validations: data || [] });
    } catch (e) {
      console.error('[hardware] validation exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load validations: ' + e.message });
    }
  });

  // ── AI propose/apply ─────────────────────────────────────────────────────────

  const { propose, validateProposal } = require('./hardware-ai');

  r.post('/projects/:id/ai/propose', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { prompt } = req.body || {};
    try {
      const proposal = await propose(prompt, { targetPlatform: 'esp32' });
      const validation = validateProposal(proposal);
      if (!validation.valid) {
        return res.status(400).json({ ok: false, error: 'Invalid proposal: ' + validation.errors.join(', ') });
      }
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_ai_changes`,
        {
          method: 'POST',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({ project_id: id, change_set: proposal, status: 'pending' }),
        },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] ai propose failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({ ok: true, proposal: data[0] });
    } catch (e) {
      console.error('[hardware] ai propose exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to create proposal: ' + e.message });
    }
  });

  r.post('/projects/:id/ai/apply', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { changeId } = req.body || {};
    if (!changeId) return res.status(400).json({ ok: false, error: 'changeId is required' });
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_ai_changes?id=eq.${changeId}&project_id=eq.${id}`,
        {
          method: 'PATCH',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({ status: 'applied' }),
        },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] ai apply failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Change not found' });
      res.json({ ok: true, change: data[0] });
    } catch (e) {
      console.error('[hardware] ai apply exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to apply change: ' + e.message });
    }
  });

  return r;
};
