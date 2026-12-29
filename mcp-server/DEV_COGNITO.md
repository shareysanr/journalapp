# Development Cognito resources

Used to test MCP sign-in without touching the production user pool. Created with the AWS CLI by `scripts/create-dev-cognito.sh`, in `us-east-2`. Not managed by Terraform.

**Status: created on 2026-12-28.**

| Resource | Name | ID |
|---|---|---|
| User pool | `clarity-dev` (Essentials) | `us-east-2_WUimjUiAk` |
| Domain | `clarity-mcp-dev-cbdc4bab`, managed login | |
| Resource server | `http://127.0.0.1:3001/mcp`, with the scope `entries.read` | |
| Resource server | `https://mcp-dev.example.com/mcp`, with the scope `entries.read` (never contacted) | |
| App client for Claude | `clarity-mcp-dev`, no secret, with a managed login style | `7clcahgc2rrqo36ojiq1qqvi16` |
| App client standing in for the web app | `clarity-web-dev`, no secret | `tbctq6k9k1ctt2ldftcdk94ai` |
| Test users | `mcp-user-a@example.com`, `mcp-user-b@example.com` | |

The IDs and the test users' password are in `mcp-server/.env.cognito-dev`, which Git ignores.

## Check the tokens

```bash
node --env-file=.env.cognito-dev scripts/check-dev-oauth.mjs
```

Then open http://localhost:8765 and sign in as `mcp-user-a@example.com`.

## Check the whole path

This signs in as both test users and checks that each sees only their own entries. The sample entries must first belong to the test users' Cognito IDs. From `mcp-server/`, with the local database seeded as in the README:

```bash
. ./.env.cognito-dev
link() {
  SUB=$(aws cognito-idp admin-get-user --region us-east-2 --user-pool-id "$COGNITO_USER_POOL_ID" \
    --username "$1" --query "UserAttributes[?Name=='sub'].Value" --output text)
  docker exec journalapp-postgres psql -U journaluser -d journalapp_mcp \
    -c "DELETE FROM users WHERE cognito_sub = '$SUB'" \
    -c "UPDATE users SET cognito_sub = '$SUB' WHERE cognito_sub = '$2'"
}
link mcp-user-a@example.com local-dev-user
link mcp-user-b@example.com local-other-user
```

Then, with the API and `npm run dev:oauth` running:

```bash
node --env-file=.env.cognito-dev scripts/check-local-signin.mjs
```

## Cost

Expected to be $0. The pool shares the account's free allowance of 10,000 monthly active users with production, and uses no SMS, email, machine-to-machine tokens or Plus features.

## Delete everything

```bash
./scripts/delete-dev-cognito.sh
```

It refuses any pool that is not named `clarity-dev`, shows what it will delete, and asks you to type the name. It also works if the setup script failed partway.
