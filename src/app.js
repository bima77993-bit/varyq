/* VaryQ frontend — no build step, no external dependencies.
 * Reads go to the public QMS RPC; writes go through the user's wallet.
 * Function selectors below are verified against the compiled ABI in
 * test/selectors.test.js. */
(function () {
  'use strict';
  var CFG = window.VARYQ_CONFIG;
  var solver = window.VaryQSolver;

  var SEL = {
    deposit: '0xd0e30db0',
    withdraw: '0x2e1a7d4d',        // withdraw(uint256)
    commit: '0x929898f3',          // commitAllocation(uint16[8],bytes32,int256)
    getPosition: '0x16c19739',     // getPosition(address)
    getSleeves: '0xb3bd7dd1',      // getSleeves(address)
    totalUsers: '0xbff1f9e1',
    totalCommits: '0x44d6ee2b',
    totalDeposited: '0xff50abdc',
    tvl: '0xe5328e06'
  };
  var TOPIC = {
    deposit: '0x90890809c654f11d6e72a28fa60149770a0d11ec6c92319d6ceb2bb0a4ea1a15',
    withdraw: '0xf279e6a1f5e320cca91135676d9cb6e44ca8a08c0b88342bcdb1144f6511b568',
    commit: '0xf76ab81eea0fd977e18a6ca5bf84fb734f079111b89482a19baea8eb86b92041'
  };

  var state = { account: null, solution: null, solutionHash: null, latest: null, finalized: null };

  function $(id) { return document.getElementById(id); }
  function short(addr) { return addr ? addr.slice(0, 6) + '…' + addr.slice(-4) : '—'; }
  function fmtQms(wei, digits) {
    if (wei === null || wei === undefined) return '—';
    var v = Number(BigInt(wei)) / 1e18;
    return v.toLocaleString('en-US', { maximumFractionDigits: digits == null ? 4 : digits });
  }
  function word(hex, i) { return BigInt('0x' + hex.slice(2 + i * 64, 2 + (i + 1) * 64)); }
  function pad32(value) { return value.toString(16).padStart(64, '0'); }
  function toWei(amount) {
    var parts = String(amount).split('.');
    var whole = BigInt(parts[0] || '0');
    var frac = BigInt(((parts[1] || '') + '000000000000000000').slice(0, 18) || '0');
    return whole * 1000000000000000000n + frac;
  }

  var rpcId = 0;
  function rpc(method, params) {
    return fetch(CFG.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: method, params: params || [] })
    }).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) throw new Error(method + ': ' + (j.error.message || JSON.stringify(j.error)));
      return j.result;
    });
  }
  function ethCall(data) {
    if (!CFG.contractAddress) return Promise.reject(new Error('contract not deployed yet'));
    return rpc('eth_call', [{ to: CFG.contractAddress, data: data }, 'latest']);
  }

  /* ---------- chain status + vault stats ---------- */
  function refreshChain() {
    return Promise.all([
      rpc('eth_blockNumber'),
      rpc('eth_getBlockByNumber', ['finalized', false])
    ]).then(function (res) {
      state.latest = parseInt(res[0], 16);
      state.finalized = res[1] ? parseInt(res[1].number, 16) : null;
      $('stat-latest').textContent = state.latest.toLocaleString('en-US');
      $('stat-finalized').textContent = state.finalized == null ? '—' : state.finalized.toLocaleString('en-US');
      $('stat-lag').textContent = state.finalized == null ? '—' :
        (state.latest - state.finalized) + ' blocks';
      $('rpc-dot').className = 'dot live';
      $('rpc-state').textContent = 'live';
    }).catch(function () {
      $('rpc-dot').className = 'dot down';
      $('rpc-state').textContent = 'RPC unreachable';
    });
  }

  function refreshStats() {
    if (!CFG.contractAddress) return Promise.resolve();
    return Promise.all([
      ethCall(SEL.tvl), ethCall(SEL.totalUsers),
      ethCall(SEL.totalCommits), ethCall(SEL.totalDeposited)
    ]).then(function (res) {
      var tvl = word(res[0], 0), users = word(res[1], 0),
          commits = word(res[2], 0), deposited = word(res[3], 0);
      $('stat-tvl').textContent = fmtQms(tvl);
      $('stat-users').textContent = users.toString();
      $('stat-commits').textContent = commits.toString();
      $('an-users').textContent = users.toString();
      $('an-commits').textContent = commits.toString();
      $('an-deposited').textContent = fmtQms(deposited);
      $('an-tvl').textContent = fmtQms(tvl);
      $('an-contract').innerHTML = '<a href="' + CFG.explorerUrl + '/address/' +
        CFG.contractAddress + '" target="_blank" rel="noopener">' + CFG.contractAddress + '</a>';
    }).catch(function () { /* stats stay as — */ });
  }

  /* ---------- analytics events ---------- */
  function refreshEvents() {
    if (!CFG.contractAddress || CFG.deployBlock == null) {
      $('events').textContent = 'Contract deployment pending.';
      return Promise.resolve();
    }
    var fromBlock = '0x' + CFG.deployBlock.toString(16);
    return rpc('eth_getLogs', [{
      address: CFG.contractAddress, fromBlock: fromBlock, toBlock: 'latest',
      topics: [[TOPIC.deposit, TOPIC.withdraw, TOPIC.commit]]
    }]).then(function (logs) {
      var now = Date.now() / 1000;
      var active = {};
      var rows = logs.slice(-12).reverse().map(function (log) {
        var user = '0x' + log.topics[1].slice(26);
        var kind = log.topics[0] === TOPIC.deposit ? 'Deposit'
          : log.topics[0] === TOPIC.withdraw ? 'Withdraw' : 'Allocation committed';
        var detail = '';
        if (kind === 'Allocation committed') {
          detail = 'commit #' + word(log.data, 3).toString();
        } else {
          detail = fmtQms(word(log.data, 0)) + ' QMS';
        }
        return { block: parseInt(log.blockNumber, 16), kind: kind, user: user, detail: detail, tx: log.transactionHash };
      });
      // Active users (30d): needs block timestamps; sample via latest block time
      // approximation is avoided — fetch timestamps for event blocks.
      var blocks = {};
      logs.forEach(function (log) { blocks[parseInt(log.blockNumber, 16)] = true; });
      var blockNums = Object.keys(blocks).slice(-40);
      return Promise.all(blockNums.map(function (n) {
        return rpc('eth_getBlockByNumber', ['0x' + Number(n).toString(16), false])
          .then(function (b) { return [n, b ? parseInt(b.timestamp, 16) : 0]; })
          .catch(function () { return [n, 0]; });
      })).then(function (times) {
        var ts = {};
        times.forEach(function (pair) { ts[pair[0]] = pair[1]; });
        logs.forEach(function (log) {
          var t = ts[parseInt(log.blockNumber, 16)];
          if (t && now - t <= 30 * 24 * 3600) active['0x' + log.topics[1].slice(26)] = true;
        });
        $('an-active').textContent = Object.keys(active).length.toString();
        if (!rows.length) { $('events').textContent = 'No vault events yet — be the first.'; return; }
        $('events').innerHTML = rows.map(function (r) {
          return '<div class="event-row"><span class="kind">' + r.kind + '</span>' +
            '<span class="mono">' + short(r.user) + '</span><span>' + r.detail + '</span>' +
            '<span class="when">block ' + r.block.toLocaleString('en-US') +
            ' · <a href="' + CFG.explorerUrl + '/tx/' + r.tx + '" target="_blank" rel="noopener">tx</a></span></div>';
        }).join('');
      });
    }).catch(function () {
      $('events').textContent = 'Could not load events from RPC right now.';
    });
  }

  /* ---------- optimizer ---------- */
  function sha256Hex(text) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
      return '0x' + Array.from(new Uint8Array(buf)).map(function (b) {
        return b.toString(16).padStart(2, '0');
      }).join('');
    });
  }

  function solve() {
    var q = parseFloat($('risk').value);
    var k = parseInt($('positions').value, 10);
    var seed = parseInt($('seed').value, 10) || 1;
    $('risk-label').textContent = 'q = ' + q.toFixed(1);
    $('k-label').textContent = 'K = ' + k;
    var result = solver.solve({ riskAversion: q, maxPositions: k, seed: seed });
    state.solution = result;
    $('allocation-bars').innerHTML = result.assets.map(function (asset, i) {
      var pct = result.weightsBps[i] / 100;
      return '<div class="bar-row' + (pct === 0 ? ' zero' : '') + '">' +
        '<span class="bar-name"><strong>' + asset.symbol + '</strong> · ' + asset.name + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="display:block;width:' + pct + '%"></span></span>' +
        '<span class="bar-pct">' + pct.toFixed(1) + '%</span></div>';
    }).join('');
    $('sol-return').textContent = (result.stats.expectedReturn * 100).toFixed(1) + '%';
    $('sol-vol').textContent = (result.stats.volatility * 100).toFixed(1) + '%';
    $('sol-objective').textContent = result.objective.toFixed(4);
    var badges = '';
    badges += result.verifiedOptimal
      ? '<span class="pill good">✓ verified optimal (exact enumeration)</span>'
      : '<span class="pill warn">annealer best found</span>';
    badges += result.constraintsOk
      ? '<span class="pill good">✓ constraints satisfied</span>'
      : '<span class="pill warn">constraints violated</span>';
    badges += '<span class="pill">' + result.selectedCount + ' positions</span>';
    $('solution-badges').innerHTML = badges;
    return sha256Hex(result.canonical).then(function (hash) {
      state.solutionHash = hash;
      $('sol-hash').textContent = short(hash);
      $('sol-hash').title = hash;
    });
  }

  /* ---------- wallet ---------- */
  function ensureChain() {
    return window.ethereum.request({ method: 'eth_chainId' }).then(function (chainId) {
      if (chainId === CFG.chainIdHex) return null;
      return window.ethereum.request({
        method: 'wallet_switchEthereumChain', params: [{ chainId: CFG.chainIdHex }]
      }).catch(function (err) {
        if (err && err.code === 4902) {
          return window.ethereum.request({
            method: 'wallet_addEthereumChain',
            params: [{
              chainId: CFG.chainIdHex, chainName: CFG.chainName,
              nativeCurrency: { name: CFG.currencySymbol, symbol: CFG.currencySymbol, decimals: 18 },
              rpcUrls: [CFG.rpcUrl], blockExplorerUrls: [CFG.explorerUrl]
            }]
          });
        }
        throw err;
      });
    });
  }

  function connect() {
    if (!window.ethereum) {
      txLine('No wallet found. Install MetaMask/Rabby, or just run the optimizer — it needs no wallet.', 'failed');
      return Promise.resolve();
    }
    return window.ethereum.request({ method: 'eth_requestAccounts' })
      .then(ensureChain)
      .then(function () { return window.ethereum.request({ method: 'eth_accounts' }); })
      .then(function (accounts) {
        state.account = accounts[0];
        $('connect-btn').textContent = short(state.account);
        $('pos-wallet').textContent = short(state.account);
        $('pos-wallet').title = state.account;
        return refreshPosition();
      })
      .catch(function (err) { txLine('Connect failed: ' + (err.message || err), 'failed'); });
  }

  function refreshPosition() {
    if (!state.account) return Promise.resolve();
    var jobs = [rpc('eth_getBalance', [state.account, 'latest'])];
    if (CFG.contractAddress) {
      var addrWord = pad32(BigInt(state.account));
      jobs.push(ethCall(SEL.getPosition + addrWord));
      jobs.push(ethCall(SEL.getSleeves + addrWord));
    }
    return Promise.all(jobs).then(function (res) {
      $('pos-wallet-balance').textContent = fmtQms(BigInt(res[0])) + ' QMS';
      if (res[1]) {
        $('pos-balance').textContent = fmtQms(word(res[1], 0)) + ' QMS';
        $('pos-commits').textContent = word(res[1], 2).toString();
        var last = Number(word(res[1], 3));
        $('pos-last').textContent = last ? new Date(last * 1000).toLocaleString() : 'never';
        var sleeves = [];
        for (var i = 0; i < 8; i++) sleeves.push(word(res[2], i));
        $('pos-sleeves').innerHTML = sleeves.map(function (v, i) {
          return v > 0n ? '<span class="sleeve-chip"><strong>' + solver.ASSETS[i].symbol +
            '</strong> ' + fmtQms(v) + ' QMS</span>' : '';
        }).join('');
      }
    }).catch(function () { /* keep previous */ });
  }

  /* ---------- transactions with finality tracking ---------- */
  function txLine(html, cls) {
    var div = document.createElement('div');
    div.className = 'tx-line';
    div.innerHTML = html;
    if (cls) div.dataset.state = cls;
    $('tx-status').prepend(div);
    return div;
  }

  function trackTx(hash, label) {
    var line = txLine(label + ' · <a href="' + CFG.explorerUrl + '/tx/' + hash +
      '" target="_blank" rel="noopener">' + short(hash) + '</a> · <span class="pending">pending…</span>');
    var timer = setInterval(function () {
      rpc('eth_getTransactionReceipt', [hash]).then(function (receipt) {
        if (!receipt) return;
        var block = parseInt(receipt.blockNumber, 16);
        if (receipt.status === '0x0') {
          clearInterval(timer);
          line.innerHTML = label + ' · <span class="failed">reverted</span> in block ' + block;
          return;
        }
        return rpc('eth_getBlockByNumber', ['finalized', false]).then(function (fin) {
          var finBlock = fin ? parseInt(fin.number, 16) : 0;
          if (finBlock >= block) {
            clearInterval(timer);
            line.innerHTML = label + ' · <a href="' + CFG.explorerUrl + '/tx/' + hash +
              '" target="_blank" rel="noopener">' + short(hash) + '</a> · ' +
              '<span class="finalized">finalized ✓</span> block ' + block.toLocaleString('en-US') +
              ' (PQ finality, irreversible)';
            refreshStats(); refreshPosition(); refreshEvents();
          } else {
            line.innerHTML = label + ' · included in block ' + block.toLocaleString('en-US') +
              ' · <span class="pending">waiting for finality…</span> (finalized: ' +
              finBlock.toLocaleString('en-US') + ')';
          }
        });
      }).catch(function () { /* retry next tick */ });
    }, 3000);
  }

  function sendTx(label, data, valueWei) {
    if (!CFG.contractAddress) { txLine('Contract not deployed yet.', 'failed'); return; }
    var ready = state.account ? ensureChain() : connect().then(ensureChain);
    ready.then(function () {
      return window.ethereum.request({
        method: 'eth_sendTransaction',
        params: [{
          from: state.account, to: CFG.contractAddress, data: data,
          value: '0x' + (valueWei || 0n).toString(16)
        }]
      });
    }).then(function (hash) {
      trackTx(hash, label);
    }).catch(function (err) {
      txLine(label + ' failed: ' + (err.message || err), 'failed');
    });
  }

  /* ---------- wire up ---------- */
  function init() {
    $('repo-link').href = CFG.repoUrl;
    if (CFG.contractAddress) {
      $('contract-link').href = CFG.explorerUrl + '/address/' + CFG.contractAddress;
    } else {
      $('contract-link').textContent = 'Contract deployment pending';
    }
    ['risk', 'positions', 'seed'].forEach(function (id) {
      $(id).addEventListener('input', solve);
    });
    $('solve-btn').addEventListener('click', solve);
    $('connect-btn').addEventListener('click', connect);
    $('deposit-btn').addEventListener('click', function () {
      var amount = parseFloat($('amount').value);
      if (!(amount > 0)) { txLine('Enter an amount above 0.', 'failed'); return; }
      sendTx('Deposit ' + amount + ' QMS', SEL.deposit, toWei($('amount').value));
    });
    $('withdraw-btn').addEventListener('click', function () {
      var amount = parseFloat($('amount').value);
      if (!(amount > 0)) { txLine('Enter an amount above 0.', 'failed'); return; }
      sendTx('Withdraw ' + amount + ' QMS', SEL.withdraw + pad32(toWei($('amount').value)), 0n);
    });
    $('commit-btn').addEventListener('click', function () {
      if (!state.solution || !state.solutionHash) { txLine('Run the optimizer first.', 'failed'); return; }
      if (!state.solution.constraintsOk) { txLine('Solution violates constraints — not committing.', 'failed'); return; }
      var weights = state.solution.weightsBps.map(function (w) { return pad32(BigInt(w)); }).join('');
      var objective = BigInt(state.solution.objectiveScaled);
      var objectiveWord = pad32(objective < 0n ? (1n << 256n) + objective : objective);
      var data = SEL.commit + weights + state.solutionHash.slice(2) + objectiveWord;
      sendTx('Commit allocation', data, 0n);
    });
    if (window.ethereum && window.ethereum.on) {
      window.ethereum.on('accountsChanged', function (accounts) {
        state.account = accounts[0] || null;
        $('connect-btn').textContent = state.account ? short(state.account) : 'Connect wallet';
        refreshPosition();
      });
    }
    solve();
    refreshChain(); refreshStats(); refreshEvents();
    setInterval(refreshChain, 10000);
    setInterval(refreshStats, 30000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
