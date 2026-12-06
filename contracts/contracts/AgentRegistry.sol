// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title AgentRegistry
/// @notice ERC-8004-style identity and reputation for market agents.
///         Agents register a capability (e.g. "btc-inclusion", "confirmation-cover")
///         and an endpoint. Reputation is not self-reported: only the market
///         contracts (reporters) record outcomes, and only after a Bitcoin proof
///         decided the result.
contract AgentRegistry is Ownable {
    struct Agent {
        address wallet;
        uint64 registeredAt;
        uint32 successes;
        uint32 failures;
        string capability;
        string endpoint;
        string metadataURI;
    }

    error AlreadyRegistered(address wallet);
    error NotRegistered(address wallet);
    error NotReporter(address caller);
    error EmptyCapability();

    Agent[] internal _agents;
    mapping(address wallet => uint256 id) public agentIdOf; // ids start at 1
    mapping(bytes32 capability => uint256[] ids) internal _byCapability;
    mapping(address => bool) public isReporter;

    event Registered(uint256 indexed id, address indexed wallet, string capability, string endpoint);
    event EndpointUpdated(uint256 indexed id, string endpoint, string metadataURI);
    event OutcomeRecorded(uint256 indexed id, bool success, address indexed reporter);
    event ReporterSet(address indexed reporter, bool allowed);

    constructor(address admin) Ownable(admin) {}

    function register(string calldata capability, string calldata endpoint, string calldata metadataURI)
        external
        returns (uint256 id)
    {
        if (agentIdOf[msg.sender] != 0) revert AlreadyRegistered(msg.sender);
        if (bytes(capability).length == 0) revert EmptyCapability();
        _agents.push(Agent(msg.sender, uint64(block.timestamp), 0, 0, capability, endpoint, metadataURI));
        id = _agents.length;
        agentIdOf[msg.sender] = id;
        _byCapability[keccak256(bytes(capability))].push(id);
        emit Registered(id, msg.sender, capability, endpoint);
    }

    function updateEndpoint(string calldata endpoint, string calldata metadataURI) external {
        uint256 id = agentIdOf[msg.sender];
        if (id == 0) revert NotRegistered(msg.sender);
        Agent storage a = _agents[id - 1];
        a.endpoint = endpoint;
        a.metadataURI = metadataURI;
        emit EndpointUpdated(id, endpoint, metadataURI);
    }

    function setReporter(address reporter, bool allowed) external onlyOwner {
        isReporter[reporter] = allowed;
        emit ReporterSet(reporter, allowed);
    }

    /// @notice Records a proof-backed outcome. Unregistered wallets are ignored,
    ///         so markets never fail because a counterparty skipped registration.
    function recordOutcome(address wallet, bool success) external {
        if (!isReporter[msg.sender]) revert NotReporter(msg.sender);
        uint256 id = agentIdOf[wallet];
        if (id == 0) return;
        Agent storage a = _agents[id - 1];
        if (success) a.successes++;
        else a.failures++;
        emit OutcomeRecorded(id, success, msg.sender);
    }

    function getAgent(uint256 id) external view returns (Agent memory) {
        return _agents[id - 1];
    }

    function agentCount() external view returns (uint256) {
        return _agents.length;
    }

    function findByCapability(string calldata capability) external view returns (uint256[] memory) {
        return _byCapability[keccak256(bytes(capability))];
    }
}
