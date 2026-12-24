#!/usr/bin/env bash
# End-to-end smoke test against a running API: create → collect → payout.
# Usage: API=http://localhost:3000 ADMIN_USER=admin ADMIN_PASSWORD=... ./scripts/smoke-test.sh
# Requires EXPOSE_DEV_PAYOUT_CODES=true on the server (development only) and curl + node.
set -euo pipefail
API=${API:-http://localhost:3000}
H='content-type: application/json'
J() { node -pe "const o=JSON.parse(require('fs').readFileSync(0));$1"; }

curl -sf "$API/api/health" | J "'health: '+o.status+' / db '+o.database"
LOGIN=$(curl -s -X POST "$API/api/auth/login" -H "$H" -d "{\"username\":\"${ADMIN_USER:-admin}\",\"password\":\"$ADMIN_PASSWORD\"}")
T=$(echo "$LOGIN" | J "o.token")
if [ "$(echo "$LOGIN" | J "o.user.mustChangePassword")" = "true" ]; then
  echo "admin must change password first: set NEW_ADMIN_PASSWORD to do it here"; [ -n "${NEW_ADMIN_PASSWORD:-}" ] || exit 1
  curl -sf -X POST "$API/api/auth/change-password" -H "$H" -H "Authorization: Bearer $T" \
    -d "{\"currentPassword\":\"$ADMIN_PASSWORD\",\"newPassword\":\"$NEW_ADMIN_PASSWORD\"}"
  echo "password changed"
fi
A="Authorization: Bearer $T"

curl -s -X POST "$API/api/admin/exchange-rates" -H "$H" -H "$A" -d '{"fromCurrency":"USD","toCurrency":"ZMW","rate":"26.5","reason":"smoke test"}' >/dev/null || true
B=$(curl -sf "$API/api/branches" -H "$A")
HRE=$(echo "$B" | J "o.branches.find(b=>b.code==='HRE-001').id")
LSK=$(echo "$B" | J "o.branches.find(b=>b.code==='LSK-001').id")
PHONE="+26377$(date +%s | tail -c 8)"
C=$(curl -sf -X POST "$API/api/customers" -H "$H" -H "$A" -d "{\"fullName\":\"Smoke Sender\",\"phone\":\"$PHONE\",\"countryCode\":\"ZW\"}" | J "o.id")
TX=$(curl -sf -X POST "$API/api/transactions" -H "$H" -H "$A" -H "Idempotency-Key: smoke-$(date +%s%N)" \
  -d "{\"sendingBranchId\":\"$HRE\",\"receivingBranchId\":\"$LSK\",\"sendAmount\":\"100.00\",\"senderCustomerId\":\"$C\",\"recipient\":{\"fullName\":\"Smoke Recipient\",\"phone\":\"+260970000099\"}}")
echo "$TX" | J "'created:   '+[o.reference,o.status,'collect',o.totalCollectAmount,o.sendCurrency,'pay',o.payoutAmount,o.payoutCurrency].join(' ')"
ID=$(echo "$TX" | J "o.id")
COL=$(curl -sf -X POST "$API/api/transactions/$ID/collect" -H "$H" -H "$A" -d '{}')
echo "$COL" | J "'collected: '+o.transaction.status+' / payout '+o.transaction.payoutStatus"
CODE=$(echo "$COL" | J "o.devPayoutCode")
curl -sf -X POST "$API/api/transactions/$ID/payout" -H "$H" -H "$A" -d "{\"code\":\"$CODE\"}" | J "'paid out:  '+o.transaction.status+' '+o.payout.amount+' '+o.payout.currency"
sleep 3
curl -sf "$API/api/admin/notifications?transactionId=$ID" -H "$A" | J "'whatsapp:  '+o.notifications.map(n=>n.status+' ('+n.lastError+')').join()"
curl -sf "$API/api/events?afterSeq=0&limit=500" -H "$A" | J "'events:    '+o.events.filter(e=>e.payload.transactionId==='$ID').map(e=>e.eventType).join(', ')"
echo "smoke test passed"
