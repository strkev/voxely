#!/usr/bin/env bash
# Voxely – remove the old Node.js/Docker/nginx installation before a fresh setup.
#
#   sudo ./deploy/cleanup-legacy.sh [--app-dir /path/to/old/checkout] [--user OLDUSER] [--yes]
#                                   [--keep-nginx] [--keep-docker-images]
#
# Removes (only things the old setup.sh created):
#   • pm2 processes of the old app (names from ecosystem.config.cjs in --app-dir, plus
#     voxely-backend/-frontend, dc-backend/-frontend) and pm2 autostart, if nothing else runs
#   • Docker containers voxely-postgres, voxely-redis, voxely-livekit + their volumes
#     (THIS DELETES THE OLD DATABASE – export it first if you need it, see below)
#   • nginx site "voxely". If nginx serves no other site, nginx is stopped + disabled
#     and the certbot certificate is deleted, so Voxely can own 80/443. If other sites
#     exist (or --keep-nginx), nginx, certbot and all certificates stay untouched.
#   • old ufw rules (3000, 4000, 7880, 7443, 7882/udp)
#   • the old checkout (only with --app-dir)
#
# Optional backup of the old database before running this:
#   sudo docker exec voxely-postgres pg_dumpall -U postgres > voxely-legacy.sql
set -euo pipefail

APP_DIR=""
OLD_USER="${SUDO_USER:-}"
ASSUME_YES=0
KEEP_NGINX=0
KEEP_IMAGES=0

while [ $# -gt 0 ]; do
  case "$1" in
    --app-dir) APP_DIR="${2:-}"; shift 2 ;;
    --user) OLD_USER="${2:-}"; shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --keep-nginx) KEEP_NGINX=1; shift ;;
    --keep-docker-images) KEEP_IMAGES=1; shift ;;
    -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }

if [ -n "$APP_DIR" ]; then
  APP_DIR=$(cd "$APP_DIR" 2>/dev/null && pwd) || { echo "--app-dir does not exist" >&2; exit 2; }
  case "$APP_DIR" in
    /|/root|/home|/home/*/|/usr|/usr/*|/etc|/etc/*|/var|/opt) echo "refusing to delete $APP_DIR" >&2; exit 2 ;;
  esac
  [ -e "$APP_DIR/setup.sh" ] || [ -d "$APP_DIR/backend" ] || [ -d "$APP_DIR/frontend" ] \
    || { echo "$APP_DIR does not look like an old Voxely checkout (no setup.sh/backend/frontend)" >&2; exit 2; }
fi

echo "This removes the old Voxely installation from this server:"
echo "  pm2 apps, Docker containers + volumes (old database!), nginx site, certbot cert, old firewall rules"
[ -n "$APP_DIR" ] && echo "  and the directory: $APP_DIR"
if [ "$ASSUME_YES" -ne 1 ]; then
  read -r -p "Type 'delete' to continue: " answer
  [ "$answer" = "delete" ] || { echo "aborted"; exit 1; }
fi

as_old_user() {
  if [ -n "$OLD_USER" ] && [ "$OLD_USER" != root ]; then runuser -u "$OLD_USER" -- "$@"; else "$@"; fi
}

# ── pm2 ──────────────────────────────────────────────────────────────────────
step "pm2"
if as_old_user sh -c 'command -v pm2' >/dev/null 2>&1; then
  PM2_APPS="voxely-backend voxely-frontend dc-backend dc-frontend"
  if [ -n "$APP_DIR" ] && [ -f "$APP_DIR/ecosystem.config.cjs" ]; then
    PM2_APPS="$PM2_APPS $(grep -oE "name:[[:space:]]*['\"][^'\"]+['\"]" "$APP_DIR/ecosystem.config.cjs" | sed -E "s/^name:[[:space:]]*['\"]//; s/['\"]\$//" | tr '\n' ' ')"
  fi
  removed=""
  for app in $(printf '%s' "$PM2_APPS" | tr -s ' ' '\n' | sort -u); do
    as_old_user pm2 delete "$app" >/dev/null 2>&1 && removed="$removed $app"
  done
  note "removed pm2 apps:${removed:- none found}"
  as_old_user pm2 save --force >/dev/null 2>&1 || true
  if [ "$(as_old_user pm2 jlist 2>/dev/null | tr -d '[:space:]')" = "[]" ]; then
    for unit in /etc/systemd/system/pm2-*.service; do
      [ -e "$unit" ] || continue
      systemctl disable --now "$(basename "$unit")" >/dev/null 2>&1 || true
      rm -f "$unit"
      note "removed $(basename "$unit") (no other pm2 apps left)"
    done
    systemctl daemon-reload
  fi
else
  note "pm2 not installed"
fi

# ── Docker ───────────────────────────────────────────────────────────────────
step "Docker containers and volumes"
if command -v docker >/dev/null 2>&1; then
  for c in voxely-postgres voxely-redis voxely-livekit; do
    if docker container inspect "$c" >/dev/null 2>&1; then
      img=$(docker container inspect -f '{{.Config.Image}}' "$c")
      docker rm -f "$c" >/dev/null && note "removed container $c"
      if [ "$KEEP_IMAGES" -eq 0 ] && docker image rm "$img" >/dev/null 2>&1; then note "removed image $img"; fi
    fi
  done
  for v in voxely-postgres-data voxely-redis-data; do
    docker volume rm "$v" >/dev/null 2>&1 && note "removed volume $v" || true
  done
  note "Docker itself is left installed (remove with: apt-get purge docker-ce docker-ce-cli containerd.io)"
else
  note "Docker not installed"
fi

# ── nginx + certbot ──────────────────────────────────────────────────────────
step "nginx and certbot"
OTHER_SITES=""
if [ -d /etc/nginx/sites-enabled ]; then
  OTHER_SITES=$(find /etc/nginx/sites-enabled -mindepth 1 -maxdepth 1 ! -name voxely ! -name default -printf '%f ' 2>/dev/null)
fi
if [ -n "$OTHER_SITES" ] && [ "$KEEP_NGINX" -eq 0 ]; then
  KEEP_NGINX=1
  note "nginx also serves: $OTHER_SITES-> nginx and certbot stay, Voxely will run behind nginx"
fi
DOMAINS=""
if [ -f /etc/nginx/sites-available/voxely ]; then
  DOMAINS=$(sed -n 's/^\s*server_name\s\+\([^;]*\);.*/\1/p' /etc/nginx/sites-available/voxely | tr ' ' '\n' | grep -v '^_$' | sort -u | tr '\n' ' ')
fi
rm -f /etc/nginx/sites-enabled/voxely /etc/nginx/sites-available/voxely && note "removed nginx site 'voxely'"
if [ "$KEEP_NGINX" -eq 1 ]; then
  # Other sites keep running; the certificate of the Voxely domain is reused by setup-server.sh.
  if command -v nginx >/dev/null 2>&1 && systemctl is-active --quiet nginx; then
    if nginx -t >/dev/null 2>&1; then systemctl reload nginx && note "nginx reloaded (other sites unaffected)"
    else echo "warning: nginx -t fails after removing the voxely site – check with: sudo nginx -t" >&2; fi
  fi
else
  if command -v certbot >/dev/null 2>&1; then
    for d in $DOMAINS; do
      certbot delete --non-interactive --cert-name "$d" >/dev/null 2>&1 && note "deleted certificate $d" || true
    done
  fi
  rm -f /etc/cron.d/certbot-renew
fi
if command -v nginx >/dev/null 2>&1 && [ "$KEEP_NGINX" -eq 0 ]; then
  systemctl disable --now nginx >/dev/null 2>&1 || true
  systemctl disable --now certbot.timer >/dev/null 2>&1 || true
  note "nginx stopped and disabled (Voxely serves 80/443 itself). Remove with: apt-get purge nginx certbot"
fi

# ── cron ─────────────────────────────────────────────────────────────────────
step "crontab entries"
for u in root ${OLD_USER:+"$OLD_USER"}; do
  if crontab -u "$u" -l >/dev/null 2>&1; then
    current=$(crontab -u "$u" -l)
    filtered=$(printf '%s\n' "$current" | grep -viE 'voxely|auto-security-fix' || true)
    if [ "$current" != "$filtered" ]; then
      printf '%s\n' "$filtered" | crontab -u "$u" -
      note "removed voxely entries from $u's crontab"
    fi
  fi
done

# ── firewall ─────────────────────────────────────────────────────────────────
step "old firewall rules"
if command -v ufw >/dev/null 2>&1; then
  for rule in 3000/tcp 4000/tcp 7880/tcp 7443/tcp 7882/udp; do
    ufw delete allow "$rule" >/dev/null 2>&1 && note "removed ufw rule $rule" || true
  done
fi

# ── old checkout ─────────────────────────────────────────────────────────────
if [ -n "$APP_DIR" ]; then
  step "old checkout"
  rm -rf -- "$APP_DIR" && note "deleted $APP_DIR"
fi

if [ "$KEEP_NGINX" -eq 0 ]; then
  for port in 80 443; do
    if [ -n "$(ss -ltnH "sport = :$port" 2>/dev/null)" ]; then
      echo "warning: port $port is still in use:" >&2
      ss -ltnpH "sport = :$port" >&2
    fi
  done
fi
printf '\n\033[32mLegacy installation removed. Next: sudo ./deploy/setup-server.sh --domain … --email …\033[0m\n'
