// ZapLabs Studio — PUBLIC gallery API (P5b). Unauthenticated, read-only.
//   GET /api/studio/public/projects → boards an owner chose to publish
//     (hardware_projects.visibility = 'public'), newest-first.
//
// Privacy contract: never expose owner PII or the full design document —
// cards carry a THUMBNAIL-GRADE trim (component id/type/position/rotation +
// net connection refs) plus stats and derived hashtags. notes/texts/wires/
// comments/meta stay server-side (the P5c viewer gets its own detail route).
//
// Query: q (name/description/tag substring, ≤80 chars), tags (csv, AND
// semantics, ≤8 of [a-z0-9-]{1,24}), offset, limit (≤48, default 24).
// Response: { ok, projects, total, offset, limit, hasMore, tags:[{tag,count}] }
// — `tags` are the top hashtags across ALL public boards (stable chips that
// don't evaporate while filtering).
const express = require('express');
const { rateLimiter } = require('./ratelimit');

const publicLimiter = rateLimiter({ windowMs: 60_000, max: 60 });

const MAX_FETCH = 200;      // in-memory page over the young gallery scan
const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 48;
const POPULAR_TAGS = 12;

// Derive meaningful hashtags from board metadata + part types. Deliberately
// conservative: passives (resistor/capacitor) sit on every board and would
// drown the chips — only identity-bearing features tag a board.
const TYPE_TAG_RULES = [
  [/^esp32/, 'esp32'], [/^esp32/, 'wifi'],
  [/^esp8266/, 'esp8266'], [/^esp8266/, 'wifi'],
  [/^arduino/, 'arduino'], [/^rp2040/, 'rp2040'], [/^stm32/, 'stm32'],
  [/sensor|dht|bmp|bme|tmp|ds18|aht|sht|mhz|ldr|photoresistor/, 'sensor'],
  [/temp|humidity|dht|bmp|bme/, 'climate'],
  [/^(led$|rgb-led|led-)/, 'led'],
  [/^button|switch/, 'input'],
  [/oled|lcd|display/, 'display'],
  [/motor|servo|stepper/, 'motor'],
  [/^relay$/, 'relay'],
  [/buzzer|speaker|beeper/, 'audio'],
  [/battery-holder|lipo/, 'battery'],
];
const NET_TAG_RULES = [
  [/^(sda|scl|i2c)$/i, 'i2c'],
  [/^(miso|mosi|sck|spi)$/i, 'spi'],
  [/^(tx|rx|uart|serial)$/i, 'uart'],
  [/^(pwm)$/i, 'pwm'],
];

function deriveTags(p, comps, nets) {
  const tags = new Set();
  const platform = String(p.target_platform || '');
  if (platform && platform !== 'generic') tags.add(platform);
  const power = String(p.power_source || '');
  if (power === 'battery') tags.add('battery');
  if (power === 'external') tags.add('mains');
  for (const c of comps) {
    const t = String(c && c.type || '').toLowerCase();
    if (!t || t === 'generic') continue;
    for (const [re, tag] of TYPE_TAG_RULES) {
      if (re.test(t)) tags.add(tag);   // Set dedupes (esp32 → esp32, wifi)
    }
  }
  for (const n of nets) {
    const name = String(n && n.name || '');
    for (const [re, tag] of NET_TAG_RULES) if (re.test(name)) tags.add(tag);
  }
  return [...tags].sort();
}

// Thumbnail-grade trim — enough for the gallery card's SVG motif, nothing more.
function cardView(p) {
  const d = p.design && typeof p.design === 'object' && !Array.isArray(p.design) ? p.design : {};
  const comps = (Array.isArray(d.components) ? d.components : []).slice(0, 200);
  const nets = (Array.isArray(d.nets) ? d.nets : []).slice(0, 200);
  const trimmed = comps.map((c) => ({
    id: String(c && c.id || ''),
    type: String(c && c.type || ''),
    x: Number(c && c.x) || 0,
    y: Number(c && c.y) || 0,
    rotation: Number(c && c.rotation) || 0,
  }));
  const trimmedNets = nets.map((n) => ({
    id: String(n && n.id || ''),
    name: String(n && n.name || '').slice(0, 60),
    connections: (Array.isArray(n && n.connections) ? n.connections : [])
      .slice(0, 60)
      .map((cn) => ({ componentId: String(cn && cn.componentId || ''), pinId: String(cn && cn.pinId || '').slice(0, 40) })),
  }));
  return {
    id: p.id,
    name: String(p.name || 'Untitled board').slice(0, 120),
    description: String(p.description || '').slice(0, 280),
    mode: String(p.mode || 'manual'),
    targetPlatform: String(p.target_platform || 'generic'),
    powerSource: String(p.power_source || 'usb'),
    revision: Number(p.revision) || 1,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    stats: { parts: comps.length, nets: nets.length },
    tags: deriveTags(p, trimmed, nets),
    thumb: { components: trimmed, nets: trimmedNets },
  };
}

function topTags(cards, n) {
  const freq = new Map();
  for (const c of cards) for (const t of c.tags) freq.set(t, (freq.get(t) || 0) + 1);
  return [...freq.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : 1))
    .slice(0, n);
}

// Full design for the public viewer (§7.7) — board data only: components,
// nets, wires, texts and board dimensions. Comment pins stay private (they're
// notes/discussion, not silkscreen). Hard caps keep hostile payloads bounded.
function fullView(p) {
  const d = p.design && typeof p.design === 'object' && !Array.isArray(p.design) ? p.design : {};
  const comps = (Array.isArray(d.components) ? d.components : []).slice(0, 300).map((c) => ({
    id: String(c && c.id || ''),
    type: String(c && c.type || 'generic'),
    symbol: c && c.symbol ? String(c.symbol) : undefined,
    name: String(c && c.name || '').slice(0, 60),
    value: c && c.value !== undefined ? String(c.value).slice(0, 40) : undefined,
    footprint: c && c.footprint ? String(c.footprint).slice(0, 60) : undefined,
    partNumber: c && c.partNumber ? String(c.partNumber).slice(0, 60) : undefined,
    x: Number(c && c.x) || 0,
    y: Number(c && c.y) || 0,
    rotation: Number(c && c.rotation) || 0,
  }));
  const nets = (Array.isArray(d.nets) ? d.nets : []).slice(0, 300).map((n) => ({
    id: String(n && n.id || ''),
    name: String(n && n.name || '').slice(0, 60),
    color: n && n.color ? String(n.color).slice(0, 24) : undefined,
    connections: (Array.isArray(n && n.connections) ? n.connections : []).slice(0, 60)
      .map((cn) => ({ componentId: String(cn && cn.componentId || ''), pinId: String(cn && cn.pinId || '').slice(0, 40) })),
  })).filter((n) => n.connections.length || n.name);
  const wires = (Array.isArray(d.wires) ? d.wires : []).slice(0, 300).map((w) => ({
    id: String(w && w.id || ''),
    points: (Array.isArray(w && w.points) ? w.points : []).slice(0, 400).map((v) => Number(v) || 0),
  })).filter((w) => w.points.length >= 4);
  const texts = (Array.isArray(d.texts) ? d.texts : []).slice(0, 200).map((t) => ({
    text: String(t && t.text || '').slice(0, 120),
    x: Number(t && t.x) || 0,
    y: Number(t && t.y) || 0,
  }));
  const board = d.meta && d.meta.board && typeof d.meta.board === 'object'
    ? { w: Number(d.meta.board.w) || 0, h: Number(d.meta.board.h) || 0 } : null;
  return {
    id: p.id,
    name: String(p.name || 'Untitled board').slice(0, 120),
    description: String(p.description || '').slice(0, 280),
    mode: String(p.mode || 'manual'),
    targetPlatform: String(p.target_platform || 'generic'),
    powerSource: String(p.power_source || 'usb'),
    revision: Number(p.revision) || 1,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    stats: { parts: comps.length, nets: nets.length },
    tags: deriveTags(p, comps, nets),
    design: { components: comps, nets, wires, texts, meta: board ? { board } : undefined },
  };
}

module.exports = function studioPublic({ SUPABASE_URL, SERVICE_KEY } = {}) {
  const r = express.Router();
  // No database at all (local development, the offline site harness) is an
  // empty gallery, not a failure. A database that is set and fails still
  // answers ok:false below.
  const noDatabase = !SUPABASE_URL || !SERVICE_KEY;
  const sb = () => ({
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    'Content-Type': 'application/json',
  });

  r.get('/projects', publicLimiter, async (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase().slice(0, 80);
    const tags = String(req.query.tags || '')
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter((t) => /^[a-z0-9-]{1,24}$/.test(t))
      .slice(0, 8);
    const offset = Math.max(0, Math.min(10_000, parseInt(req.query.offset, 10) || 0));
    const limit = Math.max(1, Math.min(MAX_LIMIT, parseInt(req.query.limit, 10) || DEFAULT_LIMIT));
    if (noDatabase) {
      return res.json({ ok: true, projects: [], total: 0, offset, limit, hasMore: false, tags: [] });
    }
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?visibility=eq.public&order=updated_at.desc&limit=${MAX_FETCH}`
        + `&select=id,name,description,mode,target_platform,power_source,design,revision,created_at,updated_at`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[studio-public] list failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(resp.status === 404 ? 502 : resp.status)
          .json({ ok: false, error: `Gallery unavailable (${resp.status})` });
      }
      const cards = (Array.isArray(data) ? data : []).map(cardView);
      const popular = topTags(cards, POPULAR_TAGS);
      let filtered = cards;
      if (q) {
        filtered = filtered.filter((p) =>
          p.name.toLowerCase().includes(q)
          || p.description.toLowerCase().includes(q)
          || p.tags.some((t) => t.includes(q)));
      }
      if (tags.length) {
        filtered = filtered.filter((p) => tags.every((t) => p.tags.includes(t)));
      }
      const total = filtered.length;
      const page = filtered.slice(offset, offset + limit);
      res.setHeader('Cache-Control', 'public, max-age=30');
      return res.json({ ok: true, projects: page, total, offset, limit, hasMore: offset + limit < total, tags: popular });
    } catch (e) {
      console.error('[studio-public] list exception:', e.message);
      return res.status(500).json({ ok: false, error: 'Failed to load the gallery: ' + e.message });
    }
  });

  // ── public board detail (P5c viewer §7.7) ────────────────────────────────
  r.get('/projects/:id', publicLimiter, async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) return res.status(400).json({ ok: false, error: 'Invalid project id' });
    if (noDatabase) return res.status(404).json({ ok: false, error: 'Board not found' });
    try {
      const resp = await fetch(
        `${SUPABASE_URL}/rest/v1/hardware_projects?id=eq.${id}&visibility=eq.public&limit=1`
        + `&select=id,name,description,mode,target_platform,power_source,design,revision,created_at,updated_at`,
        { headers: sb() },
      );
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        console.error('[studio-public] detail failed:', resp.status, JSON.stringify(data).slice(0, 300));
        return res.status(502).json({ ok: false, error: `Gallery unavailable (${resp.status})` });
      }
      const row = Array.isArray(data) ? data[0] : null;
      if (!row) return res.status(404).json({ ok: false, error: 'Board not found' });
      res.setHeader('Cache-Control', 'public, max-age=30');
      return res.json({ ok: true, project: fullView(row) });
    } catch (e) {
      console.error('[studio-public] detail exception:', e.message);
      return res.status(500).json({ ok: false, error: 'Failed to load the board: ' + e.message });
    }
  });

  return { router: r, cardView, fullView, deriveTags };
};
