// Pure, DOM-free chart/data helpers for the dashboard. Extracted from app-spa.js so they can be
// unit-tested in Node (js/ is an ESM dir) — renderLineChart returns an SVG string, weeklyPoints
// buckets completion scores into the last 7 days.

// Bucket a user's completed labs into points-per-day for the last 7 days (oldest → newest).
// `now` is injectable so tests are deterministic; production passes the real Date.
export function weeklyPoints(progress, now = new Date()) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const data = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const dayStr = d.toISOString().split('T')[0];
    const pts = (progress || [])
      .filter((p) => p.completed_at && p.completed_at.startsWith(dayStr))
      .reduce((sum, p) => sum + (p.score || 0), 0);
    data.push({ label: days[d.getDay()], value: pts });
  }
  return data;
}

// Render a sparkline-style area+line chart as an inline SVG string. `points` = [{label, value}].
export function renderLineChart(points) {
  if (points.length < 2) return '<div class="chart-empty">Not enough data yet</div>';
  const max = Math.max(...points.map((p) => p.value), 1);
  const width = 100;
  const height = 60;
  const stepX = width / (points.length - 1);

  const coords = points.map((p, i) => ({ ...p, x: i * stepX, y: height - (p.value / max) * height }));
  const pathPoints = coords.map((c) => `${c.x},${c.y}`).join(' ');
  const areaPoints = `0,${height} ${pathPoints} ${width},${height}`;

  return `
    <div class="line-chart">
      <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" class="line-chart-svg">
        <defs>
          <linearGradient id="chartGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="var(--accent)" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <polygon points="${areaPoints}" fill="url(#chartGrad)"/>
        <polyline points="${pathPoints}" fill="none" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" pathLength="100" class="line-chart-path"/>
        ${coords.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="2.6" fill="var(--accent)" stroke="var(--card-b)" stroke-width="1.5" class="line-chart-dot" tabindex="0" data-label="${c.label}" data-value="${c.value}"/>`).join('')}
      </svg>
      <div class="chart-labels">${points.map((p) => `<span>${p.label}</span>`).join('')}</div>
    </div>
  `;
}
