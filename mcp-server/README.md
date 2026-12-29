# Clarity MCP server

A small [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server. It gives AI clients such as Claude one read-only tool, `get_journal_entries`, which reads journal entries from the Clarity REST API.

It can run in two ways:

- `npm run dev`: development mode, without login, on your machine only. The steps below use this.
- `npm run dev:oauth`: with Cognito sign-in, as it will run in production. See [Sign in with Cognito](#sign-in-with-cognito).

## Run it

Requires Node 22, and Docker for the local database. **Your `backend/.env` may point to a hosted database**, so the commands below pass local values, which take precedence over that file.

1. Install, and create a key pair. From `mcp-server/`:

   ```bash
   npm ci
   cp .env.example .env
   npm run keys:generate
   ```

   Put `MCP_TOKEN_PRIVATE_KEY` in `mcp-server/.env`. Keep the public key for step 3.

2. Start a local database and add two sample users. From the repository root:

   ```bash
   docker compose up -d postgres
   export DATABASE_URL=postgresql://journaluser:journalpassword@127.0.0.1:5432/journalapp_mcp
   (cd backend && npx prisma migrate deploy)
   docker exec -i journalapp-postgres psql -U journaluser -d journalapp_mcp < mcp-server/scripts/seed-local.sql
   ```

   Before continuing, check that Prisma printed `at "127.0.0.1:5432"`.

3. Start the API in the same terminal, with your public key:

   ```bash
   cd backend
   MCP_TOKEN_PUBLIC_KEY=<public key> RABBITMQ_URL=amqp://guest:guest@127.0.0.1:5672 OPENAI_API_KEY= npm run dev
   ```

4. Start the MCP server in another terminal, from `mcp-server/`:

   ```bash
   npm run dev      # restarts when you change a file
   ```

The server listens on `http://127.0.0.1:3001/mcp`. Opening that address in a browser shows "Method not allowed", which is expected: MCP clients send POST requests.

To act as the other sample user, set `MCP_DEV_USER_SUB=local-other-user` in `.env` and restart.

## Test it

```bash
npm test             # real MCP requests, with a stub in place of the Clarity API
npm run typecheck    # includes src/dev.ts, which "npm run build" leaves out
```

The API side is tested in `backend/`: `npm test`, and `npm run test:integration` with the local Postgres container running.

## How a request is authenticated

There are two separate steps:

1. **Client to MCP server: who is the user?** `authenticate` in `src/app.ts` answers this. With Cognito, `src/auth.ts` checks the access token: signature, issuer, expiry, app client, scope, and that it was issued for this server's URL. In development mode the user is always `MCP_DEV_USER_SUB`.
2. **MCP server to API: may this server read for that user?** `src/serviceToken.ts` signs a token that names the user, expires after 60 seconds and allows only reading entries. The API checks it in `backend/src/utils/mcpToken.ts`.

The token is signed with an Ed25519 key pair. The MCP server has the private key, which creates signatures. The API has only the public key, which checks them. Use a different pair for each environment.

Development mode is kept out of production in three ways: `src/dev.ts` is not part of the compiled output, it refuses to start unless `NODE_ENV` is `development`, and it accepts only a localhost API.

## Sign in with Cognito

This uses the separate development user pool described in [DEV_COGNITO.md](DEV_COGNITO.md). With the database and API from steps 2 and 3 running:

```bash
npm run dev:oauth
```

A client that connects without a token gets a 401 that points to `/.well-known/oauth-protected-resource/mcp`. That document names Cognito and the scope to ask for, and the client signs the user in there. The server never sees a password.

The address in `MCP_PUBLIC_URL` must match the Cognito resource server's identifier exactly, without a trailing slash.

## What MCP does

MCP is a standard way for an AI application to use outside tools and data. There are three parts:

- **Client**: the application you use, such as Claude Code or MCP Inspector.
- **Server**: this project. It offers tools and runs them.
- **Model**: decides which tool to use. It never contacts the server itself; the client does that for it.

Messages are JSON-RPC: JSON objects with a `method`, such as `tools/list`, and `params`. **Streamable HTTP** is the transport, meaning the way those messages travel. The client POSTs each message to a single URL, and the server answers with JSON or a short event stream.

## How the code is organized

| File | Job |
|---|---|
| `src/index.ts` | **Entry point.** Cognito sign-in, for production and local testing |
| `src/auth.ts` | **Authentication.** Checks Cognito tokens and tells clients how to sign in |
| `src/dev.ts` | **Development entry point.** Fixed test user, localhost only |
| `src/config.ts` | **Configuration.** Reads and checks environment variables |
| `src/app.ts` | **Transport.** Express, the `/mcp` endpoint, authentication |
| `src/server.ts` | **MCP server.** Its name, version and list of tools |
| `src/tools/getJournalEntries.ts` | **Tool.** Name, description, input schema and handler |
| `src/data/journalEntries.ts` | **Data.** Calls `GET /api/v1/entries` |
| `src/serviceToken.ts` | **Service token.** Signs the token that the API checks |

The server is **stateless**: it builds a new `McpServer` for every request and remembers nothing between requests. This is simple, and it means that several copies could later run behind a load balancer.

## How a tool is discovered and called

1. **Connect.** The client and server agree on a protocol version and features. Older protocol versions do this with an `initialize` message, and the 2026-07-28 version uses `server/discover`. The SDK supports both.
2. **Discover.** The client sends `tools/list`. The server returns each tool's name, description and input schema. The SDK generates that JSON Schema from the Zod schema in the code.
3. **Choose.** You ask "How was my first week of December?" The model reads the tool descriptions, picks `get_journal_entries`, and fills in the dates. The server does not see your question.
4. **Call.** The client sends `tools/call` with the tool name and arguments. The SDK checks the arguments against the schema, then runs the handler.
5. **Answer.** The result goes back to the model, which uses it to write a reply.

If the arguments are invalid, the handler does not run. The result has `isError: true` and a message such as `startDate must be on or before endDate`, so the model can fix the arguments and try again.

You can see steps 2 and 4 with curl while the server is running:

```bash
# Discover
curl http://127.0.0.1:3001/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

# Call
curl http://127.0.0.1:3001/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_journal_entries","arguments":{"startDate":"2026-12-01","endDate":"2026-12-07"}}}'
```

## Test with MCP Inspector

Inspector is a web page for trying out MCP servers without a model. Keep the server running and use a second terminal.

The current version needs Node 22.23.4 or later on the 22.x line, 24.22.1 or later on 24.x, or 26.12.1 or later:

```bash
npx @modelcontextprotocol/inspector
```

On an older Node 22 (22.7.5 or later), use version 1. It gets no security fixes after January 1, 2027, so updating Node is the better long-term choice:

```bash
npx @modelcontextprotocol/inspector@v1-latest
```

Then:

1. Open the address that Inspector prints.
2. Connect to `http://127.0.0.1:3001/mcp` using the Streamable HTTP transport.
3. List the tools and select `get_journal_entries`.
4. Run it with `2026-12-01` and `2026-12-07`. You should get 3 entries.
5. Swap the dates to see a validation error.

Version 1 also works without the web page:

```bash
npx @modelcontextprotocol/inspector@v1-latest --cli http://127.0.0.1:3001/mcp \
  --transport http --method tools/call --tool-name get_journal_entries \
  --tool-arg startDate=2026-12-01 --tool-arg endDate=2026-12-07
```

## Connect to Claude Code

With the server running, run this from the repository root:

```bash
claude mcp add --transport http clarity http://127.0.0.1:3001/mcp
claude mcp list
```

This saves the connection in your personal settings for this project and adds nothing to the repository. Start a new Claude Code session, enter `/mcp` to check the connection, and ask something like:

> Use Clarity to look at my journal from December 1 to 10, 2026. What distracted me most?

Claude Code asks for permission before using the tool. To disconnect:

```bash
claude mcp remove clarity
```

## Connect Claude

This is how a Clarity user connects once the server is deployed:

1. In Claude, open **Settings → Connectors** and add a custom connector.
2. Enter `https://mcp.shareysanr.xyz/mcp`, with no trailing slash.
3. Under the advanced settings, enter the OAuth client ID and leave the client secret empty. The ID is not secret. `DEPLOYMENT.md` lists it.
4. Choose **Connect** and sign in with a Clarity account.

Claude can then read that user's journal entries and nothing else.

## Deploy

GitHub Actions builds the image from the `Dockerfile`, with the same version tag as the backend. `DEPLOYMENT.md` in the repository root describes the production setup.
