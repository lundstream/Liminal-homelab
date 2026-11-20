# Development-only Docker host: Docker-in-Docker plus sshd and a user in the
# docker group. Isolated from the workstation's own Docker. Never deploy this.
FROM docker:29-dind
RUN apk add --no-cache openssh-server bash sudo docker-cli-compose \
 && adduser -D -s /bin/bash liminal \
 && sed -i 's/^liminal:!:/liminal:*:/' /etc/shadow \
 && (addgroup -S docker 2>/dev/null || true) \
 && addgroup liminal docker \
 && echo 'liminal ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/liminal \
 && mkdir -p /etc/ssh/sshd_config.d \
 && printf 'StrictModes no\nAuthorizedKeysFile /keys/authorized_keys\nPasswordAuthentication no\nAllowStreamLocalForwarding yes\n' > /etc/ssh/sshd_config.d/liminal-dev.conf
COPY start.sh /start.sh
RUN chmod +x /start.sh
EXPOSE 22
ENTRYPOINT ["/start.sh"]
