#!/bin/sh
# Starts sshd, then the Docker daemon with its socket owned by the docker group.
set -e
ssh-keygen -A >/dev/null
/usr/sbin/sshd -e
exec dockerd-entrypoint.sh dockerd --group docker
