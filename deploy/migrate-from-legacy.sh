#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# Voxely – move a server from the old Node/Docker version to the Go version
# and keep all accounts (name + password), friendships and friend requests.
#
#   sudo ./deploy/migrate-from-legacy.sh --domain voxely.example.com --email admin@example.com \
#        --binary ./voxely-linux-amd64 [--app-dir /path/to/old/voxely] [--user OLDUSER]
#        [--invite-code CODE | --open-registration] [--container voxely-postgres]
#        [--legacy-db NAME] [--legacy-db-url URL] [--behind-nginx] [--yes]
#
# If nginx also serves other sites on this server, they keep running and Voxely
# is set up behind nginx (detected automatically; see setup-server.sh).
#
# Steps:
#   1. export   – full backup (pg_dump) + accounts/friends as CSV into
#                 /root/voxely-migration-<time>/ (root only). Nothing is changed yet.
#   2. cleanup  – deploy/cleanup-legacy.sh (pm2, Docker, nginx, certbot, old rules)
#   3. setup    – deploy/setup-server.sh (PostgreSQL, LiveKit, Voxely, HTTPS)
#   4. import   – accounts, friendships and open friend requests into the new database
#
# Kept:     user id, name, password (bcrypt hash – upgraded to Argon2id on the
#           next login), avatar colour, friendships, open friend requests.
# Dropped:  chat history (the new version never stores chat), old rooms/links,
#           sessions (everybody logs in once again with the same name/password).
#
# Other modes:
#   --export-only               only step 1 (safe dry run, old installation keeps running)
#   --import DIR                only step 4 from an earlier export (idempotent)
#   --target-db-url URL         with --import: import into this database instead of
#                               the local one (testing)
# ──────────────────────────────────────────────────────────────────────────────
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DOMAIN="" EMAIL="" BINARY="" INVITE_CODE="" OPEN_REGISTRATION=0
APP_DIR="" OLD_USER="${SUDO_USER:-}" CONTAINER="voxely-postgres" CONTAINER_SET=0 STARTED_CONTAINER=0 LEGACY_DB="" LEGACY_DB_URL=""
ASSUME_YES=0 EXPORT_ONLY=0 IMPORT_DIR="" TARGET_DB_URL="" BEHIND_NGINX=0

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { red "error: $*" >&2; exit 1; }
usage() { sed -n '2,34p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --binary) BINARY="${2:-}"; shift 2 ;;
    --invite-code) INVITE_CODE="${2:-}"; shift 2 ;;
    --open-registration) OPEN_REGISTRATION=1; shift ;;
    --app-dir) APP_DIR="${2:-}"; shift 2 ;;
    --user) OLD_USER="${2:-}"; shift 2 ;;
    --container) CONTAINER="${2:-}"; CONTAINER_SET=1; shift 2 ;;
    --legacy-db) LEGACY_DB="${2:-}"; shift 2 ;;
    --legacy-db-url) LEGACY_DB_URL="${2:-}"; shift 2 ;;
    --export-only) EXPORT_ONLY=1; shift ;;
    --import) IMPORT_DIR="${2:-}"; shift 2 ;;
    --target-db-url) TARGET_DB_URL="${2:-}"; shift 2 ;;
    --behind-nginx) BEHIND_NGINX=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage 0 ;;
    *) red "unknown option: $1"; usage 2 ;;
  esac
done

# ── helpers ──────────────────────────────────────────────────────────────────

# Reads KEY from a dotenv file without executing it.
env_value() {
  sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" 2>/dev/null | tail -n1 \
    | sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# psql against the OLD database (Docker container or URL). SQL is passed as $1.
legacy_psql() {
  if [ -n "$LEGACY_DB_URL" ]; then
    psql -X -q -v ON_ERROR_STOP=1 "$LEGACY_DB_URL" -c "$1"
  else
    docker exec -i "$CONTAINER" sh -c \
      'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "${POSTGRES_DB:-$POSTGRES_USER}" -c "$1"' \
      sh "$1"
  fi
}

legacy_dump() {
  if [ -n "$LEGACY_DB_URL" ]; then
    pg_dump --no-owner "$LEGACY_DB_URL"
  else
    docker exec -i "$CONTAINER" sh -c \
      'exec pg_dump --no-owner -U "$POSTGRES_USER" "${POSTGRES_DB:-$POSTGRES_USER}"'
  fi
}

# psql against the NEW database (local socket as the voxely role, or --target-db-url).
new_psql() {
  if [ -n "$TARGET_DB_URL" ]; then
    psql -X -q -v ON_ERROR_STOP=1 "$TARGET_DB_URL" "$@"
  else
    runuser -u voxely -- psql -X -q -v ON_ERROR_STOP=1 -h /var/run/postgresql -d voxely "$@"
  fi
}

# ── 1. export ────────────────────────────────────────────────────────────────

do_export() {
  local dir="$1"
  step "Exporting accounts from the old database"

  local old_url=""
  if [ -n "$APP_DIR" ] && [ -f "$APP_DIR/backend/.env" ]; then
    old_url=$(env_value "$APP_DIR/backend/.env" DATABASE_URL)
  fi
  if [ -z "$LEGACY_DB_URL" ] && [ "$CONTAINER_SET" -eq 0 ] && command -v docker >/dev/null 2>&1 \
     && ! docker container inspect "$CONTAINER" >/dev/null 2>&1; then
    # Older installations named the container differently: take the only PostgreSQL container.
    local found
    found=$(docker ps -a --format '{{.Names}} {{.Image}}' | awk '$2 ~ /(^|\/)postgres(:|@|$)/ {print $1}')
    if [ "$(printf '%s\n' "$found" | grep -c .)" -eq 1 ]; then
      CONTAINER=$found
      green "using PostgreSQL container '$CONTAINER'"
    elif [ -n "$found" ]; then
      die "several PostgreSQL containers found ($(echo "$found" | tr '\n' ' ')) – choose one with --container NAME"
    fi
  fi
  if [ -z "$LEGACY_DB_URL" ] && ! docker container inspect "$CONTAINER" >/dev/null 2>&1; then
    # No container: fall back to DATABASE_URL from the old backend/.env.
    LEGACY_DB_URL=$old_url
    [ -n "$LEGACY_DB_URL" ] || die "container '$CONTAINER' not found – pass --container, --legacy-db-url or --app-dir"
    green "using DATABASE_URL from $APP_DIR/backend/.env"
  fi
  # In a container, use the database name the old app used (DATABASE_URL path).
  if [ -z "$LEGACY_DB_URL" ] && [ -z "$LEGACY_DB" ] && [ -n "$old_url" ]; then
    LEGACY_DB=$(printf '%s' "$old_url" | sed -nE 's#^[a-z]+://[^/]*/([^?]+).*#\1#p')
  fi
  if [ -n "$LEGACY_DB_URL" ]; then
    # Prisma's ?schema=public is not understood by libpq.
    LEGACY_DB_URL=$(printf '%s' "$LEGACY_DB_URL" | sed -E 's/[?&]schema=[^&]*//; s/\?$//; s/\?&/?/')
    command -v psql >/dev/null || { apt-get install -y -qq postgresql-client >/dev/null || die "psql missing"; }
  else
    if [ "$(docker container inspect -f '{{.State.Running}}' "$CONTAINER")" != true ]; then
      docker start "$CONTAINER" >/dev/null
      STARTED_CONTAINER=1
    fi
    for _ in $(seq 1 20); do
      docker exec "$CONTAINER" sh -c 'pg_isready -q -U "$POSTGRES_USER"' && break
      sleep 1
    done
  fi
  if [ -n "$LEGACY_DB" ] && [ -z "$LEGACY_DB_URL" ]; then
    legacy_psql() {
      docker exec -i -e DB="$LEGACY_DB" "$CONTAINER" sh -c \
        'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$DB" -c "$1"' sh "$1"
    }
    legacy_dump() {
      docker exec -i -e DB="$LEGACY_DB" "$CONTAINER" sh -c 'exec pg_dump --no-owner -U "$POSTGRES_USER" "$DB"'
    }
  fi

  local err
  if ! err=$(legacy_psql 'SELECT 1 FROM "User" LIMIT 1' 2>&1 >/dev/null); then
    red "${err:-no output}" >&2
    if [ -n "$LEGACY_DB_URL" ]; then
      red "Connecting to the old database ($(printf '%s' "$LEGACY_DB_URL" | sed -E 's#//[^@/]*@#//***@#')) failed." >&2
      red "Is it running? Containers on this server:" >&2
      docker ps -a --format '  {{.Names}}  {{.Image}}  {{.Status}}' >&2 2>/dev/null || true
      die "start the old database, or pass --container NAME / --legacy-db-url URL"
    fi
    die "cannot read table \"User\" in container '$CONTAINER'${LEGACY_DB:+, database '$LEGACY_DB'} – wrong database? (--legacy-db NAME)"
  fi

  install -d -m 0700 "$dir"
  legacy_dump | gzip -9 > "$dir/legacy-full-backup.sql.gz"
  legacy_psql 'COPY (SELECT id, name, "passwordHash", "avatarColor", "createdAt", "updatedAt" FROM "User" ORDER BY "createdAt", id) TO STDOUT WITH (FORMAT csv, HEADER)' > "$dir/users.csv"
  legacy_psql 'COPY (SELECT "userId", "friendId", "createdAt" FROM "Friendship") TO STDOUT WITH (FORMAT csv, HEADER)' > "$dir/friendships.csv"
  legacy_psql 'COPY (SELECT "senderId", "receiverId", "createdAt" FROM "FriendRequest") TO STDOUT WITH (FORMAT csv, HEADER)' > "$dir/friend_requests.csv"
  if [ -n "$APP_DIR" ] && [ -f "$APP_DIR/backend/.env" ]; then
    install -m 0600 "$APP_DIR/backend/.env" "$dir/old-backend.env"
  fi
  chmod 0600 "$dir"/*

  for f in users friendships friend_requests; do
    # A line consisting of "\." would end COPY early during import.
    ! grep -qx '\\\.' "$dir/$f.csv" || die "$f.csv contains a '\\.' line – cannot import safely"
  done

  local users friends requests
  users=$(legacy_psql 'COPY (SELECT count(*) FROM "User") TO STDOUT')
  friends=$(legacy_psql 'COPY (SELECT count(*) FROM "Friendship") TO STDOUT')
  requests=$(legacy_psql 'COPY (SELECT count(*) FROM "FriendRequest") TO STDOUT')
  [ "$users" -gt 0 ] || die "the old database has no users – nothing to migrate (wrong database?)"
  green "exported $users users, $friends friendship rows, $requests friend requests → $dir"
  printf '%s\n' "$users" > "$dir/.user-count"
}

# ── 4. import ────────────────────────────────────────────────────────────────

do_import() {
  local dir="$1"
  step "Importing accounts into the new database"
  for f in users friendships friend_requests; do
    [ -f "$dir/$f.csv" ] || die "$dir/$f.csv missing"
  done
  {
    cat <<'SQL'
BEGIN;
CREATE TEMP TABLE l_users (id text, name text, password_hash text, avatar_color text, created_at text, updated_at text) ON COMMIT DROP;
CREATE TEMP TABLE l_friends (user_id text, friend_id text, created_at text) ON COMMIT DROP;
CREATE TEMP TABLE l_requests (sender_id text, receiver_id text, created_at text) ON COMMIT DROP;
COPY l_users FROM STDIN WITH (FORMAT csv, HEADER);
SQL
    cat "$dir/users.csv"; printf '\\.\n'
    echo 'COPY l_friends FROM STDIN WITH (FORMAT csv, HEADER);'
    cat "$dir/friendships.csv"; printf '\\.\n'
    echo 'COPY l_requests FROM STDIN WITH (FORMAT csv, HEADER);'
    cat "$dir/friend_requests.csv"; printf '\\.\n'
    cat <<'SQL'
-- Prisma stored timestamps without zone, in UTC.
CREATE TEMP TABLE m_users ON COMMIT DROP AS
SELECT id::uuid AS id,
       btrim(name) AS old_name,
       btrim(name) AS name,
       password_hash,
       CASE WHEN upper(avatar_color) ~ '^#[0-9A-F]{6}$' THEN upper(avatar_color) ELSE '#FF5A5F' END AS avatar_color,
       COALESCE(created_at::timestamp AT TIME ZONE 'UTC', now()) AS created_at,
       COALESCE(updated_at::timestamp AT TIME ZONE 'UTC', now()) AS updated_at,
       row_number() OVER (PARTITION BY lower(btrim(name)) ORDER BY created_at::timestamp, id) AS dup
FROM l_users
WHERE char_length(btrim(name)) BETWEEN 1 AND 50;

-- The new version treats names case-insensitively ("Kevin" = "kevin"): the
-- oldest account keeps the name, later look-alikes get a suffix.
UPDATE m_users SET name = left(name, 50 - char_length('-' || dup)) || '-' || dup WHERE dup > 1;

INSERT INTO users (id, name, password_hash, avatar_color, created_at, updated_at)
SELECT id, name, password_hash, avatar_color, created_at, updated_at FROM m_users
ON CONFLICT DO NOTHING;

INSERT INTO friendships (user_id, friend_id, created_at)
SELECT DISTINCT ON (a, b) a, b, c FROM (
    SELECT user_id::uuid AS a, friend_id::uuid AS b, COALESCE(created_at::timestamp AT TIME ZONE 'UTC', now()) AS c FROM l_friends
    UNION ALL
    SELECT friend_id::uuid, user_id::uuid, COALESCE(created_at::timestamp AT TIME ZONE 'UTC', now()) FROM l_friends
) f
WHERE a <> b
  AND EXISTS (SELECT 1 FROM users WHERE id = a)
  AND EXISTS (SELECT 1 FROM users WHERE id = b)
ORDER BY a, b, c
ON CONFLICT DO NOTHING;

INSERT INTO friend_requests (sender_id, receiver_id, created_at)
SELECT r.sender_id::uuid, r.receiver_id::uuid, COALESCE(r.created_at::timestamp AT TIME ZONE 'UTC', now())
FROM l_requests r
WHERE r.sender_id <> r.receiver_id
  AND EXISTS (SELECT 1 FROM users WHERE id = r.sender_id::uuid)
  AND EXISTS (SELECT 1 FROM users WHERE id = r.receiver_id::uuid)
  AND NOT EXISTS (SELECT 1 FROM friendships f WHERE f.user_id = r.sender_id::uuid AND f.friend_id = r.receiver_id::uuid)
ON CONFLICT DO NOTHING;

\echo '--- result ---'
SELECT (SELECT count(*) FROM l_users)                                      AS old_users,
       (SELECT count(*) FROM users u JOIN m_users m USING (id))            AS imported_users,
       (SELECT count(*) FROM friendships f JOIN m_users m ON m.id = f.user_id) / 2 AS friendships,
       (SELECT count(*) FROM friend_requests r JOIN m_users m ON m.id = r.sender_id) AS friend_requests;
\echo '--- renamed (case-insensitive duplicates: old name -> new login name) ---'
SELECT m.old_name, u.name AS new_name FROM m_users m JOIN users u USING (id) WHERE u.name <> m.old_name;
\echo '--- NOT imported (name already taken in the new database or invalid) ---'
SELECT l.id, l.name FROM l_users l WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = l.id);
COMMIT;
SQL
  } | new_psql -P pager=off | tee "$dir/import-report.txt"
  green "import finished – report: $dir/import-report.txt"
}

# ── main ─────────────────────────────────────────────────────────────────────

if [ -n "$IMPORT_DIR" ]; then
  [ -n "$TARGET_DB_URL" ] || [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
  do_import "$IMPORT_DIR"
  exit 0
fi

[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
if [ -n "$APP_DIR" ]; then
  APP_DIR=$(cd "$APP_DIR" 2>/dev/null && pwd) || die "--app-dir does not exist"
fi
EXPORT_DIR="/root/voxely-migration-$(date +%Y%m%d-%H%M%S)"

if [ "$EXPORT_ONLY" -eq 1 ]; then
  do_export "$EXPORT_DIR"
  if [ "$STARTED_CONTAINER" -eq 1 ]; then docker stop "$CONTAINER" >/dev/null; fi
  echo "Dry run done. The old installation is untouched."
  exit 0
fi

[ -n "$DOMAIN" ] && [ -n "$EMAIL" ] || die "--domain and --email are required"
[ -n "$BINARY" ] && [ -f "$BINARY" ] || die "--binary <voxely-linux-ARCH> is required"
BINARY=$(cd "$(dirname "$BINARY")" && pwd)/$(basename "$BINARY")
"$BINARY" version >/dev/null || die "the binary does not run on this server (wrong architecture?)"

do_export "$EXPORT_DIR"

# Keep the old invite codes unless told otherwise.
if [ -z "$INVITE_CODE" ] && [ "$OPEN_REGISTRATION" -eq 0 ] && [ -f "$EXPORT_DIR/old-backend.env" ]; then
  INVITE_CODE=$(env_value "$EXPORT_DIR/old-backend.env" INVITE_CODES | tr -d ' ')
fi

echo
echo "The export is complete and verified. Next, the old installation is REMOVED"
echo "(containers, volumes, the voxely nginx site, pm2${APP_DIR:+, $APP_DIR}; other nginx sites stay) and Voxely is installed fresh."
echo "Backup + export: $EXPORT_DIR"
if [ "$ASSUME_YES" -ne 1 ]; then
  read -r -p "Type 'migrate' to continue: " answer
  [ "$answer" = "migrate" ] || { echo "aborted – nothing was changed"; exit 1; }
fi

trap 'red "
Migration stopped after the old installation was removed. Your data is safe in
$EXPORT_DIR. Fix the problem, then run:
  sudo ./deploy/setup-server.sh --domain $DOMAIN --email $EMAIL --binary $BINARY
  sudo ./deploy/migrate-from-legacy.sh --import $EXPORT_DIR"' ERR

step "Removing the old installation"
case "$CONTAINER" in
  voxely-postgres|voxely-redis|voxely-livekit) ;; # removed by cleanup-legacy.sh
  *)
    # Not created by the known old setup: stop it (frees port 5432), but keep its data.
    if [ -z "$LEGACY_DB_URL" ] && docker container inspect "$CONTAINER" >/dev/null 2>&1; then
      docker stop "$CONTAINER" >/dev/null
      docker update --restart=no "$CONTAINER" >/dev/null
      green "stopped old database container '$CONTAINER' (kept; remove later: docker rm $CONTAINER)"
    fi ;;
esac
cleanup_args=(--yes)
[ -n "$APP_DIR" ] && cleanup_args+=(--app-dir "$APP_DIR")
[ -n "$OLD_USER" ] && cleanup_args+=(--user "$OLD_USER")
"$SCRIPT_DIR/cleanup-legacy.sh" "${cleanup_args[@]}"

step "Installing the new version"
setup_args=(--domain "$DOMAIN" --email "$EMAIL" --binary "$BINARY")
[ -n "$INVITE_CODE" ] && setup_args+=(--invite-code "$INVITE_CODE")
[ "$OPEN_REGISTRATION" -eq 1 ] && setup_args+=(--open-registration)
[ "$BEHIND_NGINX" -eq 1 ] && setup_args+=(--behind-nginx)
"$SCRIPT_DIR/setup-server.sh" "${setup_args[@]}"

do_import "$EXPORT_DIR"

green "
Migration complete: https://$DOMAIN
  • Everybody logs in once again with their old name and password.
  • Chat history and old room links are gone (the new version stores no chat).
  • Backup of the old database: $EXPORT_DIR/legacy-full-backup.sql.gz
    (keep it until everything works, then: sudo rm -rf $EXPORT_DIR)
"
