/* Seed the live vault with two founder test positions so the analytics page
 * shows real on-chain usage. These are the project's own test wallets —
 * disclosed as such in the Builder application, never counted as organic
 * users. Keys stay in ~/.qms-builder/ (mode 600, never printed). */
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ethers } = require('ethers');
const { compile } = require('./compile.js');
const { rpc, waitReceipt } = require('./rpc.js');
const solver = require('../src/solver.js');

const CHAIN_ID = 19480;
const deployment = require('../deployment.json');

function loadWallet(name) {
  const file = path.join(os.homedir(), '.qms-builder', name);
  if (fs.existsSync(file)) {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return new ethers.Wallet(data.privateKey);
  }
  const wallet = ethers.Wallet.createRandom();
  fs.writeFileSync(file, JSON.stringify({
    address: wallet.address, privateKey: wallet.privateKey, mnemonic: wallet.mnemonic.phrase
  }), { mode: 0o600 });
  return wallet;
}

async function send(wallet, tx) {
  const nonce = parseInt(rpc('eth_getTransactionCount', [wallet.address, 'pending']), 16);
  const gasPrice = BigInt(rpc('eth_gasPrice'));
  const gasEstimate = BigInt(rpc('eth_estimateGas', [{
    from: wallet.address, to: tx.to, data: tx.data || '0x',
    value: '0x' + (tx.value || 0n).toString(16)
  }]));
  const signed = await wallet.signTransaction({
    type: 0, chainId: CHAIN_ID, nonce, gasPrice,
    gasLimit: (gasEstimate * 130n) / 100n,
    to: tx.to, data: tx.data || '0x', value: tx.value || 0n
  });
  const hash = rpc('eth_sendRawTransaction', [signed]);
  const receipt = await waitReceipt(hash);
  if (receipt.status !== '0x1') throw new Error(`tx reverted ${hash}`);
  return { hash, block: parseInt(receipt.blockNumber, 16) };
}

async function main() {
  const { abi } = compile();
  const iface = new ethers.Interface(abi);
  const deployer = loadWallet('deployer.json');
  const tester = loadWallet('tester.json');
  console.log(`deployer ${deployer.address}`);
  console.log(`tester   ${tester.address}`);

  const testerBalance = BigInt(rpc('eth_getBalance', [tester.address, 'latest']));
  if (testerBalance < ethers.parseEther('0.6')) {
    const fund = await send(deployer, { to: tester.address, value: ethers.parseEther('0.6') });
    console.log(`funded tester ${fund.hash}`);
  }

  const plans = [
    { wallet: deployer, deposit: '2', params: { riskAversion: 1, maxPositions: 4, seed: 42 } },
    { wallet: tester, deposit: '0.4', params: { riskAversion: 2.5, maxPositions: 5, seed: 7 } }
  ];
  for (const plan of plans) {
    const dep = await send(plan.wallet, {
      to: deployment.contract,
      data: iface.encodeFunctionData('deposit'),
      value: ethers.parseEther(plan.deposit)
    });
    console.log(`deposit ${plan.deposit} QMS from ${plan.wallet.address} ${dep.hash}`);
    const result = solver.solve(plan.params);
    const hash = '0x' + crypto.createHash('sha256').update(result.canonical).digest('hex');
    const commit = await send(plan.wallet, {
      to: deployment.contract,
      data: iface.encodeFunctionData('commitAllocation', [result.weightsBps, hash, result.objectiveScaled])
    });
    console.log(`commit weights ${result.weightsBps.join('/')} objective ${result.objective.toFixed(4)} ${commit.hash}`);
  }

  const call = (fn) => BigInt(rpc('eth_call', [{ to: deployment.contract, data: iface.encodeFunctionData(fn) }, 'latest']));
  console.log(`users ${call('totalUsers')} commits ${call('totalCommits')} tvl ${ethers.formatEther(call('tvl'))} QMS`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
