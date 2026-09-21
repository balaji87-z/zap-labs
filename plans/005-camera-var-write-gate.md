# 005 — Stop per-frame body CSS var writes

- **Status**: TODO
- **Commit**: 2460fd0
- **Severity**: HIGH
- **Category**: Performance
- **Estimated scope**: 1 file (`js/camera.js`), ~15 lines

## Problem

`js/camera.js:51-55` writes five custom properties on `document.body.style` every mousemove frame, and descendants read them in transforms (`css/dashboard.css:164` camera rig, `:171-174` parallax groups, `style.css:31,140` login card). Per AUDIT.md §5, driving child transforms via a parent CSS variable recalcs styles for all children per write.

```js
// js/camera.js:41-55 — current update()
  update() {
    if (!this.running) return;
    const t = this.target, c = this.current;
    c.x += (t.x - c.x) * MOUSE_DAMPING;
    c.y += (t.y - c.y) * MOUSE_DAMPING;
    this.yaw = c.x * MAX_YAW * this.sensitivity;
    this.pitch = c.y * MAX_PITCH * this.sensitivity;

    const s = document.body.style;
    s.setProperty('--camRX', `${(c.y * 3.2 * this.sensitivity).toFixed(3)}deg`);
    s.setProperty('--camRY', `${(c.x * 3.2 * this.sensitivity).toFixed(3)}deg`);
    s.setProperty('--camN', c.x.toFixed(3));
    s.setProperty('--camPX', `${(50 + c.x * 12).toFixed(2)}%`);
    s.setProperty('--camPY', `${(50 + c.y * 12).toFixed(2)}%`);
  }
```

## Target

Cache last-written strings; skip the DOM write when nothing changed beyond sub-perceptual noise (0.0005). Keep the public contract (`yaw`/`pitch` still updated every call for the 3D loops):

```js
// target update()
  update() {
    if (!this.running) return;
    const t = this.target, c = this.current;
    c.x += (t.x - c.x) * MOUSE_DAMPING;
    c.y += (t.y - c.y) * MOUSE_DAMPING;
    this.yaw = c.x * MAX_YAW * this.sensitivity;
    this.pitch = c.y * MAX_PITCH * this.sensitivity;

    if (Math.abs(c.x - (this._lx || 0)) < 0.0005 && Math.abs(c.y - (this._ly || 0)) < 0.0005) return;
    this._lx = c.x; this._ly = c.y;
    const s = document.body.style;
    s.setProperty('--camRX', `${(c.y * 3.2 * this.sensitivity).toFixed(3)}deg`);
    s.setProperty('--camRY', `${(c.x * 3.2 * this.sensitivity).toFixed(3)}deg`);
    s.setProperty('--camN', c.x.toFixed(3));
    s.setProperty('--camPX', `${(50 + c.x * 12).toFixed(2)}%`);
    s.setProperty('--camPY', `${(50 + c.y * 12).toFixed(2)}%`);
  }
```

At rest (the common case — mouse still), writes drop to zero while `yaw`/`pitch` stay live for the render loops.

## Repo conventions to follow

- `sensitivity` knob (login 2.2x, dashboard 1x) must keep working — untouched.
- No new deps; plain fields `_lx`/`_ly` need no constructor change (undefined-safe via `|| 0`).

## Steps

1. Apply the target block to `js/camera.js` `update()` exactly.

## Boundaries

- Do NOT change damping, limits, sensitivity math, or the CSS readers.
- Do NOT throttle with timers (writes stay frame-driven, just skipped when settled).
- If `update()` doesn't match, STOP and report.

## Verification

- **Mechanical**: `npm run lint` passes.
- **Feel check**: mouse still → no style recalc (DevTools Performance: zero UpdateLayerTree from camera); mouse moving → identical tilt/parallax response as before; login card tilt unchanged.
- **Done when**: rest writes are zero and motion response is pixel-identical.
