// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title SpendGuard
/// @notice On-chain spending policy for autonomous agents. A human owner sets the
///         limits; the agent key can only act inside them. Market contracts
///         (registered as consumers) call the guard before moving an agent's funds,
///         and any action outside the limits reverts with a named error.
contract SpendGuard is Ownable {
    struct Limits {
        uint128 maxPerAction; // largest single bounty or premium
        uint128 dailyBudget; // total spend per UTC day
        uint64 maxDeadlineBlocks; // furthest Bitcoin deadline the agent may commit to
        bool restrictMiners; // only pay miners on the allow list
        uint128 maxExposure; // underwriters: total payout collateral at risk
    }

    struct State {
        address owner;
        uint64 day;
        uint128 spentToday;
        uint128 exposure;
    }

    error NotGuarded(address agent);
    error AlreadyBound(address agent);
    error NotAgentOwner(address caller);
    error NotConsumer(address caller);
    error OverPerActionLimit(uint256 amount, uint256 limit);
    error OverDailyBudget(uint256 wouldSpend, uint256 budget);
    error DeadlineTooFar(uint256 blocks, uint256 limit);
    error MinerNotAllowed(address agent, address miner);
    error OverExposure(uint256 wouldBe, uint256 limit);

    mapping(address agent => Limits) public limits;
    mapping(address agent => State) public state;
    mapping(address agent => mapping(address miner => bool)) public minerAllowed;
    mapping(address => bool) public isConsumer;

    event OwnerBound(address indexed agent, address indexed owner);
    event LimitsSet(address indexed agent, Limits limits);
    event MinerAllowedSet(address indexed agent, address indexed miner, bool allowed);
    event ConsumerSet(address indexed consumer, bool allowed);
    event SpendAuthorized(address indexed agent, address indexed consumer, uint256 amount, uint256 spentToday);
    event ExposureChanged(address indexed agent, uint256 exposure);

    constructor(address admin) Ownable(admin) {}

    modifier onlyAgentOwner(address agent) {
        if (state[agent].owner != msg.sender) revert NotAgentOwner(msg.sender);
        _;
    }

    modifier onlyConsumer() {
        if (!isConsumer[msg.sender]) revert NotConsumer(msg.sender);
        _;
    }

    // ---------------------------------------------------------------------
    // Setup
    // ---------------------------------------------------------------------

    /// @notice Called by the agent key once, naming the human who controls its limits.
    function bindOwner(address owner_) external {
        if (state[msg.sender].owner != address(0)) revert AlreadyBound(msg.sender);
        state[msg.sender].owner = owner_;
        emit OwnerBound(msg.sender, owner_);
    }

    function setLimits(address agent, Limits calldata l) external onlyAgentOwner(agent) {
        limits[agent] = l;
        emit LimitsSet(agent, l);
    }

    function setMinerAllowed(address agent, address miner, bool allowed) external onlyAgentOwner(agent) {
        minerAllowed[agent][miner] = allowed;
        emit MinerAllowedSet(agent, miner, allowed);
    }

    function setConsumer(address consumer, bool allowed) external onlyOwner {
        isConsumer[consumer] = allowed;
        emit ConsumerSet(consumer, allowed);
    }

    // ---------------------------------------------------------------------
    // Checks called by market contracts
    // ---------------------------------------------------------------------

    function authorizeSpend(address agent, uint256 amount, uint256 deadlineBlocks) public onlyConsumer {
        State storage s = state[agent];
        if (s.owner == address(0)) revert NotGuarded(agent);
        Limits storage l = limits[agent];

        if (amount > l.maxPerAction) revert OverPerActionLimit(amount, l.maxPerAction);
        if (deadlineBlocks > l.maxDeadlineBlocks) revert DeadlineTooFar(deadlineBlocks, l.maxDeadlineBlocks);

        uint64 today = uint64(block.timestamp / 1 days);
        if (s.day != today) {
            s.day = today;
            s.spentToday = 0;
        }
        uint256 wouldSpend = uint256(s.spentToday) + amount;
        if (wouldSpend > l.dailyBudget) revert OverDailyBudget(wouldSpend, l.dailyBudget);
        s.spentToday = uint128(wouldSpend);

        emit SpendAuthorized(agent, msg.sender, amount, wouldSpend);
    }

    function requireMinerAllowed(address agent, address miner) external view {
        if (limits[agent].restrictMiners && !minerAllowed[agent][miner]) revert MinerNotAllowed(agent, miner);
    }

    /// @notice Buying cover: checks the buyer's premium spend and the underwriter's exposure in one call.
    function authorizeCover(address buyer, uint256 premium, uint256 deadlineBlocks, address underwriter, uint256 payout)
        external
        onlyConsumer
    {
        authorizeSpend(buyer, premium, deadlineBlocks);
        addExposure(underwriter, payout);
    }

    function addExposure(address agent, uint256 amount) public onlyConsumer {
        State storage s = state[agent];
        if (s.owner == address(0)) revert NotGuarded(agent);
        uint256 wouldBe = uint256(s.exposure) + amount;
        if (wouldBe > limits[agent].maxExposure) revert OverExposure(wouldBe, limits[agent].maxExposure);
        s.exposure = uint128(wouldBe);
        emit ExposureChanged(agent, wouldBe);
    }

    function releaseExposure(address agent, uint256 amount) external onlyConsumer {
        State storage s = state[agent];
        s.exposure = amount >= s.exposure ? 0 : s.exposure - uint128(amount);
        emit ExposureChanged(agent, s.exposure);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function remainingToday(address agent) external view returns (uint256) {
        State storage s = state[agent];
        uint256 spent = s.day == uint64(block.timestamp / 1 days) ? s.spentToday : 0;
        uint256 budget = limits[agent].dailyBudget;
        return spent >= budget ? 0 : budget - spent;
    }
}
