#!/usr/bin/env bash
# Runs on the EC2 instance as root, started by .github/workflows/deploy.yml through SSM Run Command:
#   deploy.sh <image tag>
# Reads settings and secrets from Parameter Store, pulls the images from ECR, restarts the stack
# and waits until both containers are healthy and the API answers /api/health.
#
# A roll-out that does not come up is rolled back to the tag that last passed this check, kept in
# /opt/app/deployed_tag. The workflow still fails - the new version was not deployed - but the site
# is back on the previous one instead of staying down.
#
# The rollback covers the application only. Database migrations are not reverted (the API runs them
# on start), so a migration must stay readable by the previous image: add columns and tables, fill
# them, and only drop anything in a later release. See docs/RUNBOOK_DEPLOY.md.
set -euo pipefail

IMAGE_TAG=${1:?usage: deploy.sh <image tag>}
APP_DIR=/opt/app
PREFIX=/posts-ai
DEPLOYED_TAG_FILE=$APP_DIR/deployed_tag
# Per attempt. Two attempts (roll-out, then rollback) must fit in the workflow's SSM timeout.
WAIT_TIMEOUT=180
HEALTH_RETRIES=10
HEALTH_DELAY=3
export HOME=/root # SSM runs without HOME; docker login stores its token under it

imds_token=$(curl -fsS -X PUT http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 60')
AWS_REGION=$(curl -fsS -H "X-aws-ec2-metadata-token: $imds_token" \
  http://169.254.169.254/latest/meta-data/placement/region)
export AWS_REGION AWS_DEFAULT_REGION=$AWS_REGION

param() {
  aws ssm get-parameter --name "$PREFIX/deploy/$1" --query Parameter.Value --output text
}
REGISTRY=$(param registry)
SITE_ADDRESS=$(param site_address)
LOG_GROUP=$(param log_group)
export REGISTRY SITE_ADDRESS LOG_GROUP IMAGE_TAG

cd "$APP_DIR"

echo "==> Writing api.env from $PREFIX/env"
umask 077
aws ssm get-parameters-by-path --path "$PREFIX/env" --with-decryption \
  --query 'Parameters[].[Name,Value]' --output text |
  while IFS=$'\t' read -r name value; do
    printf '%s=%s\n' "${name##*/}" "$value"
  done > api.env.new
mv api.env.new api.env
umask 022
if grep -q '=CHANGE_ME$' api.env; then
  echo "Secrets still have placeholder values:" >&2
  grep '=CHANGE_ME$' api.env | cut -d= -f1 >&2
  echo "Set them with: aws ssm put-parameter --overwrite --type SecureString --name $PREFIX/env/<NAME> --value ..." >&2
  exit 1
fi

aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY"

# The tag that last came up healthy. Empty on the very first deploy: nothing to roll back to.
PREVIOUS_TAG=$(cat "$DEPLOYED_TAG_FILE" 2>/dev/null || true)

# Why the stack is not healthy, in the workflow log (Docker keeps a local copy next to awslogs).
show_failure() {
  echo "Containers and recent logs:" >&2
  docker compose ps -a >&2 || true
  docker compose logs --tail 80 >&2 || true
}

# The container healthcheck uses /api/health/live, which runs no query, so a container can be
# "healthy" while MongoDB or PostgreSQL is unreachable. /api/health queries both.
check_health() {
  for _ in $(seq 1 "$HEALTH_RETRIES"); do
    if docker compose exec -T api node -e \
      "fetch('http://127.0.0.1:' + (process.env.PORT || 5050) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
    then
      return 0
    fi
    sleep "$HEALTH_DELAY"
  done
  echo "The API did not answer /api/health after the roll-out" >&2
  return 1
}

# Pulls a tag and brings the stack up on it. --wait returns once every container is running and
# healthy, and fails otherwise.
start_stack() {
  export IMAGE_TAG=$1
  echo "==> Pulling $IMAGE_TAG from $REGISTRY"
  docker compose pull || return 1
  echo "==> Starting $IMAGE_TAG"
  docker compose up -d --remove-orphans --wait --wait-timeout "$WAIT_TIMEOUT" || return 1
  check_health
}

if start_stack "$IMAGE_TAG"; then
  printf '%s\n' "$IMAGE_TAG" > "$DEPLOYED_TAG_FILE"
  docker compose ps
  # Safe to remove the previous image as well: a rollback pulls its tag from ECR again.
  echo "==> Cleaning up old images"
  docker image prune -af --filter 'until=72h' || true
  echo "==> Deployed $IMAGE_TAG"
  exit 0
fi

show_failure
if [ -z "$PREVIOUS_TAG" ] || [ "$PREVIOUS_TAG" = "$IMAGE_TAG" ]; then
  echo "No earlier healthy tag to roll back to; the stack is left as it is." >&2
  exit 1
fi

echo "==> $IMAGE_TAG did not come up. Rolling back to $PREVIOUS_TAG" >&2
if start_stack "$PREVIOUS_TAG"; then
  docker compose ps >&2
  echo "Rolled back to $PREVIOUS_TAG: the site is up on the previous version, $IMAGE_TAG was not deployed." >&2
  exit 1
fi

show_failure
echo "The rollback to $PREVIOUS_TAG failed as well: the site is down. See docs/RUNBOOK_DEPLOY.md." >&2
exit 1
