/* Deploy VaryQVault to QMS Testnet and verify source on QMSScan (Blockscout).
 * Deployer key: ~/.qms-builder/deployer.json (mode 600, never printed).
 * Set QMS_PROXY_FILE if direct RPC is unreachable from your network. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ethers } = require('ethers');
const { compile } = require('./compile.js');
const { rpc, waitReceipt } = require('./rpc.js');

const CHAIN_ID = 19480;

async function main() {
  const keyFile = path.join(os.homedir(), '.qms-builder', 'deployer.json');
  const { privateKey, address } = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  const wallet = new ethers.Wallet(privateKey);
  if (wallet.address !== address) throw new Error('deployer key/address mismatch');

  const chainId = parseInt(rpc('eth_chainId'), 16);
  if (chainId !== CHAIN_ID) throw new Error(`wrong chain ${chainId}`);
  const balance = BigInt(rpc('eth_getBalance', [address, 'latest']));
  console.log(`deployer ${address} balance ${ethers.formatEther(balance)} QMS`);
  if (balance === 0n) throw new Error('deployer has no test QMS — claim the faucet first');

  const { abi, bytecode, source } = compile();
  const nonce = parseInt(rpc('eth_getTransactionCount', [address, 'pending']), 16);
  const gasPrice = BigInt(rpc('eth_gasPrice'));
  const gasEstimate = BigInt(rpc('eth_estimateGas', [{ from: address, data: bytecode }]));
  const gasLimit = (gasEstimate * 120n) / 100n;
  console.log(`gas estimate ${gasEstimate} price ${gasPrice} wei`);

  const signed = await wallet.signTransaction({
    type: 0, chainId: CHAIN_ID, nonce, gasPrice, gasLimit, data: bytecode, value: 0n
  });
  const hash = rpc('eth_sendRawTransaction', [signed]);
  console.log(`deploy tx ${hash}`);
  const receipt = await waitReceipt(hash);
  if (receipt.status !== '0x1') throw new Error('deploy reverted');
  const contract = receipt.contractAddress;
  const deployBlock = parseInt(receipt.blockNumber, 16);
  console.log(`deployed ${contract} at block ${deployBlock}`);

  // Persist into frontend config + a deployment record.
  const configPath = path.join(__dirname, '..', 'src', 'config.js');
  let config = fs.readFileSync(configPath, 'utf8');
  config = config
    .replace(/contractAddress: (null|'[^']*')/, `contractAddress: '${contract}'`)
    .replace(/deployBlock: (null|\d+)/, `deployBlock: ${deployBlock}`);
  fs.writeFileSync(configPath, config);
  fs.writeFileSync(path.join(__dirname, '..', 'deployment.json'), JSON.stringify({
    network: 'QMS Testnet', chainId: CHAIN_ID, contract,
    deployTx: hash, deployBlock, deployer: address,
    explorer: `https://testnet.qmsscan.io/address/${contract}`
  }, null, 2) + '\n');

  // Verify source on Blockscout (no API key needed).
  const body = new URLSearchParams({
    addressHash: contract,
    compilerVersion: 'v0.8.28+commit.7893614a',
    optimization: 'true',
    optimizationRuns: '200',
    evmVersion: 'cancun',
    contractSourceCode: source,
    name: 'VaryQVault'
  });
  try {
    const res = await fetch('https://testnet.qmsscan.io/api?module=contract&action=verify', {
      method: 'POST', body
    });
    console.log('verify response', res.status, (await res.text()).slice(0, 300));
  } catch (e) {
    console.log('verify request failed (retry manually):', e.message);
  }
  console.log(`explorer https://testnet.qmsscan.io/address/${contract}`);
  return { contract, deployBlock, hash, abi };
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
module.exports = { main };
