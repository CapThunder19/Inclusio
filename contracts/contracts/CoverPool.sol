// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BtcRelay} from "./bitcoin/BtcRelay.sol";
import {BtcTxVerifier} from "./bitcoin/BtcTxVerifier.sol";
import {SpendGuard} from "./SpendGuard.sol";
import {AgentRegistry} from "./AgentRegistry.sol";
import {CoverLogic} from "./CoverLogic.sol";
import {CoverSettlement} from "./CoverSettlement.sol";

/// @title CoverPool
/// @notice Confirmation cover: a buyer pays a premium so that, if its coins
///         (an outpoint) have not moved on Bitcoin by a deadline height, it
///         receives a fixed payout. An underwriter signs a quote off-chain
///         (sold over x402) and its payout collateral is locked in full when
///         the policy is bought.
///
///         Outcome is decided by Bitcoin proofs only:
///         - anyone proves a confirmed spend of the outpoint before the deadline
///           -> policy fulfilled, collateral returns to the underwriter;
///         - no such proof by deadline + confirmations + claim window
///           -> the buyer claims the payout.
///
///         Keying on the outpoint means a buyer cannot collect by replacing its
///         transaction: any confirmed spend of the coins fulfils the policy.
/// @dev Purchase logic lives in CoverLogic and settlement in CoverSettlement
///      (external libraries); this contract holds the state and funds.
contract CoverPool {
    /// @dev EIP-712 domain: name "Inclusio CoverPool", version "1", this chain and contract.
    bytes32 public immutable domainSeparator;
    IERC20 internal immutable token;
    BtcRelay internal immutable relay;
    BtcTxVerifier internal immutable verifier;
    SpendGuard internal immutable guard;
    AgentRegistry internal immutable registry;
    uint256 internal immutable minConfirmations;
    uint256 internal immutable claimWindow;

    CoverLogic.Policy[] internal _policies;
    mapping(address underwriter => mapping(uint256 nonce => bool)) public nonceUsed;

    event PolicyBought(uint256 indexed id, address indexed buyer, address indexed underwriter, uint256 payout);
    event PolicyFulfilled(uint256 indexed id, bytes32 txid, uint64 height);
    event PolicyClaimed(uint256 indexed id, address indexed buyer, uint256 payout);

    constructor(
        IERC20 token_,
        BtcTxVerifier verifier_,
        SpendGuard guard_,
        AgentRegistry registry_,
        uint256 minConfirmations_,
        uint256 claimWindow_
    ) {
        token = token_;
        verifier = verifier_;
        relay = verifier_.relay();
        guard = guard_;
        registry = registry_;
        minConfirmations = minConfirmations_;
        claimWindow = claimWindow_;
        domainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Inclusio CoverPool"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    /// @notice Buys cover with an underwriter-signed quote. Only the quote's buyer may call it.
    function buy(CoverLogic.Quote calldata q, bytes calldata signature) external returns (uint256 id) {
        id = CoverLogic.buy(_policies, nonceUsed, _deps(), domainSeparator, q, signature);
        emit PolicyBought(id, q.buyer, q.underwriter, q.payout);
    }

    /// @notice Proves the covered coins moved in time. Anyone may call it.
    function fulfill(uint256 id, bytes calldata rawTx, uint64 height, bytes calldata proof, uint256 index) external {
        bytes32 txid = CoverSettlement.fulfill(_policies[id], _deps(), rawTx, height, proof, index);
        emit PolicyFulfilled(id, txid, height);
    }

    /// @notice Pays the buyer if no confirmed spend was proven in time.
    function claim(uint256 id) external {
        CoverLogic.Policy storage p = _policies[id];
        CoverSettlement.claim(p, _deps());
        emit PolicyClaimed(id, p.buyer, p.payout);
    }

    function hashQuote(CoverLogic.Quote calldata q) external view returns (bytes32) {
        return CoverLogic.digest(domainSeparator, q);
    }

    function _deps() internal view returns (CoverLogic.Deps memory) {
        return CoverLogic.Deps(token, relay, verifier, guard, registry, minConfirmations, claimWindow);
    }

    /// @notice token, verifier, guard, registry, min confirmations, claim window
    function config() external view returns (address, address, address, address, uint256, uint256) {
        return (address(token), address(verifier), address(guard), address(registry), minConfirmations, claimWindow);
    }

    function getPolicy(uint256 id) external view returns (CoverLogic.Policy memory) {
        return _policies[id];
    }

    function policyCount() external view returns (uint256) {
        return _policies.length;
    }
}
