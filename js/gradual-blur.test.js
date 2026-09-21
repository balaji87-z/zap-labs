import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CURVE_FUNCTIONS, PRESETS, computeLayers } from './gradual-blur.js';

describe('CURVE_FUNCTIONS', () => {
  it('all curves map 0->0 and 1->1', () => {
    for (const [name, fn] of Object.entries(CURVE_FUNCTIONS)) {
      assert.equal(fn(0), 0, name);
      assert.equal(fn(1), 1, name);
    }
  });

  it('bezier is smoothstep (0.5->0.5)', () => {
    assert.equal(CURVE_FUNCTIONS.bezier(0.5), 0.5);
  });
});

describe('PRESETS', () => {
  it('footer preset matches the usage example shape', () => {
    assert.equal(PRESETS.footer.position, 'bottom');
  });
});

describe('computeLayers', () => {
  it('returns divCount layers with increasing blur', () => {
    const layers = computeLayers({ divCount: 5, strength: 2, curve: 'bezier' });
    assert.equal(layers.length, 5);
    const blurs = layers.map((l) => l.blurRem);
    assert.deepEqual([...blurs].sort((a, b) => a - b), blurs);
    assert.ok(blurs[0] > 0);
  });

  it('exponential mode grows faster at the end', () => {
    const lin = computeLayers({ divCount: 5, strength: 2, curve: 'linear' });
    const exp = computeLayers({ divCount: 5, strength: 2, curve: 'linear', exponential: true });
    const ratioLin = lin[4].blurRem / lin[0].blurRem;
    const ratioExp = exp[4].blurRem / exp[0].blurRem;
    assert.ok(ratioExp > ratioLin);
  });

  it('bottom mask runs transparent->black downward', () => {
    const [first] = computeLayers({ divCount: 4, strength: 1, position: 'bottom' });
    assert.match(first.mask, /^linear-gradient\(to bottom, transparent 0%, black 25%/);
  });
});
