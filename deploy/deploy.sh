#!/usr/bin/env bash
# Runs on the EC2 instance as root, started by .github/workflows/deploy.yml through SSM Run Command:
#   deploy.sh <image tag>
# Reads settings and secrets from Parameter Store, pulls the images from ECR, restarts the stack
# and waits until both containers are healthy. A failure exits non-zero and fails the workflow.
set -euo pipefail

IMAGE_TAG=${1:?usage: deploy.sh <image tag>}
APP_DIR=/opt/app
PREFIX=/posts-ai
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

echo "==> Pulling $IMAGE_TAG from $REGISTRY"
aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY"
docker compose pull

echo "==> Starting"
# On failure, show why in the workflow log (Docker keeps a local copy next to the awslogs driver).
trap 'echo "Deploy failed, recent logs:" >&2; docker compose ps -a >&2; docker compose logs --tail 80 >&2' ERR
# --wait: returns once every container is running and healthy, fails otherwise.
docker compose up -d --remove-orphans --wait --wait-timeout 240
docker compose ps

echo "==> Cleaning up old images"
docker image prune -af --filter 'until=72h' || true

echo "==> Deployed $IMAGE_TAG"
