#!/bin/sh
set -eu

: "${S3_INIT_ENDPOINT:?S3 endpoint is required}"
: "${S3_INIT_ROOT_ACCESS_KEY:?storage root access key is required}"
: "${S3_INIT_ROOT_SECRET_KEY:?storage root secret key is required}"
: "${AURORA_STORAGE_ACCESS_KEY:?application access key is required}"
: "${AURORA_STORAGE_SECRET_KEY:?application secret key is required}"
: "${AURORA_STORAGE_BUCKET:?bucket name is required}"
: "${AURORA_STORAGE_REGION:?region is required}"

fail() { printf '%s\n' "$1" >&2; exit 1; }
test "$S3_INIT_ROOT_ACCESS_KEY" != "$AURORA_STORAGE_ACCESS_KEY" || fail "Use distinct root and application access keys."
test "$S3_INIT_ROOT_SECRET_KEY" != "$AURORA_STORAGE_SECRET_KEY" || fail "Use distinct root and application secret keys."
for secret in "$S3_INIT_ROOT_SECRET_KEY" "$AURORA_STORAGE_SECRET_KEY"; do
  test "${#secret}" -ge 20 || fail "Storage secrets must have at least 20 characters."
  test "$secret" != rustfsadmin || fail "Never use default storage credentials."
done
for access in "$S3_INIT_ROOT_ACCESS_KEY" "$AURORA_STORAGE_ACCESS_KEY"; do
  case "$access" in rustfsadmin|minioadmin) fail "Never use default storage credentials.";; esac
done
case "$AURORA_STORAGE_BUCKET" in *[!a-z0-9.-]*|[!a-z0-9]*|*[!a-z0-9]) fail "Use a valid S3 bucket name.";; esac
test "${#AURORA_STORAGE_BUCKET}" -ge 3 && test "${#AURORA_STORAGE_BUCKET}" -le 63 || fail "Bucket names must have 3–63 characters."
prefix=${AURORA_STORAGE_KEY_PREFIX:-}
case "$prefix" in *[!a-zA-Z0-9/_-]*|/*|*/|*//*) fail "Use a slash-separated prefix containing letters, digits, underscores or hyphens.";; esac
if [ -n "$prefix" ]; then prefix="$prefix/"; fi

umask 077
rc_dir=$(mktemp -d)
trap 'rm -rf "$rc_dir"' EXIT
export RC_CONFIG_DIR="$rc_dir"
rcx() { rc --no-color --no-progress "$@"; }
attempt=0
while ! rcx alias set --bucket-lookup path --region "$AURORA_STORAGE_REGION" storage "$S3_INIT_ENDPOINT" "$S3_INIT_ROOT_ACCESS_KEY" "$S3_INIT_ROOT_SECRET_KEY" >/dev/null 2>&1 ||
      ! rcx bucket list storage/ >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  test "$attempt" -lt 30 || fail "S3 connection or root credential validation did not become ready."
  sleep 2
done
rcx bucket create --ignore-existing --region "$AURORA_STORAGE_REGION" "storage/$AURORA_STORAGE_BUCKET"

cat > "$rc_dir/public.json" <<PUBLIC
{"block_public_acls":true,"block_public_policy":true,"ignore_public_acls":true,"restrict_public_buckets":true}
PUBLIC
rcx bucket public-access-block set "storage/$AURORA_STORAGE_BUCKET" "$rc_dir/public.json"

cat > "$rc_dir/policy.json" <<POLICY
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject"],"Resource":["arn:aws:s3:::$AURORA_STORAGE_BUCKET/${prefix}branding/*"]},{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::$AURORA_STORAGE_BUCKET/${prefix}releases/*"]}]}
POLICY
# Use dedicated names: reruns converge on the same policy/user and preserve objects.
policy="auroraops-branding-$AURORA_STORAGE_BUCKET"
rcx admin policy create storage "$policy" "$rc_dir/policy.json"
rcx admin user add storage "$AURORA_STORAGE_ACCESS_KEY" "$AURORA_STORAGE_SECRET_KEY" >/dev/null
if ! rcx admin policy attach storage "$policy" --user "$AURORA_STORAGE_ACCESS_KEY" >/dev/null 2>&1; then
  # An already-attached policy is a successful rerun; don't hide other errors.
  # Validate data-plane authorization (signed direct GET/PUT) in the integration test.
  attached=$(rcx admin policy entities --json storage --policy "$policy") || fail "Could not check app policy attachment."
  printf '%s\n' "$attached" | jq -e --arg user "$AURORA_STORAGE_ACCESS_KEY" '[.. | strings] | index($user) != null' >/dev/null || fail "Could not attach the app policy."
fi
printf '%s\n' 'Private storage bucket and application policy are ready.'
