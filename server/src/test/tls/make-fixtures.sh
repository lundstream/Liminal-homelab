#!/usr/bin/env bash
# Item 50: the certificates the certificate watch is tested with, made once and committed. Fixed
# dates, so the tests can move the fake clock across them. Test material only: the keys protect
# nothing. Run from this folder with any openssl 3 (Git for Windows ships one):
#   bash make-fixtures.sh
#
#   long.pem      self-signed, CN long.test, 2026-01-01 to 2036-01-01 (a leaf without keyCertSign)
#   ca.pem        "Fixture Test CA", 2026-01-01 to 2036-01-01
#   expiring.pem  issued by the CA, CN expiring.test, 2026-11-01 to 2026-12-10 00:00 UTC
#   expired.pem   issued by the CA, CN expired.test, 2026-10-01 to 2026-11-20 00:00 UTC
#   *-chain.pem   the leaf and the CA, as a server sends them
set -euo pipefail
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"
WORK="$(mktemp -d)"
export WORK
trap 'rm -rf "$WORK"' EXIT

cat > "$WORK/ca.cnf" <<'EOF'
[ ca ]
default_ca = fixture
[ fixture ]
database = $ENV::WORK/index.txt
new_certs_dir = $ENV::WORK
serial = $ENV::WORK/serial
default_md = sha256
policy = anything
copy_extensions = copy
unique_subject = no
email_in_dn = no
[ anything ]
commonName = supplied
organizationName = optional
[ v3_ca ]
basicConstraints = critical, CA:true
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
[ v3_leaf ]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
EOF
: > "$WORK/index.txt"
echo 1000 > "$WORK/serial"

key() { openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1.key"; }
csr() { openssl req -new -key "$1.key" -subj "$2" ${3:+-addext "subjectAltName=$3"} -out "$WORK/$1.csr"; }
sign() { # name, start, end, extensions, [ca]
  if [ -n "${5:-}" ]; then
    openssl ca -config "$WORK/ca.cnf" -batch -notext -cert ca.pem -keyfile ca.key -in "$WORK/$1.csr" -out "$1.pem" -startdate "$2" -enddate "$3" -extensions "$4"
  else
    openssl ca -config "$WORK/ca.cnf" -batch -notext -selfsign -keyfile "$1.key" -in "$WORK/$1.csr" -out "$1.pem" -startdate "$2" -enddate "$3" -extensions "$4"
  fi
}

key ca;       csr ca '/CN=Fixture Test CA/O=Test fixtures';            sign ca 20260101000000Z 20360101000000Z v3_ca
key long;     csr long '/CN=long.test' 'DNS:long.test,IP:127.0.0.1';   sign long 20260101000000Z 20360101000000Z v3_leaf
key expiring; csr expiring '/CN=expiring.test/O=Test fixtures' 'DNS:expiring.test,DNS:www.expiring.test,IP:127.0.0.1'
sign expiring 20261101000000Z 20261210000000Z v3_leaf ca
key expired;  csr expired '/CN=expired.test' 'DNS:expired.test';      sign expired 20261001000000Z 20261120000000Z v3_leaf ca
cat expiring.pem ca.pem > expiring-chain.pem
cat expired.pem ca.pem > expired-chain.pem
for f in long ca expiring expired; do openssl x509 -in "$f.pem" -noout -subject -issuer -startdate -enddate; done
