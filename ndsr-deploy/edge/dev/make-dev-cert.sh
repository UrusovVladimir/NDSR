#!/usr/bin/env bash
# DEV: свой CA и wildcard-сертификат для ndsr.localhost и *.ndsr.localhost.
# Браузеры сами направляют *.localhost на 127.0.0.1 — DNS не нужен.
# Чтобы не было предупреждения, импортируйте dev/state/certs/ndsr-dev-ca.crt
# в браузер как доверенный центр сертификации (только на своей машине!).
set -euo pipefail
cd "$(dirname "$0")"
D=state/certs
DOMAIN=${1:-ndsr.localhost}
mkdir -p "$D"; umask 077
if [ ! -f "$D/ndsr-dev-ca.key" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 \
    -keyout "$D/ndsr-dev-ca.key" -out "$D/ndsr-dev-ca.crt" -subj "/CN=NDSR dev CA"
fi
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout "$D/wildcard.key" -out "$D/wildcard.csr" -subj "/CN=$DOMAIN"
cat > "$D/ext.cnf" <<EXT
basicConstraints=CA:FALSE
keyUsage=digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=DNS:$DOMAIN,DNS:*.$DOMAIN
EXT
openssl x509 -req -in "$D/wildcard.csr" -CA "$D/ndsr-dev-ca.crt" -CAkey "$D/ndsr-dev-ca.key" \
  -CAcreateserial -days 397 -extfile "$D/ext.cnf" -out "$D/wildcard.crt"
chmod 644 "$D/ndsr-dev-ca.crt" "$D/wildcard.crt"
echo "OK: $D/wildcard.crt, CA: $D/ndsr-dev-ca.crt"
