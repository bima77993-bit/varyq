const assert = require('node:assert');
const { ethers } = require('hardhat');
const solver = require('../src/solver.js');

describe('VaryQVault', function () {
  let vault, owner, alice, bob;
  const HASH = '0x' + 'ab'.repeat(32);

  beforeEach(async function () {
    [owner, alice, bob] = await ethers.getSigners();
    const factory = await ethers.getContractFactory('VaryQVault');
    vault = await factory.deploy();
    await vault.waitForDeployment();
  });

  it('tracks deposits, users, TVL and sleeve 0', async function () {
    await vault.connect(alice).deposit({ value: ethers.parseEther('2') });
    await vault.connect(alice).deposit({ value: ethers.parseEther('1') });
    await vault.connect(bob).deposit({ value: ethers.parseEther('0.5') });
    assert.equal(await vault.totalUsers(), 2n);
    assert.equal(await vault.totalDeposited(), ethers.parseEther('3.5'));
    assert.equal(await vault.tvl(), ethers.parseEther('3.5'));
    const sleeves = await vault.getSleeves(alice.address);
    assert.equal(sleeves[0], ethers.parseEther('3'));
    assert.equal(sleeves.reduce((a, b) => a + b, 0n), ethers.parseEther('3'));
  });

  it('commits a solver allocation and rebalances sleeves to the wei', async function () {
    await vault.connect(alice).deposit({ value: ethers.parseEther('1.23456789') });
    const result = solver.solve({ riskAversion: 1, maxPositions: 4, seed: 42 });
    await vault.connect(alice).commitAllocation(result.weightsBps, HASH, result.objectiveScaled);
    const position = await vault.getPosition(alice.address);
    assert.equal(position.commits, 1n);
    assert.equal(position.lastSolutionHash, HASH);
    assert.equal(position.lastObjective, BigInt(result.objectiveScaled));
    const sleeves = await vault.getSleeves(alice.address);
    assert.equal(sleeves.reduce((a, b) => a + b, 0n), position.balance);
    for (let i = 0; i < 8; i++) {
      if (result.weightsBps[i] === 0) assert.equal(sleeves[i], 0n, `sleeve ${i} empty`);
    }
    assert.equal(await vault.totalCommits(), 1n);
  });

  it('rejects invalid allocations', async function () {
    await vault.connect(alice).deposit({ value: ethers.parseEther('1') });
    await assert.rejects(
      vault.connect(alice).commitAllocation([5000, 4000, 0, 0, 0, 0, 0, 0], HASH, 0),
      /WeightsMustSumToBps/
    );
    await assert.rejects(
      vault.connect(alice).commitAllocation([8000, 2000, 0, 0, 0, 0, 0, 0], HASH, 0),
      /SleeveTooConcentrated/
    );
    await assert.rejects(
      vault.connect(alice).commitAllocation([10000, 0, 0, 0, 0, 0, 0, 0], HASH, 0),
      /SleeveTooConcentrated|TooFewSleeves/
    );
    await assert.rejects(
      vault.connect(bob).commitAllocation([5000, 5000, 0, 0, 0, 0, 0, 0], HASH, 0),
      /NoBalanceToAllocate/
    );
  });

  it('partial and full withdrawals keep sleeves summing to balance', async function () {
    await vault.connect(alice).deposit({ value: ethers.parseEther('3.333333') });
    const result = solver.solve({ riskAversion: 0.5, maxPositions: 5, seed: 3 });
    await vault.connect(alice).commitAllocation(result.weightsBps, HASH, result.objectiveScaled);

    const before = await ethers.provider.getBalance(alice.address);
    const tx = await vault.connect(alice).withdraw(ethers.parseEther('1.111111'));
    const receipt = await tx.wait();
    const gas = receipt.gasUsed * receipt.gasPrice;
    const after = await ethers.provider.getBalance(alice.address);
    assert.equal(after, before + ethers.parseEther('1.111111') - gas);

    let position = await vault.getPosition(alice.address);
    let sleeves = await vault.getSleeves(alice.address);
    assert.equal(sleeves.reduce((a, b) => a + b, 0n), position.balance);

    await vault.connect(alice).withdraw(position.balance);
    position = await vault.getPosition(alice.address);
    sleeves = await vault.getSleeves(alice.address);
    assert.equal(position.balance, 0n);
    assert.equal(sleeves.reduce((a, b) => a + b, 0n), 0n);
    assert.equal(await vault.tvl(), 0n);
  });

  it('rejects over-withdrawal and zero amounts', async function () {
    await vault.connect(alice).deposit({ value: ethers.parseEther('1') });
    await assert.rejects(vault.connect(alice).withdraw(ethers.parseEther('2')), /InsufficientBalance/);
    await assert.rejects(vault.connect(alice).withdraw(0), /ZeroAmount/);
    await assert.rejects(vault.connect(alice).deposit({ value: 0 }), /ZeroAmount/);
  });

  it('pause blocks deposits/commits but never withdrawals', async function () {
    await vault.connect(alice).deposit({ value: ethers.parseEther('1') });
    await vault.setPaused(true);
    await assert.rejects(vault.connect(alice).deposit({ value: 1 }), /ContractPaused/);
    await assert.rejects(
      vault.connect(alice).commitAllocation([5000, 5000, 0, 0, 0, 0, 0, 0], HASH, 0),
      /ContractPaused/
    );
    await vault.connect(alice).withdraw(ethers.parseEther('1'));
    assert.equal((await vault.getPosition(alice.address)).balance, 0n);
    await assert.rejects(vault.connect(alice).setPaused(false), /NotOwner/);
  });

  it('two-step ownership transfer', async function () {
    await vault.transferOwnership(alice.address);
    await assert.rejects(vault.connect(bob).acceptOwnership(), /NotPendingOwner/);
    await vault.connect(alice).acceptOwnership();
    assert.equal(await vault.owner(), alice.address);
  });
});
