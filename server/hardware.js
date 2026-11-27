// Hardware Lab API — projects CRUD, components, nets, validation, AI.
// Mounted under /api/studio (the legacy /api/hardware alias retired in P8g
// after parity sign-off). Follows existing ZAP-LABS conventions:
// {ok,…} responses, safeIdParam, service-role writes, rate-limited mutations.
const express = require('express');
const { rateLimiter } = require('./ratelimit');

const mutationLimiter = rateLimiter({ windowMs: 60_000, max: 60 });

// ── helpers ──────────────────────────────────────────────────────────────────

function safeIdParam(v) {
  const s = String(v ?? '');
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}

// Revision numbers in a path segment (P9a §9.5): positive integers only.
function safeRevParam(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 ? n : null;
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
    visibility: p.visibility || 'private',
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

const VALID_MODES = ['ai_assisted', 'manual', 'hybrid'];
const VALID_PLATFORMS = ['esp32', 'arduino', 'generic'];
const VALID_POWER = ['usb', 'battery', 'external'];
const VALID_VISIBILITY = ['private', 'public'];   // P5b gallery publish toggle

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

// Ground and supply names — as a net's name or a controller pin's.
const RAIL_NAME = /^(gnd|ground|vss|vcc|vdd|vin|3v3|3\.3v|5v|\+5v|\+3v3|power)$/i;

// Rules-based design checks (no LLM). Deterministic, safe on any input shape.
function computeValidations(design) {
  const comps = Array.isArray(design && design.components) ? design.components.filter(Boolean) : [];
  const nets = Array.isArray(design && design.nets) ? design.nets.filter(Boolean) : [];
  if (!comps.length) return [];
  const out = [];
  const typeOf = {};
  comps.forEach(c => { if (c && c.id) typeOf[c.id] = String(c.type || ''); });
  const connsOf = (n) => (n && Array.isArray(n.connections) ? n.connections : []);
  const hasKind = (re) => comps.some(c => re.test(String(c.type || '')));
  const netByName = (re) => nets.find(n => re.test(String(n.name || '')));
  const ctrlIds = new Set(comps.filter(c => /^(esp32|arduino-uno)$/.test(String(c.type))).map(c => c.id));

  out.push({ severity: 'info', category: 'summary', message: `${comps.length} components and ${nets.length} nets analyzed.` });

  const gnd = netByName(/^(gnd|ground|vss)$/i);
  if (!gnd) out.push({ severity: 'warning', category: 'power', message: 'No ground (GND) net found — connect all modules to a common ground.' });
  const pwr = netByName(/^(vcc|3v3|3\.3v|5v|vin|\+5v|\+3v3|power)$/i);
  if (!pwr) out.push({ severity: 'warning', category: 'power', message: 'No power rail (VCC / 3V3 / 5V) net found.' });

  // Controller pin reuse across nets = short risk
  const pinNets = {};
  nets.forEach(n => {
    connsOf(n).forEach(cn => {
      if (!cn || !ctrlIds.has(cn.componentId)) return;
      const key = cn.componentId + ':' + cn.pinId;
      (pinNets[key] = pinNets[key] || []).push(String(n.name || 'net'));
    });
  });
  Object.entries(pinNets).forEach(([key, names]) => {
    if (names.length > 1) {
      out.push({ severity: 'error', category: 'pins', message: `Controller pin ${key.split(':')[1]} is on multiple nets (${names.join(', ')}) — short risk.` });
    }
  });

  // LED without series resistor on the same net as a controller SIGNAL pin.
  // The controller's supply pins sharing a ground or power rail with an LED
  // leg is ordinary wiring, not an unprotected drive.
  nets.forEach(n => {
    if (RAIL_NAME.test(String(n.name || ''))) return;
    const conns = connsOf(n);
    const hasLed = conns.some(cn => cn && /^led$/.test(typeOf[cn.componentId] || ''));
    const hasRes = conns.some(cn => cn && /resistor/.test(typeOf[cn.componentId] || ''));
    const hasCtrl = conns.some(cn => cn && ctrlIds.has(cn.componentId) && !RAIL_NAME.test(String(cn.pinId || '')));
    if (hasLed && hasCtrl && !hasRes) {
      const ledConn = conns.find(cn => cn && /^led$/.test(typeOf[cn.componentId] || ''));
      out.push({ severity: 'warning', category: 'protection', message: `LED on net "${n.name}" has no series resistor — add one to limit current.`, netIds: [n.id], componentIds: ledConn ? [ledConn.componentId] : [] });
    }
  });

  // I2C device without a bus net
  if (hasKind(/^(oled-096|bmp280)$/) && !netByName(/^(sda|scl|i2c)$/i) && !nets.some(n => /i2c|sda|scl/i.test(String(n.name || '')))) {
    out.push({ severity: 'warning', category: 'protocol', message: 'I2C device present but no SDA/SCL (I2C) net was found.' });
  }
  // DHT sensor wiring sanity (info only)
  if (hasKind(/^(dht11|dht22)$/) && !nets.some(n => connsOf(n).some(cn => cn && /^(dht11|dht22)$/.test(typeOf[cn.componentId] || '')))) {
    out.push({ severity: 'info', category: 'protocol', message: 'DHT sensor is not wired to any net yet.' });
  }
  if (out.filter(v => v.severity === 'warning' || v.severity === 'error').length === 0) {
    out.push({ severity: 'info', category: 'summary', message: 'No issues found by the built-in checks.' });
  }
  return out;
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
    const { name, description, mode, targetPlatform, powerSource, design } = req.body || {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ ok: false, error: 'Name is required' });
    }
    const designErr = validateDesign(design);
    const modeErr = validateEnum(mode, VALID_MODES, 'mode');
    const platformErr = validateEnum(targetPlatform, VALID_PLATFORMS, 'targetPlatform');
    const powerErr = validateEnum(powerSource, VALID_POWER, 'powerSource');
    if (designErr || modeErr || platformErr || powerErr) {
      return res.status(400).json({ ok: false, error: designErr || modeErr || platformErr || powerErr });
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
            design: design !== undefined ? design : {},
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
    const { name, description, mode, targetPlatform, powerSource, design, visibility } = req.body || {};
    const designErr = validateDesign(design);
    const modeErr = validateEnum(mode, VALID_MODES, 'mode');
    const platformErr = validateEnum(targetPlatform, VALID_PLATFORMS, 'targetPlatform');
    const powerErr = validateEnum(powerSource, VALID_POWER, 'powerSource');
    const visibilityErr = validateEnum(visibility, VALID_VISIBILITY, 'visibility');
    if (designErr || modeErr || platformErr || powerErr || visibilityErr) {
      return res.status(400).json({ ok: false, error: designErr || modeErr || platformErr || powerErr || visibilityErr });
    }
    const updates = { updated_at: new Date().toISOString() };
    if (name !== undefined) updates.name = String(name).trim();
    if (description !== undefined) updates.description = String(description);
    if (mode !== undefined) updates.mode = String(mode);
    if (targetPlatform !== undefined) updates.target_platform = String(targetPlatform);
    if (powerSource !== undefined) updates.power_source = String(powerSource);
    if (visibility !== undefined) updates.visibility = visibility;
    if (design !== undefined) updates.design = design;
    // Design saves bump the revision and snapshot it (best-effort).
    let nextRev = null;
    if (design !== undefined) {
      try {
        const curResp = await fetch(
          `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&select=revision`,
          { headers: sb() },
        );
        const curRows = await curResp.json().catch(() => []);
        if (Array.isArray(curRows) && curRows[0]) {
          nextRev = (curRows[0].revision || 0) + 1;
          updates.revision = nextRev;
        }
      } catch (e) { console.error('[hardware] revision lookup failed:', e.message); }
    }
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
      if (nextRev && data[0]) {
        try {
          await fetch(`${SUPABASE_URL}/rest/v1/hardware_revisions`, {
            method: 'POST',
            headers: { ...sb(), Prefer: 'return=minimal' },
            body: JSON.stringify([{
              project_id: id,
              revision_number: nextRev,
              user_id: userId,
              change_summary: 'Schematic saved',
              design_snapshot: design,
            }]),
          });
        } catch (e) { console.error('[hardware] revision snapshot failed:', e.message); }
      }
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

  // ── revisions ─────────────────────────────────────────────────────────────

  r.get('/projects/:id/revisions', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const owns = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&select=id`,
        { headers: sb() },
      );
      const ownRows = await owns.json().catch(() => []);
      if (!owns.ok) {
        console.error('[hardware] revisions ownership check failed:', owns.status);
        return res.status(owns.status).json({ ok: false, error: `Supabase error ${owns.status}` });
      }
      if (!Array.isArray(ownRows) || !ownRows.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_revisions?project_id=eq.${id}&order=revision_number.desc&limit=50&select=id,revision_number,change_summary,created_at`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] revisions failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      res.json({
        ok: true,
        revisions: (Array.isArray(data) ? data : []).map(x => ({
          id: x.id,
          revisionNumber: x.revision_number,
          changeSummary: x.change_summary,
          createdAt: x.created_at,
        })),
      });
    } catch (e) {
      console.error('[hardware] revisions exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load revisions: ' + e.message });
    }
  });

  // ── revision detail + restore (P9a §9.5 — version history) ────────────────
  // Detail feeds the preview; restore re-applies a snapshot SERVER-side so the
  // project row updates exactly like any design save (revision bumps, a new
  // snapshot row records the restore) — the REST API never writes revisions
  // directly (hardware_revisions stays service-role / server-write only).

  // Ownership probe shared by the two routes below: same id+user_id pattern as
  // the revisions list, but also selects the current revision for the bump.
  const ownsProject = async (id, userId) => {
    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&select=id,revision`,
      { headers: sb() },
    );
    const rows = await resp.json().catch(() => []);
    if (!resp.ok) return { status: resp.status, error: `Supabase error ${resp.status}` };
    if (!Array.isArray(rows) || !rows.length) return { status: 404, error: 'Project not found' };
    return { project: rows[0] };
  };

  const snapshotRow = async (id, rev) => {
    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/hardware_revisions?project_id=eq.${id}&revision_number=eq.${rev}&limit=1&select=revision_number,change_summary,created_at,design_snapshot`,
      { headers: sb() },
    );
    const rows = await resp.json().catch(() => []);
    if (!resp.ok) return { status: resp.status, error: `Supabase error ${resp.status}` };
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return { status: 404, error: 'Revision not found' };
    return { row };
  };

  r.get('/projects/:id/revisions/:rev', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const rev = safeRevParam(req.params.rev);
    if (!rev) return res.status(400).json({ ok: false, error: 'Invalid revision number' });
    try {
      const own = await ownsProject(id, userId);
      if (own.error) return res.status(own.status).json({ ok: false, error: own.error });
      const snap = await snapshotRow(id, rev);
      if (snap.error) return res.status(snap.status).json({ ok: false, error: snap.error });
      res.json({
        ok: true,
        revision: {
          revisionNumber: snap.row.revision_number,
          changeSummary: snap.row.change_summary,
          createdAt: snap.row.created_at,
          design: snap.row.design_snapshot,
        },
      });
    } catch (e) {
      console.error('[hardware] revision detail exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load revision: ' + e.message });
    }
  });

  r.post('/projects/:id/revisions/:rev/restore', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const rev = safeRevParam(req.params.rev);
    if (!rev) return res.status(400).json({ ok: false, error: 'Invalid revision number' });
    try {
      const own = await ownsProject(id, userId);
      if (own.error) return res.status(own.status).json({ ok: false, error: own.error });
      const snap = await snapshotRow(id, rev);
      if (snap.error) return res.status(snap.status).json({ ok: false, error: snap.error });
      const nextRev = (own.project.revision || 0) + 1;
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}`,
        {
          method: 'PATCH',
          headers: { ...sb(), Prefer: 'return=representation' },
          body: JSON.stringify({
            design: snap.row.design_snapshot,
            revision: nextRev,
            updated_at: new Date().toISOString(),
          }),
        },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[hardware] restore failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status).json({ ok: false, error: data.error || `Supabase error ${resp.status}` });
      }
      if (!data || !data.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      // Best-effort snapshot of the restore itself (same pattern as saves) —
      // the restored design is already safe on the project row either way.
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/hardware_revisions`, {
          method: 'POST',
          headers: { ...sb(), Prefer: 'return=minimal' },
          body: JSON.stringify([{
            project_id: id,
            revision_number: nextRev,
            user_id: userId,
            change_summary: `Restored revision ${rev}`,
            design_snapshot: snap.row.design_snapshot,
          }]),
        });
      } catch (e) { console.error('[hardware] restore snapshot failed:', e.message); }
      res.json({ ok: true, project: publicView(data[0]) });
    } catch (e) {
      console.error('[hardware] restore exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to restore revision: ' + e.message });
    }
  });

  // ── activity feed (revisions + checks + AI proposals, merged + sorted) ────

  r.get('/projects/:id/activity', async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const owns = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&select=id`,
        { headers: sb() },
      );
      const ownRows = await owns.json().catch(() => []);
      if (!owns.ok) return res.status(owns.status).json({ ok: false, error: `Supabase error ${owns.status}` });
      if (!Array.isArray(ownRows) || !ownRows.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      const [revR, valR, aiR] = await Promise.all([
        fetch(`${SUPABASE_URL}/rest/v1/hardware_revisions?project_id=eq.${id}&order=created_at.desc&limit=10&select=revision_number,change_summary,created_at`, { headers: sb() }),
        fetch(`${SUPABASE_URL}/rest/v1/hardware_validations?project_id=eq.${id}&order=created_at.desc&limit=10&select=severity,category,message,created_at`, { headers: sb() }),
        fetch(`${SUPABASE_URL}/rest/v1/hardware_ai_changes?project_id=eq.${id}&order=created_at.desc&limit=10&select=status,change_set,created_at`, { headers: sb() }),
      ]);
      const [rev, val, ai] = await Promise.all([revR.json().catch(() => []), valR.json().catch(() => []), aiR.json().catch(() => [])]);
      const events = [];
      (Array.isArray(rev) ? rev : []).forEach(x => events.push({ type: 'revision', title: `Revision ${x.revision_number} saved`, detail: x.change_summary || '', at: x.created_at }));
      (Array.isArray(val) ? val : []).forEach(x => events.push({ type: 'validation', title: `Design check · ${x.severity}`, detail: x.message || '', at: x.created_at }));
      (Array.isArray(ai) ? ai : []).forEach(x => events.push({ type: 'ai', title: `AI change ${x.status || 'proposed'}`, detail: (x.change_set && x.change_set.summary) || '', at: x.created_at }));
      events.sort((a, b) => new Date(b.at) - new Date(a.at));
      res.json({ ok: true, activity: events.slice(0, 15) });
    } catch (e) {
      console.error('[hardware] activity exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to load activity: ' + e.message });
    }
  });

  // ── design checks (rules-based; stores + returns results) ─────────────────

  r.post('/projects/:id/validate', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    try {
      const presp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&limit=1`,
        { headers: sb() },
      );
      const rows = await presp.json().catch(() => ({}));
      if (!presp.ok) {
        console.error('[hardware] validate load failed:', presp.status);
        return res.status(presp.status).json({ ok: false, error: `Supabase error ${presp.status}` });
      }
      if (!Array.isArray(rows) || !rows.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      const validations = computeValidations(rows[0].design || {});
      if (validations.length) {
        try {
          const ins = await fetch(`${SUPABASE_URL}/rest/v1/hardware_validations`, {
            method: 'POST',
            headers: { ...sb(), Prefer: 'return=representation' },
            body: JSON.stringify(validations.map(v => ({
              project_id: id,
              severity: v.severity,
              category: v.category,
              message: v.message,
              component_ids: v.componentIds || [],
              pin_ids: [],
              net_ids: v.netIds || [],
            }))),
          });
          const stored = await ins.json().catch(() => null);
          if (ins.ok && Array.isArray(stored)) return res.json({ ok: true, validations: stored });
          console.error('[hardware] validate store failed:', ins.status);
        } catch (e) { console.error('[hardware] validate store exception:', e.message); }
      }
      res.json({ ok: true, validations });
    } catch (e) {
      console.error('[hardware] validate exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to run design checks: ' + e.message });
    }
  });

  // ── design checks, dry run ───────────────────────────────────────────────────
  // The same rules as /validate, run on a design the client supplies instead
  // of the saved one, and stored nowhere. The Agent dock uses it to verify a
  // proposed change BEFORE the user approves it (board as it is vs. board as
  // it would be), so it reads nothing from the project either.
  r.post('/projects/:id/checks/preview', mutationLimiter, async (req, res) => {
    const userId = await auth(req, res);
    if (!userId) return;
    const id = safeIdParam(req.params.id);
    if (!id) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    const { design } = req.body || {};
    if (design === undefined) return res.status(400).json({ ok: false, error: 'design is required' });
    const bad = validateDesign(design);
    if (bad) return res.status(400).json({ ok: false, error: bad });
    try {
      const validations = computeValidations(design).map((v, i) => ({
        id: `preview-${i}`,
        severity: v.severity,
        category: v.category,
        message: v.message,
        component_ids: v.componentIds || [],
        net_ids: v.netIds || [],
      }));
      res.json({ ok: true, validations });
    } catch (e) {
      console.error('[hardware] checks preview exception:', e.message);
      res.status(500).json({ ok: false, error: 'Failed to run design checks: ' + e.message });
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
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) {
      return res.status(400).json({ ok: false, error: 'prompt is required (max 2000 chars)' });
    }
    try {
      // Ownership check (the change row is written even for other people's
      // projects otherwise — the proposal is anchored to the project id).
      const owns = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&user_id=eq.${userId}&select=id`,
        { headers: sb() },
      );
      const ownRows = await owns.json().catch(() => []);
      if (!owns.ok) return res.status(owns.status).json({ ok: false, error: `Supabase error ${owns.status}` });
      if (!Array.isArray(ownRows) || !ownRows.length) return res.status(404).json({ ok: false, error: 'Project not found' });
      // Ground the scripted agent in the current design so proposals read the
      // real board (refdes allocation, free pins, existing nets).
      const presp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&select=design,target_platform`,
        { headers: sb() },
      );
      const prows = await presp.json().catch(() => []);
      const prow = Array.isArray(prows) && prows.length ? prows[0] : null;
      const proposal = await propose(prompt, {
        targetPlatform: (prow && prow.target_platform) || 'esp32',
        design: (prow && prow.design) || {},
      });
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

// The rules on their own (tests, and the agent-loop test that drives the
// scripted agent against them without a database).
module.exports.computeValidations = computeValidations;
