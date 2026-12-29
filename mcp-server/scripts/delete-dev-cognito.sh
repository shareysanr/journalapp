#!/bin/bash
# Deletes the development Cognito pool made by create-dev-cognito.sh, and
# everything in it. Refuses any pool that is not named clarity-dev.
set -euo pipefail
export AWS_REGION=us-east-2 AWS_PAGER=""

POOL_NAME=clarity-dev
FILE="$(cd "$(dirname "$0")/.." && pwd)/.env.cognito-dev"
POOL_ID=$(sed -n 's/^COGNITO_USER_POOL_ID=//p' "$FILE")

describe() {
  aws cognito-idp describe-user-pool --user-pool-id "$POOL_ID" --query "$1" --output text
}

NAME=$(describe UserPool.Name)
if [ "$NAME" != "$POOL_NAME" ]; then
  echo "Stopping: $POOL_ID is named '$NAME', not '$POOL_NAME'." >&2
  exit 1
fi
# From AWS, not the file, so this also works after a setup run that failed partway.
DOMAIN=$(describe UserPool.Domain)

echo "This permanently deletes the pool $NAME ($POOL_ID), its domain ($DOMAIN),"
echo "and all of its app clients, scopes, login styles and users."
read -r -p "Type $POOL_NAME to continue: " answer
[ "$answer" = "$POOL_NAME" ] || { echo "Nothing was deleted."; exit 1; }

if [ "$DOMAIN" != "None" ]; then
  aws cognito-idp delete-user-pool-domain --user-pool-id "$POOL_ID" --domain "$DOMAIN"
fi
aws cognito-idp delete-user-pool --user-pool-id "$POOL_ID"
rm "$FILE"
echo "Deleted."
