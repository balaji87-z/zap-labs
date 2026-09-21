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
        ${coords.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="2.6" fill="var(--accent)" stroke="var(--card-b)" stroke-width="1.5" class="line-chart-dot" tabindex="0" role="img" aria-label="${c.label}: ${c.value} points" data-label="${c.label}" data-value="${c.value}"/>`).join('')}
      </svg>
      <div class="chart-labels">${points.map((p) => `<span>${p.label}</span>`).join('')}</div>
    </div>
  `;
}

// Render a radar/spider chart as an inline SVG string.
// `data` = [{ label, value, solved, total }] where value is 0-1 fraction.
export function renderRadarChart(data) {
  if (!data.length || data.every(d => d.value === 0)) {
    return '<div class="chart-empty">No modules attempted yet</div>';
  }

  const cx = 150, cy = 150; // center
  const maxR = 120;         // max radius
  const n = data.length;
  const angleStep = (2 * Math.PI) / n;
  const gridLevels = [0.25, 0.5, 0.75, 1.0];

  // Compute polygon points for the data
  const dataPoints = data.map((d, i) => {
    const angle = i * angleStep - Math.PI / 2; // start from top
    const r = d.value * maxR;
    return { x: cx + r * Math.cos(angle), y: cy + r * Math.sin(angle) };
  });
  const dataPolygon = dataPoints.map(p => `${p.x},${p.y}`).join(' ');

  // Grid polygons (concentric decagons)
  const gridPolygons = gridLevels.map(level => {
    const r = level * maxR;
    const pts = data.map((_, i) => {
      const angle = i * angleStep - Math.PI / 2;
      return `${cx + r * Math.cos(angle)},${cy + r * Math.sin(angle)}`;
    }).join(' ');
    return `<polygon points="${pts}" fill="none" stroke="var(--deck-line)" stroke-width="0.5" opacity="0.5"/>`;
  }).join('');

  // Axis lines from center to each vertex
  const axisLines = data.map((_, i) => {
    const angle = i * angleStep - Math.PI / 2;
    const x2 = cx + maxR * Math.cos(angle);
    const y2 = cy + maxR * Math.sin(angle);
    return `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="var(--deck-line)" stroke-width="0.5" opacity="0.3"/>`;
  }).join('');

  // Labels at each axis
  const labels = data.map((d, i) => {
    const angle = i * angleStep - Math.PI / 2;
    const lr = maxR + 22; // label radius
    const x = cx + lr * Math.cos(angle);
    const y = cy + lr * Math.sin(angle);
    // Abbreviate long names
    const short = d.label.length > 8 ? d.label.slice(0, 7) + '…' : d.label;
    const anchor = Math.abs(Math.cos(angle)) < 0.1 ? 'middle' : Math.cos(angle) > 0 ? 'start' : 'end';
    return `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="central" class="radar-label" data-label="${d.label}" data-value="${d.solved}/${d.total}">${short}</text>`;
  }).join('');

  // Data point dots
  const dots = dataPoints.map((p, i) =>
    `<circle cx="${p.x}" cy="${p.y}" r="3" fill="var(--accent)" stroke="var(--card-b)" stroke-width="1.5" class="radar-dot" tabindex="0" role="img" aria-label="${data[i].label}: ${data[i].solved} of ${data[i].total}" data-label="${data[i].label}" data-value="${data[i].solved}/${data[i].total}"/>`
  ).join('');

  return `
    <div class="radar-chart">
      <svg viewBox="0 0 300 300" class="radar-svg">
        ${gridPolygons}
        ${axisLines}
        <polygon points="${dataPolygon}" fill="var(--accent)" fill-opacity="0.15" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>
        ${dots}
        ${labels}
      </svg>
    </div>
  `;
}
