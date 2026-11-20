# Development-only Linux target: Debian with sshd and a passwordless-sudo user.
# Used to exercise the real SSH, Linux and Docker providers from the workstation.
# Never deploy this anywhere.
ARG BASE=debian:trixie-slim
FROM ${BASE}
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssh-server sudo ca-certificates procps \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -s /bin/bash liminal \
 && echo 'liminal ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/liminal && chmod 440 /etc/sudoers.d/liminal \
 && mkdir -p /run/sshd \
 && printf 'StrictModes no\nAuthorizedKeysFile /keys/authorized_keys\nPasswordAuthentication no\nAllowStreamLocalForwarding yes\n' > /etc/ssh/sshd_config.d/liminal-dev.conf
EXPOSE 22
CMD ["/bin/sh", "-c", "ssh-keygen -A >/dev/null && exec /usr/sbin/sshd -D -e"]
