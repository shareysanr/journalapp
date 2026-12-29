#!/bin/bash
# Creates a separate DEVELOPMENT Cognito user pool for testing MCP sign-in.
# It only creates resources: every change targets the pool created in this run.
# See DEV_COGNITO.md for what it creates and how to delete it.
set -euo pipefail
export AWS_REGION=us-east-2 AWS_PAGER=""

POOL_NAME=clarity-dev
# Each MCP server URL is its own resource server. Cognito puts the URL in a token's
# audience only if the requested scopes belong to that same URL.
MCP_URLS=(
  http://127.0.0.1:3001/mcp        # local testing
  https://mcp-dev.example.com/mcp  # never contacted: proves HTTPS URLs with a path work
)
OUTPUT="$(cd "$(dirname "$0")/.." && pwd)/.env.cognito-dev"

existing=$(aws cognito-idp list-user-pools --max-results 60 \
  --query "UserPools[?Name=='$POOL_NAME'].Id" --output text)
if [ -n "$existing" ] || [ -e "$OUTPUT" ]; then
  echo "Stopping: pool '$POOL_NAME' or $OUTPUT already exists." >&2
  exit 1
fi

# Users can be created only by an administrator, so no signup emails are sent.
# No SMS or MFA. Deletion protection is off because this pool is disposable.
POOL_ID=$(aws cognito-idp create-user-pool \
  --pool-name "$POOL_NAME" \
  --user-pool-tier ESSENTIALS \
  --username-attributes email \
  --username-configuration CaseSensitive=false \
  --admin-create-user-config AllowAdminCreateUserOnly=true \
  --account-recovery-setting 'RecoveryMechanisms=[{Name=admin_only,Priority=1}]' \
  --mfa-configuration OFF \
  --deletion-protection INACTIVE \
  --user-pool-tags Project=clarity,Environment=development,Purpose=mcp-oauth \
  --query UserPool.Id --output text)
umask 077
# Saved at once, so that a later failure still leaves a record for cleanup.
echo "COGNITO_USER_POOL_ID=$POOL_ID" > "$OUTPUT"
echo "Pool: $POOL_ID"

DOMAIN="clarity-mcp-dev-$(openssl rand -hex 4)"
aws cognito-idp create-user-pool-domain --user-pool-id "$POOL_ID" \
  --domain "$DOMAIN" --managed-login-version 2 > /dev/null
echo "COGNITO_DOMAIN=https://$DOMAIN.auth.$AWS_REGION.amazoncognito.com" >> "$OUTPUT"
echo "Domain: $DOMAIN"

for URL in "${MCP_URLS[@]}"; do
  aws cognito-idp create-resource-server --user-pool-id "$POOL_ID" \
    --identifier "$URL" --name "Clarity MCP" \
    --scopes "ScopeName=entries.read,ScopeDescription=Read your Clarity journal entries" > /dev/null
done

# Claude's client: public (no secret), code flow only, and only the read scope.
MCP_CLIENT_ID=$(aws cognito-idp create-user-pool-client --user-pool-id "$POOL_ID" \
  --client-name clarity-mcp-dev \
  --no-generate-secret \
  --supported-identity-providers COGNITO \
  --allowed-o-auth-flows-user-pool-client \
  --allowed-o-auth-flows code \
  --allowed-o-auth-scopes "${MCP_URLS[@]/%//entries.read}" \
  --callback-urls \
    http://localhost:8765/callback \
    http://localhost:6274/oauth/callback \
    https://claude.ai/api/mcp/auth_callback \
    https://claude.com/api/mcp/auth_callback \
  --explicit-auth-flows ALLOW_USER_SRP_AUTH \
  --access-token-validity 60 --id-token-validity 60 --refresh-token-validity 30 \
  --token-validity-units AccessToken=minutes,IdToken=minutes,RefreshToken=days \
  --refresh-token-rotation Feature=ENABLED,RetryGracePeriodSeconds=60 \
  --enable-token-revocation \
  --prevent-user-existence-errors ENABLED \
  --query UserPoolClient.ClientId --output text)
echo "COGNITO_MCP_CLIENT_ID=$MCP_CLIENT_ID" >> "$OUTPUT"
echo "MCP client: $MCP_CLIENT_ID"

aws cognito-idp create-managed-login-branding --user-pool-id "$POOL_ID" \
  --client-id "$MCP_CLIENT_ID" --use-cognito-provided-values > /dev/null

# Stands in for the web app's client: checks that a user has the same sub in both,
# and that the MCP server rejects tokens issued to another client.
WEB_CLIENT_ID=$(aws cognito-idp create-user-pool-client --user-pool-id "$POOL_ID" \
  --client-name clarity-web-dev \
  --no-generate-secret \
  --explicit-auth-flows ALLOW_ADMIN_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH \
  --prevent-user-existence-errors ENABLED \
  --query UserPoolClient.ClientId --output text)
echo "COGNITO_WEB_CLIENT_ID=$WEB_CLIENT_ID" >> "$OUTPUT"
echo "Web client: $WEB_CLIENT_ID"

# Two made-up users. example.com cannot receive mail, and SUPPRESS sends none.
PASSWORD="Dev-$(openssl rand -hex 12)-A1!"
for USER in mcp-user-a@example.com mcp-user-b@example.com; do
  aws cognito-idp admin-create-user --user-pool-id "$POOL_ID" --username "$USER" \
    --user-attributes "Name=email,Value=$USER" Name=email_verified,Value=true \
    --message-action SUPPRESS > /dev/null
  aws cognito-idp admin-set-user-password --user-pool-id "$POOL_ID" --username "$USER" \
    --password "$PASSWORD" --permanent
done
echo "DEV_USER_PASSWORD='$PASSWORD'" >> "$OUTPUT"
echo "Users created. Their password is in $OUTPUT"
