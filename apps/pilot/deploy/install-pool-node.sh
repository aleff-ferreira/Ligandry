#!/bin/sh
# Run as root on a pre-provisioned worker, from the root of the transfer bundle.
# public_key is the broker's unique *public* ed25519 key for this workstation.
set -eu
umask 077
[ "$(id -u)" = 0 ]
sha256sum --check --status SHA256SUMS
account=ligandry-node
dest=/opt/ligandry-node
home=/var/lib/ligandry-node
[ "$(getent passwd "$account" | cut -d: -f6)" = "$home" ]
[ "$(wc -l < public_key)" = 1 ]
grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+( .*)?$' public_key
ssh-keygen -l -f public_key >/dev/null
install -d -g "$account" -m 0750 "$dest" "$home" "$home/.ssh"
version=$(mktemp -d "$dest/release-XXXXXXXX")
for dir in compute_pool code code/engines code/reference; do
    install -d -g "$account" -m 0750 "$version/$dir"
done
for path in compute_pool/__init__.py compute_pool/wire.py compute_pool/contract.py compute_pool/inventory.py \
    compute_pool/node.py compute_pool/sandbox.py code/probe.py code/cellgemma.py code/reference/cellgemma_files.json \
    code/engines/cellgemma_worker.py code/engines/dynamicbind_worker.py config.json; do
    install -g "$account" -m 0640 "$path" "$version/$path"
done
chgrp "$account" "$version"
chmod 0750 "$version"
# This is a dedicated locked account. Never modify an operator's authorized_keys.
keys="$home/.ssh/authorized_keys"
if [ -e "$keys" ] && { [ "$(wc -l < "$keys")" != 1 ] || ! grep -q '^restrict,command="/usr/bin/python3 -IB /opt/ligandry-node/current/compute_pool/node.py" ssh-ed25519 ' "$keys"; }; then
    echo 'Unexpected authorized_keys file on the worker account' >&2
    exit 1
fi
{ printf '%s' 'restrict,command="/usr/bin/python3 -IB /opt/ligandry-node/current/compute_pool/node.py" '; cat public_key; } > "$keys.new"
chgrp "$account" "$keys.new"
chmod 0640 "$keys.new"
ln -s "$version" "$version.link"
mv -Tf "$version.link" "$dest/current"
mv -Tf "$keys.new" "$keys"
echo "Active worker $version"
