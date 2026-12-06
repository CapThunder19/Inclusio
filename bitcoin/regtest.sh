#!/usr/bin/env bash
# Local Bitcoin regtest node for the Inclusio demo.
#
#   bitcoin/regtest.sh start   start bitcoind (creates wallets and mines 101 blocks on first run)
#   bitcoin/regtest.sh stop    stop bitcoind
#   bitcoin/regtest.sh reset   stop and wipe the chain
#   bitcoin/regtest.sh cli ... run bitcoin-cli against the node
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${BTC_DATADIR:-$HOME/.inclusio-regtest}"
RPC_USER="${BTC_RPC_USER:-inclusio}"
RPC_PASS="${BTC_RPC_PASS:-inclusio}"
RPC_PORT="${BTC_RPC_PORT:-18443}"

BITCOIND="${BITCOIND:-$(command -v bitcoind || echo "$HOME/.local/bin/bitcoind")}"
BITCOIN_CLI="${BITCOIN_CLI:-$(command -v bitcoin-cli || echo "$HOME/.local/bin/bitcoin-cli")}"

cli() {
  "$BITCOIN_CLI" -regtest -datadir="$DATA" -rpcuser="$RPC_USER" -rpcpassword="$RPC_PASS" -rpcport="$RPC_PORT" "$@"
}

start() {
  mkdir -p "$DATA"
  if cli getblockchaininfo >/dev/null 2>&1; then
    echo "bitcoind already running"
  else
    "$BITCOIND" -regtest -daemon -datadir="$DATA" \
      -rpcuser="$RPC_USER" -rpcpassword="$RPC_PASS" -rpcport="$RPC_PORT" -rpcbind=0.0.0.0 -rpcallowip=0.0.0.0/0 \
      -fallbackfee=0.00001 -minrelaytxfee=0.00000100 -txindex=1 -server=1 -listen=0
    for _ in $(seq 1 60); do
      cli getblockchaininfo >/dev/null 2>&1 && break
      sleep 0.5
    done
  fi

  for w in miner buyer; do
    if ! cli -rpcwallet="$w" getwalletinfo >/dev/null 2>&1; then
      cli loadwallet "$w" >/dev/null 2>&1 || cli createwallet "$w" >/dev/null
    fi
  done

  local height
  height="$(cli getblockcount)"
  if [ "$height" -lt 101 ]; then
    echo "mining initial blocks..."
    cli generatetoaddress 101 "$(cli -rpcwallet=miner getnewaddress)" >/dev/null
    # fund the buyer with a handful of separate coins
    for _ in 1 2 3 4 5; do
      cli -rpcwallet=miner sendtoaddress "$(cli -rpcwallet=buyer getnewaddress)" 1 >/dev/null
    done
    cli generatetoaddress 1 "$(cli -rpcwallet=miner getnewaddress)" >/dev/null
  fi
  echo "regtest ready at height $(cli getblockcount) (rpc 127.0.0.1:$RPC_PORT, data $DATA)"
}

stop() {
  cli stop >/dev/null 2>&1 && echo "bitcoind stopping" || echo "bitcoind not running"
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  reset)
    stop
    sleep 2
    rm -rf "$DATA/regtest"
    echo "regtest chain wiped"
    ;;
  cli)
    shift
    cli "$@"
    ;;
  *)
    echo "usage: $0 {start|stop|reset|cli ...}"
    exit 1
    ;;
esac
