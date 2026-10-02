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
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?user_id=eq.${userId}&order=updated_at.desc&limit=100`,
        { headers: sb() },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      res.json({ ok: true, projects: (data || []).map(publicView) });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to load projects' });
    }
  });

  r.post('/projects', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const { name, description, mode, targetPlatform, powerSource } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ ok: false, error: 'Name is required' });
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
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&limit=1`,
        { headers: sb() },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      res.json({ ok: true, project: publicView(data[0]) });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to load project' });
    }
  });

  r.patch('/projects/:id', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { name, description, mode, targetPlatform, powerSource, design } = req.body || {};
    const updates = { updated_at: new Date().toISOString() };
    if (name !== undefined) updates.name = String(name).trim();
    if (description !== undefined) updates.description = String(description);
    if (mode !== undefined) updates.mode = String(mode);
    if (targetPlatform !== undefined) updates.target_platform = String(targetPlatform);
    if (powerSource !== undefined) updates.power_source = String(powerSource);
    if (design !== undefined) updates.design = design;
    try {
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}`,
        {
          method: 'PATCH',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify(updates),
        },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      res.json({ ok: true, project: publicView(data[0]) });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to update project' });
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
    const userId = await auth(req, res);
    if (!userId) return;
    try {
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_component_catalog?order=category.asc,name.asc&limit=500`,
        { headers: sb() },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      res.json({ ok: true, components: data || [] });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to load catalog' });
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
    try {
      const { data, error } = await fetch(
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
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      res.json({ ok: true, net: data[0] });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to create net' });
    }
  });

  r.delete('/projects/:id/nets/:netId', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    const netId = safeIdParam(req.params.netId);
    if (!id || !netId) return res.status(400).json({ ok: false, error: 'Invalid id' });
    try {
      const { error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_nets?id=eq.${netId}&project_id=eq.${id}`,
        { method: 'DELETE', headers: sb() },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to delete net' });
    }
  });

  // ── validation ────────────────────────────────────────────────────────────

  r.get('/projects/:id/validation', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_validations?project_id=eq.${id}&order=created_at.desc&limit=100`,
        { headers: sb() },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      res.json({ ok: true, validations: data || [] });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to load validations' });
    }
  });

  // ── AI propose/apply (stub) ───────────────────────────────────────────────

  r.post('/projects/:id/ai/propose', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { prompt } = req.body || {};
    // Stub: return a structured proposal placeholder.
    // Real AI integration goes here later.
    const proposal = {
      project_requirements: { prompt: prompt || '' },
      components: [],
      connections: [],
      power_domains: [],
      firmware_targets: [],
      simulation_scenarios: [],
      pcb_constraints: [],
      assumptions: ['AI service not yet configured'],
      warnings: [],
      unresolved_questions: [],
    };
    try {
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_ai_changes`,
        {
          method: 'POST',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({ project_id: id, change_set: proposal, status: 'pending' }),
        },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      res.json({ ok: true, proposal: data[0] });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to create proposal' });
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
      const { data, error } = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_ai_changes?id=eq.${changeId}&project_id=eq.${id}`,
        {
          method: 'PATCH',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({ status: 'applied' }),
        },
      ).then(r => r.json());
      if (error) throw new Error(error.message);
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Change not found' });
      res.json({ ok: true, change: data[0] });
    } catch (e) {
      res.status(500).json({ ok: false, error: 'Failed to apply change' });
    }
  });

  return r;
};
