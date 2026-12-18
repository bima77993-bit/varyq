// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title VaryQVault
/// @notice VaryQ — a QUBO portfolio-optimizer vault for QMS Testnet.
/// @dev Users deposit native test QMS, run a QUBO (quadratic unconstrained
/// binary optimization) asset-selection solver off-chain, and commit the
/// resulting allocation on-chain. The vault tracks each user's balance split
/// across 8 asset sleeves. On testnet the sleeves are accounting buckets for
/// the committed allocation; mainnet execution would route rebalances through
/// QWAP and move the solver itself onto QMS useful-work jobs.
/// Withdrawals are always open, including while deposits/commits are paused.
contract VaryQVault {
    uint256 public constant SLEEVES = 8;
    uint16 public constant BPS = 10_000;
    uint16 public constant MAX_SLEEVE_BPS = 7_000;

    address public owner;
    address public pendingOwner;
    bool public paused;

    uint256 public totalUsers;
    uint256 public totalCommits;
    uint256 public totalDeposited; // gross, lifetime

    struct Position {
        uint256 balance;
        uint256 packedWeights; // 8 x uint16 basis points, sleeve i at bits 16*i
        uint256 commits;
        uint256 lastCommitAt;
        bytes32 lastSolutionHash;
        int256 lastObjective; // solver objective scaled by 1e6
        bool exists;
    }

    mapping(address => Position) private _positions;
    mapping(address => uint256[SLEEVES]) private _sleeves;

    uint256 private _lock = 1;

    event Deposit(address indexed user, uint256 amount, uint256 newBalance);
    event Withdraw(address indexed user, uint256 amount, uint256 newBalance);
    event AllocationCommitted(
        address indexed user,
        uint256 packedWeights,
        bytes32 solutionHash,
        int256 objectiveScaled,
        uint256 commitIndex
    );
    event Paused(bool paused);
    event OwnershipTransferStarted(address indexed from, address indexed to);
    event OwnershipTransferred(address indexed from, address indexed to);

    error ZeroAmount();
    error InsufficientBalance(uint256 have, uint256 want);
    error WeightsMustSumToBps(uint256 sum);
    error SleeveTooConcentrated(uint256 sleeve, uint16 weightBps);
    error TooFewSleeves(uint256 nonzero);
    error NoBalanceToAllocate();
    error ContractPaused();
    error NotOwner();
    error NotPendingOwner();
    error TransferFailed();
    error Reentrant();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    /// @notice Deposit native QMS. New deposits land in sleeve 0 (QMS)
    /// until the user commits an allocation.
    function deposit() external payable nonReentrant {
        if (paused) revert ContractPaused();
        if (msg.value == 0) revert ZeroAmount();
        Position storage p = _positions[msg.sender];
        if (!p.exists) {
            p.exists = true;
            totalUsers += 1;
        }
        p.balance += msg.value;
        _sleeves[msg.sender][0] += msg.value;
        totalDeposited += msg.value;
        emit Deposit(msg.sender, msg.value, p.balance);
    }

    /// @notice Commit a solver allocation and rebalance sleeve accounting.
    /// @param weightsBps 8 sleeve weights in basis points, summing to 10000.
    /// @param solutionHash Hash of the canonical solver input + solution,
    /// so anyone can recompute and verify the committed allocation.
    /// @param objectiveScaled QUBO objective value scaled by 1e6.
    function commitAllocation(
        uint16[SLEEVES] calldata weightsBps,
        bytes32 solutionHash,
        int256 objectiveScaled
    ) external nonReentrant {
        if (paused) revert ContractPaused();
        Position storage p = _positions[msg.sender];
        if (p.balance == 0) revert NoBalanceToAllocate();

        uint256 sum;
        uint256 nonzero;
        uint256 packed;
        for (uint256 i = 0; i < SLEEVES; i++) {
            uint16 w = weightsBps[i];
            if (w > MAX_SLEEVE_BPS) revert SleeveTooConcentrated(i, w);
            sum += w;
            if (w > 0) nonzero += 1;
            packed |= uint256(w) << (16 * i);
        }
        if (sum != BPS) revert WeightsMustSumToBps(sum);
        if (nonzero < 2) revert TooFewSleeves(nonzero);

        uint256 balance = p.balance;
        uint256 allocated;
        for (uint256 i = 0; i < SLEEVES; i++) {
            uint256 amount = (balance * weightsBps[i]) / BPS;
            _sleeves[msg.sender][i] = amount;
            allocated += amount;
        }
        // Rounding remainder stays in sleeve 0 so sleeves always sum to balance.
        _sleeves[msg.sender][0] += balance - allocated;

        p.packedWeights = packed;
        p.commits += 1;
        p.lastCommitAt = block.timestamp;
        p.lastSolutionHash = solutionHash;
        p.lastObjective = objectiveScaled;
        totalCommits += 1;
        emit AllocationCommitted(msg.sender, packed, solutionHash, objectiveScaled, p.commits);
    }

    /// @notice Withdraw native QMS. Always available, even when paused.
    function withdraw(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Position storage p = _positions[msg.sender];
        if (amount > p.balance) revert InsufficientBalance(p.balance, amount);

        uint256 balanceBefore = p.balance;
        p.balance = balanceBefore - amount;

        uint256 removed;
        for (uint256 i = 0; i < SLEEVES; i++) {
            uint256 cut = (_sleeves[msg.sender][i] * amount) / balanceBefore;
            _sleeves[msg.sender][i] -= cut;
            removed += cut;
        }
        // Rounding remainder comes out of sleeve 0 (never underflows:
        // removed <= amount and sleeve 0 holds the deposit remainder).
        uint256 dust = amount - removed;
        if (dust > _sleeves[msg.sender][0]) {
            // Extremely defensive: take any excess from the largest sleeve.
            uint256 excess = dust - _sleeves[msg.sender][0];
            _sleeves[msg.sender][0] = 0;
            for (uint256 i = 1; i < SLEEVES && excess > 0; i++) {
                uint256 take = _sleeves[msg.sender][i] < excess ? _sleeves[msg.sender][i] : excess;
                _sleeves[msg.sender][i] -= take;
                excess -= take;
            }
        } else {
            _sleeves[msg.sender][0] -= dust;
        }

        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdraw(msg.sender, amount, p.balance);
    }

    function getPosition(address user)
        external
        view
        returns (
            uint256 balance,
            uint256 packedWeights,
            uint256 commits,
            uint256 lastCommitAt,
            bytes32 lastSolutionHash,
            int256 lastObjective
        )
    {
        Position storage p = _positions[user];
        return (p.balance, p.packedWeights, p.commits, p.lastCommitAt, p.lastSolutionHash, p.lastObjective);
    }

    function getSleeves(address user) external view returns (uint256[SLEEVES] memory) {
        return _sleeves[user];
    }

    function tvl() external view returns (uint256) {
        return address(this).balance;
    }

    function setPaused(bool value) external onlyOwner {
        paused = value;
        emit Paused(value);
    }

    function transferOwnership(address next) external onlyOwner {
        pendingOwner = next;
        emit OwnershipTransferStarted(owner, next);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }
}
