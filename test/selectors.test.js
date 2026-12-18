const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ethers } = require('ethers');
const { compile } = require('../scripts/compile.js');

const { abi } = compile();
const iface = new ethers.Interface(abi);
const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');

const expected = {
  deposit: 'deposit',
  withdraw: 'withdraw',
  commit: 'commitAllocation',
  getPosition: 'getPosition',
  getSleeves: 'getSleeves',
  totalUsers: 'totalUsers',
  totalCommits: 'totalCommits',
  totalDeposited: 'totalDeposited',
  tvl: 'tvl'
};
for (const [key, fn] of Object.entries(expected)) {
  const selector = iface.getFunction(fn).selector;
  assert.ok(app.includes(`${key}: '${selector}'`), `${key} selector ${selector} must match app.js`);
  console.log('ok -', key, selector);
}
for (const [key, ev] of Object.entries({ deposit: 'Deposit', withdraw: 'Withdraw', commit: 'AllocationCommitted' })) {
  const topic = iface.getEvent(ev).topicHash;
  assert.ok(app.includes(`${key}: '${topic}'`), `${key} topic must match app.js`);
  console.log('ok - event', key);
}
console.log('\nselector tests passed');
