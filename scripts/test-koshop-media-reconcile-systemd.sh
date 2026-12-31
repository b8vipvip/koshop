#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
service="$root/deploy/systemd/koshop-media-reconcile.service"
timer="$root/deploy/systemd/koshop-media-reconcile.timer"
env_example="$root/deploy/systemd/koshop-media-reconcile.env.example"

grep -Fq 'Requires=docker.service' "$service"
grep -Fq 'User=root' "$service"
grep -Fq 'ExecStartPre=/usr/bin/docker exec ${KOSHOP_LHC_CONTAINER} /bin/true' "$service"
grep -Fq 'docker exec --user www-data --workdir /var/www/html' "$service"
grep -Fq -- '--env KOSHOP_UPLOAD_DIR=${KOSHOP_UPLOAD_DIR}' "$service"
grep -Fq 'php cron.php -s site_admin -c cron/koshop_media_uploads' "$service"
if grep -Eq '^User=www-data|^Group=www-data|^WorkingDirectory=/var/www/live-helper-chat|^ExecStart=/usr/bin/php ' "$service"; then
  echo 'Reconciliation must execute PHP inside the configured LHC container.' >&2
  exit 1
fi

grep -Fq 'KOSHOP_LHC_CONTAINER=koshop-lhc-php' "$env_example"
grep -Fq 'KOSHOP_UPLOAD_DIR=/var/www/html/var/koshop_uploads' "$env_example"
grep -Fq 'OnUnitActiveSec=1h' "$timer"
grep -Fq 'Persistent=true' "$timer"

echo 'PASS Dockerized LHC media reconciliation service contract.'
