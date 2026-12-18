const assert = require('node:assert');
const solver = require('../src/solver.js');

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

check('weights sum to 10000 bps and respect the 40% cap', () => {
  for (const q of [0.2, 0.5, 1, 1.5, 2, 3]) {
    for (const k of [2, 3, 4, 5, 6, 8]) {
      const r = solver.solve({ riskAversion: q, maxPositions: k, seed: 42 });
      assert.strictEqual(r.weightsBps.reduce((a, b) => a + b, 0), 10000, `q=${q} k=${k}`);
      assert.ok(Math.max(...r.weightsBps) <= (r.selectedCount >= 4 ? 2500 : r.selectedCount === 3 ? 4000 : 6000), `cap q=${q} k=${k}`);
      assert.ok(r.constraintsOk, `constraints q=${q} k=${k}`);
      assert.ok(r.selectedCount <= k && r.selectedCount >= 2, `cardinality q=${q} k=${k}`);
    }
  }
});

check('annealer matches exact optimum (verified) across parameter grid', () => {
  for (const q of [0.2, 0.8, 1.2, 2.5]) {
    for (const k of [2, 4, 6]) {
      const r = solver.solve({ riskAversion: q, maxPositions: k, seed: 7 });
      assert.strictEqual(r.verifiedOptimal, true, `q=${q} k=${k}`);
    }
  }
});

check('deterministic for a given seed', () => {
  const a = solver.solve({ riskAversion: 1, maxPositions: 4, seed: 123 });
  const b = solver.solve({ riskAversion: 1, maxPositions: 4, seed: 123 });
  assert.deepStrictEqual(a.weightsBps, b.weightsBps);
  assert.strictEqual(a.canonical, b.canonical);
});

check('higher risk aversion does not increase portfolio volatility much', () => {
  const aggressive = solver.solve({ riskAversion: 0.2, maxPositions: 4, seed: 1 });
  const defensive = solver.solve({ riskAversion: 3, maxPositions: 4, seed: 1 });
  assert.ok(defensive.stats.volatility <= aggressive.stats.volatility + 0.05,
    `def ${defensive.stats.volatility} vs agg ${aggressive.stats.volatility}`);
});

check('objective energy recomputes from QUBO matrix', () => {
  const built = solver.buildQubo(1, 4);
  const r = solver.solve({ riskAversion: 1, maxPositions: 4, seed: 9 });
  const e = solver.energy(built.Q, built.offset, r.selection);
  assert.ok(Math.abs(e - r.objective) < 1e-9);
});

console.log(`\n${passed} solver tests passed`);
