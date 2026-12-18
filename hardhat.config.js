require('@nomicfoundation/hardhat-ethers');

/** Local EVM tests only. QMS deployment uses scripts/deploy.js. */
module.exports = {
  solidity: {
    version: '0.8.28',
    settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun' }
  },
  paths: { sources: './contracts', tests: './test-hardhat' }
};
