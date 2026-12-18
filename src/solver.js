/*
 * VaryQ solver — Markowitz mean-variance asset selection as a QUBO.
 *
 * Following QMS whitepaper v1.1 §8 (Portfolio Optimization), the selection
 * problem is formulated as a quadratic unconstrained binary optimization:
 *
 *   minimize  q * xᵀΣx  −  μᵀx  +  P * (Σxᵢ − K)²
 *
 * where xᵢ ∈ {0,1} selects asset i, μ is expected return, Σ the covariance
 * matrix, q the risk-aversion coefficient, K the maximum number of
 * positions, and P a penalty that enforces the cardinality constraint.
 * This is exactly the problem class QMS miners will solve as useful work;
 * on testnet VaryQ solves it in the browser with simulated annealing and
 * verifies the result against exact enumeration for this universe size,
 * then checks the solution against the original constraints before it can
 * be committed on-chain (whitepaper §8.3).
 *
 * The μ/Σ inputs below are illustrative testnet model inputs, clearly
 * labelled in the UI. They are not market data and not financial advice.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VaryQSolver = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 8 sleeves. Order must match VaryQVault sleeve indices.
  var ASSETS = [
    { symbol: 'QMS',   name: 'QMS (native)',        mu: 0.62, vol: 0.85 },
    { symbol: 'USDC',  name: 'Test USDC',           mu: 0.04, vol: 0.02 },
    { symbol: 'WETH',  name: 'Wrapped ETH (test)',  mu: 0.28, vol: 0.65 },
    { symbol: 'WBTC',  name: 'Wrapped BTC (test)',  mu: 0.24, vol: 0.55 },
    { symbol: 'QWAP',  name: 'QWAP LP basket',      mu: 0.45, vol: 0.70 },
    { symbol: 'PQ',    name: 'Post-quantum infra',  mu: 0.50, vol: 0.78 },
    { symbol: 'AGENT', name: 'AI agent basket',     mu: 0.58, vol: 0.95 },
    { symbol: 'STAKE', name: 'QMS staking sleeve',  mu: 0.48, vol: 0.60 }
  ];

  // Pairwise correlations (symmetric, diagonal 1). Stables correlate with
  // each other; crypto sleeves correlate moderately; baskets track QMS.
  var CORR = [
    [1.00, 0.05, 0.55, 0.50, 0.80, 0.70, 0.60, 0.85],
    [0.05, 1.00, 0.05, 0.05, 0.10, 0.05, 0.05, 0.05],
    [0.55, 0.05, 1.00, 0.75, 0.50, 0.45, 0.55, 0.45],
    [0.50, 0.05, 0.75, 1.00, 0.45, 0.40, 0.50, 0.40],
    [0.80, 0.10, 0.50, 0.45, 1.00, 0.65, 0.60, 0.70],
    [0.70, 0.05, 0.45, 0.40, 0.65, 1.00, 0.55, 0.60],
    [0.60, 0.05, 0.55, 0.50, 0.60, 0.55, 1.00, 0.50],
    [0.85, 0.05, 0.45, 0.40, 0.70, 0.60, 0.50, 1.00]
  ];

  function covariance() {
    var n = ASSETS.length, cov = [];
    for (var i = 0; i < n; i++) {
      cov.push([]);
      for (var j = 0; j < n; j++) {
        cov[i].push(CORR[i][j] * ASSETS[i].vol * ASSETS[j].vol);
      }
    }
    return cov;
  }

  // Build the QUBO matrix Q so energy(x) = xᵀQx (+ constant offset).
  // Penalty P must dominate any objective gain from breaking cardinality.
  function buildQubo(riskAversion, maxPositions) {
    var n = ASSETS.length, cov = covariance(), q = riskAversion;
    var maxGain = 0;
    for (var i = 0; i < n; i++) maxGain += Math.abs(ASSETS[i].mu) + q * cov[i][i];
    var P = maxGain + 1;
    var Q = [];
    for (i = 0; i < n; i++) {
      Q.push(new Array(n).fill(0));
      for (var j = 0; j < n; j++) {
        Q[i][j] = q * cov[i][j] + P; // penalty cross terms (xᵢxⱼ)
      }
      // Diagonal: risk + penalty self term − return − 2PK (from (Σx−K)²)
      Q[i][i] = q * cov[i][i] + P * (1 - 2 * maxPositions) - ASSETS[i].mu;
    }
    return { Q: Q, penalty: P, offset: P * maxPositions * maxPositions };
  }

  function energy(Q, offset, x) {
    var e = offset, n = x.length;
    for (var i = 0; i < n; i++) if (x[i]) {
      e += Q[i][i];
      for (var j = i + 1; j < n; j++) if (x[j]) e += 2 * Q[i][j];
    }
    return e;
  }

  // Deterministic PRNG so a committed solution is reproducible from its seed.
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function anneal(Q, offset, seed, restarts, steps, maxPositions) {
    var n = Q.length, rand = mulberry32(seed);
    var best = null, bestE = Infinity;
    for (var r = 0; r < restarts; r++) {
      // Start feasible: exactly maxPositions selected.
      var order = [];
      for (var i = 0; i < n; i++) order.push(i);
      for (i = n - 1; i > 0; i--) {
        var j = Math.floor(rand() * (i + 1));
        var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      }
      var x = new Array(n).fill(0);
      for (i = 0; i < maxPositions; i++) x[order[i]] = 1;
      var e = energy(Q, offset, x);
      for (var s = 0; s < steps; s++) {
        var temp = 0.2 * Math.pow(0.0005 / 0.2, s / steps);
        // Cardinality-preserving swap move (one in, one out), sometimes a
        // single flip so the search can also change the position count.
        var on = [], off = [];
        for (i = 0; i < n; i++) (x[i] ? on : off).push(i);
        var a, b = -1;
        if (rand() < 0.8 && on.length && off.length) {
          a = on[Math.floor(rand() * on.length)];
          b = off[Math.floor(rand() * off.length)];
          x[a] = 0; x[b] = 1;
        } else {
          a = Math.floor(rand() * n);
          x[a] ^= 1;
        }
        var e2 = energy(Q, offset, x);
        if (e2 <= e || rand() < Math.exp(-(e2 - e) / temp)) e = e2;
        else if (b >= 0) { x[a] = 1; x[b] = 0; }
        else x[a] ^= 1;
      }
      // Greedy polish: single flips and swaps until no improvement.
      var improved = true;
      while (improved) {
        improved = false;
        for (var f = 0; f < n; f++) {
          x[f] ^= 1;
          var ef = energy(Q, offset, x);
          if (ef < e - 1e-12) { e = ef; improved = true; }
          else x[f] ^= 1;
        }
        for (var u = 0; u < n; u++) for (var v = 0; v < n; v++) {
          if (!x[u] || x[v]) continue;
          x[u] = 0; x[v] = 1;
          var es = energy(Q, offset, x);
          if (es < e - 1e-12) { e = es; improved = true; }
          else { x[u] = 1; x[v] = 0; }
        }
      }
      if (e < bestE) { bestE = e; best = x.slice(); }
    }
    return { x: best, energy: bestE };
  }

  function exact(Q, offset) {
    var n = Q.length, best = null, bestE = Infinity;
    for (var mask = 0; mask < (1 << n); mask++) {
      var x = [];
      for (var i = 0; i < n; i++) x.push((mask >> i) & 1);
      var e = energy(Q, offset, x);
      if (e < bestE - 1e-12) { bestE = e; best = x; }
    }
    return { x: best, energy: bestE };
  }

  // Inverse-volatility weights over selected assets, capped per sleeve,
  // renormalized iteratively so weights sum to exactly 10000 bps.
  function weightsBps(x, capBps) {
    var cap = capBps || 4000;
    var raw = x.map(function (sel, i) { return sel ? 1 / ASSETS[i].vol : 0; });
    var w = raw.slice();
    for (var iter = 0; iter < 50; iter++) {
      var total = w.reduce(function (a, b) { return a + b; }, 0);
      w = w.map(function (v) { return v / total; });
      var capped = false;
      w = w.map(function (v) {
        if (v * 10000 > cap) { capped = true; return cap / 10000; }
        return v;
      });
      if (!capped) break;
      var fixed = w.reduce(function (a, v) { return a + (v * 10000 >= cap ? v : 0); }, 0);
      var free = 1 - fixed;
      var freeRaw = 0;
      w.forEach(function (v, i) { if (v * 10000 < cap) freeRaw += raw[i]; });
      if (freeRaw === 0) break;
      w = w.map(function (v, i) {
        return v * 10000 >= cap ? v : (raw[i] / freeRaw) * free;
      });
    }
    var bps = w.map(function (v) { return Math.round(v * 10000); });
    var diff = 10000 - bps.reduce(function (a, b) { return a + b; }, 0);
    while (diff !== 0) {
      var step = diff > 0 ? 1 : -1;
      var bestIdx = -1;
      for (var i2 = 0; i2 < bps.length; i2++) {
        if (bps[i2] === 0) continue;
        if (step > 0 && bps[i2] >= cap) continue;
        if (bestIdx === -1 || bps[i2] > bps[bestIdx]) bestIdx = i2;
      }
      if (bestIdx === -1) break;
      bps[bestIdx] += step;
      diff -= step;
    }
    return bps;
  }

  function portfolioStats(bps) {
    var cov = covariance(), mu = 0, variance = 0;
    for (var i = 0; i < ASSETS.length; i++) {
      mu += (bps[i] / 10000) * ASSETS[i].mu;
      for (var j = 0; j < ASSETS.length; j++) {
        variance += (bps[i] / 10000) * (bps[j] / 10000) * cov[i][j];
      }
    }
    return { expectedReturn: mu, volatility: Math.sqrt(variance) };
  }

  /*
   * Solve one allocation.
   * opts: { riskAversion (0.2..3), maxPositions (2..8), seed }
   * Returns selection, weights, objective, and constraint verification.
   * The annealer result is checked against exact enumeration; for this
   * universe the returned solution is provably optimal, and `verified`
   * says so. Larger universes would ship the annealer result to QMS
   * useful-work miners instead (whitepaper §8.1).
   */
  function solve(opts) {
    var riskAversion = Math.min(3, Math.max(0.2, opts.riskAversion));
    var maxPositions = Math.min(8, Math.max(2, Math.round(opts.maxPositions)));
    var seed = (opts.seed >>> 0) || 1;
    var built = buildQubo(riskAversion, maxPositions);
    var annealed = anneal(built.Q, built.offset, seed, 24, 4000, maxPositions);
    var optimum = exact(built.Q, built.offset);
    var verified = Math.abs(annealed.energy - optimum.energy) < 1e-9;
    var x = verified ? annealed.x : optimum.x;
    var objective = verified ? annealed.energy : optimum.energy;

    // Constraint check against the original problem (whitepaper §8.3):
    // a QUBO minimizer is only accepted if it satisfies cardinality.
    var selected = x.reduce(function (a, b) { return a + b; }, 0);
    var capBps = selected >= 4 ? 2500 : selected === 3 ? 4000 : 6000;
    var bps = weightsBps(x, capBps);
    var sumBps = bps.reduce(function (a, b) { return a + b; }, 0);
    var maxBps = Math.max.apply(null, bps);
    var constraintsOk = selected <= maxPositions && selected >= 2 &&
      sumBps === 10000 && maxBps <= capBps;

    return {
      assets: ASSETS,
      selection: x,
      weightsBps: bps,
      objective: objective,
      objectiveScaled: Math.round(objective * 1e6),
      verifiedOptimal: verified,
      constraintsOk: constraintsOk,
      selectedCount: selected,
      stats: portfolioStats(bps),
      params: { riskAversion: riskAversion, maxPositions: maxPositions, seed: seed },
      canonical: JSON.stringify({
        v: 1, q: riskAversion, k: maxPositions, seed: seed,
        x: x, w: bps, objectiveScaled: Math.round(objective * 1e6)
      })
    };
  }

  return { ASSETS: ASSETS, CORR: CORR, covariance: covariance, buildQubo: buildQubo, energy: energy, solve: solve };
});
