const fs = require('node:fs');
const path = require('node:path');
const solc = require('solc');

function compile() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'contracts', 'VaryQVault.sol'), 'utf8');
  const input = {
    language: 'Solidity',
    sources: { 'VaryQVault.sol': { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: 'cancun',
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'metadata'] } }
    }
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors || []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage).join('\n'));
  const warnings = (output.errors || []).filter((e) => e.severity === 'warning');
  const contract = output.contracts['VaryQVault.sol'].VaryQVault;
  return { source, abi: contract.abi, bytecode: '0x' + contract.evm.bytecode.object, warnings };
}

if (require.main === module) {
  const { abi, bytecode, warnings } = compile();
  console.log(`compiled ok: bytecode ${(bytecode.length - 2) / 2} bytes, abi ${abi.length} entries, warnings ${warnings.length}`);
  warnings.forEach((w) => console.log(w.formattedMessage));
}

module.exports = { compile };
