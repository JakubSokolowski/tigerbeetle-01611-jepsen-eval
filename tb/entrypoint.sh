#!/bin/sh
set -eu

REPLICA="${TB_REPLICA:?TB_REPLICA is required}"
DATA_DIR="/var/lib/tigerbeetle"
DATA_FILE="${DATA_DIR}/0_${REPLICA}.tigerbeetle"

resolve_ip() {
  host="$1"
  i=0
  while [ "$i" -lt 80 ]; do
    ip=$(getent ahostsv4 "$host" 2>/dev/null | awk '{print $1; exit}')
    if [ -z "$ip" ]; then
      ip=$(getent hosts "$host" 2>/dev/null | awk '{print $1; exit}')
    fi
    if [ -n "$ip" ]; then
      echo "$ip"
      return 0
    fi
    i=$((i + 1))
    sleep 0.1
  done
  echo "failed to resolve $host" >&2
  return 1
}

IP0=$(resolve_ip tb0)
IP1=$(resolve_ip tb1)
IP2=$(resolve_ip tb2)
ADDRS="${IP0}:3000,${IP1}:3000,${IP2}:3000"

mkdir -p "$DATA_DIR"
if [ ! -f "$DATA_FILE" ]; then
  echo "tb${REPLICA}: formatting ${DATA_FILE} for 3-node cluster (${ADDRS})"
  /usr/local/bin/tigerbeetle format \
    --cluster=0 \
    --replica="${REPLICA}" \
    --replica-count=3 \
    --development \
    "$DATA_FILE"
fi

echo "tb${REPLICA}: starting TigerBeetle 0.16.11 addresses=${ADDRS}"
exec /usr/local/bin/tigerbeetle start \
  --development \
  --cache-grid=64MiB \
  --addresses="${ADDRS}" \
  "$DATA_FILE"
