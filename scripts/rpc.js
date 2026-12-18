// Minimal JSON-RPC client for QMS Testnet.
// Direct RPC from some datacenter IPs times out; set QMS_PROXY_FILE to a
// file containing one http://user:pass@host:port proxy line to route
// requests through it. The proxy value is never printed.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');

const RPC = process.env.QMS_RPC || 'https://rpc.testnet.qms.finance';
let id = 0;

function rpc(method, params = []) {
  const args = ['-sS', '-m', '60', '-X', 'POST', '-H', 'content-type: application/json'];
  if (process.env.QMS_PROXY_FILE) {
    const proxy = fs.readFileSync(process.env.QMS_PROXY_FILE, 'utf8').trim().split('\n')[0].trim();
    args.push('-x', proxy.startsWith('http') ? proxy : `http://${proxy}`);
  }
  args.push('--data', JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), RPC);
  let out;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      out = execFileSync('curl', args, { encoding: 'utf8', timeout: 70000, stdio: ['ignore', 'pipe', 'pipe'] });
      break;
    } catch (e) {
      if (attempt === 4) {
        // Never surface curl argv: it may contain proxy credentials.
        throw new Error(`RPC transport failed for ${method} (curl exit ${e.status ?? 'unknown'})`);
      }
      execFileSync('sleep', [String(attempt * 2)]);
    }
  }
  const json = JSON.parse(out);
  if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`);
  return json.result;
}

async function waitReceipt(hash, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const receipt = rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) return receipt;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`timeout waiting for receipt ${hash}`);
}

module.exports = { rpc, waitReceipt, RPC };
