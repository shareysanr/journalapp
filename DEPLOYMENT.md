# Deployment and Operations Runbook

This document describes the deployment and operational workflow for the Clarity backend.

The production backend runs on an AWS EC2 instance using Docker Compose. The application consists of four containers:

- **API container (`clarity-api`)** – Runs the Express backend (`node dist/server.js`)
- **Worker container (`clarity-worker`)** – Processes RabbitMQ jobs (`node dist/workers/weeklyReportWorker.js`)
- **MCP container (`clarity-mcp`)** – Lets Claude read a signed-in user's journal entries (see **MCP Server**)
- **Alloy container (`clarity-alloy`)** – Ships API, worker and MCP stdout/stderr logs to Grafana Cloud Logs

The backend uses the following external services:

- **Neon** – PostgreSQL database
- **CloudAMQP** – RabbitMQ message broker
- **AWS Cognito** – Authentication
- **OpenAI** – Weekly report generation
- **Netlify** – Frontend hosting
- **Cloudflare** – DNS and HTTPS (see **HTTPS between Cloudflare and EC2**)
- **Grafana Cloud Logs** – Centralized logs collected by Grafana Alloy

Nginx runs directly on the EC2 host. It accepts HTTPS from Cloudflare and reverse proxies requests to the API container on `127.0.0.1:3000` and the MCP container on `127.0.0.1:3001`.

---

# Deployment Pipeline

Production runs a **pinned SemVer image** (for example `v0.1.0`), not the mutable `latest` tag.

```
Developer
     │
     ▼
GitHub Pull Request → merge into main
     │
     ▼
Create & push Git tag  (e.g. v0.1.0)
     │
     ▼
GitHub Actions: Build and Push Backend Docker Image
     │  tags Docker Hub image as v0.1.0 (+ latest for convenience)
     ▼
GitHub Actions: Deploy Backend to EC2
     │  syncs /opt/clarity to origin/main
     │  sets BACKEND_IMAGE_TAG=v0.1.0 in /opt/clarity/.env
     │  docker compose pull → prisma migrate deploy → up -d
     ▼
clarity-api / clarity-worker run journalapp-backend:v0.1.0
clarity-mcp runs journalapp-mcp:v0.1.0
```

---

# Production Architecture

```
                    Netlify Frontend
                           │
                           ▼
                     Cloudflare DNS
                           │
                           ▼
                    Nginx (EC2 Host)
                           │
              ┌────────────┴────────────┐
              ▼                         ▼
     API Container              Worker Container
(node dist/server.js)   (weeklyReportWorker.js)
              │                         │
              └────────────┬────────────┘
                           ▼
                  Grafana Alloy
                           │
                           ▼
                 Grafana Cloud Logs
              │                         │
              ▼                         ▼
        Neon PostgreSQL           CloudAMQP
                                        │
                                        ▼
                                  OpenAI API

Authentication
      │
      ▼
 AWS Cognito
```

---

# Prerequisites

Before deploying the application, ensure the following are available:

- AWS account
- EC2 instance
- Docker Engine
- Docker Compose plugin
- Docker Hub repository
- GitHub repository
- Docker image published by GitHub Actions
- Production `.env` file
- Production `.env.mcp` file (see **MCP Server**)
- `docker-compose.prod.yml`
- Nginx configured to proxy requests to `127.0.0.1:3000`
- Grafana Cloud stack (Logs / Loki)
- `alloy/config.alloy` on the server next to Compose

The production `.env` should contain the environment variables from `backend/.env.example` as well as:

- `DATABASE_URL`
- `RABBITMQ_URL`
- Cognito configuration
- OpenAI API key
- `FRONTEND_URL`
- `DOCKERHUB_USERNAME`
- `BACKEND_IMAGE_TAG` (SemVer Docker tag, e.g. `v0.1.0` — required; do not use `latest`)
- `GRAFANA_CLOUD_LOGS_URL`
- `GRAFANA_CLOUD_LOGS_USERNAME`
- `GRAFANA_CLOUD_LOGS_TOKEN`

---

# Infrastructure Provisioning (Terraform)

AWS infrastructure is managed using Terraform.

Terraform manages:

- EC2 instance
- Security Group
- Elastic IP
- Cognito User Pool
- Cognito App Client

Because the production infrastructure already existed before Terraform was introduced, this project uses an **import-first** workflow.

Typical workflow:

```bash
cd terraform
terraform init
terraform import ...
terraform plan
```

The existing production resources must be imported before running `terraform apply`.

The Terraform plan should **not** contain:

- creation of a second EC2 instance
- creation of a second Cognito User Pool
- replacement of the production EC2 instance
- replacement of the Cognito User Pool
- replacement of the Cognito App Client

See `terraform/README.md` for the complete import procedure and required AWS resource IDs.

---

# Initial Deployment

The following steps assume that the production AWS infrastructure has already been provisioned (either manually or using the Terraform configuration described below) and that an EC2 instance is available.

1. Install Docker Engine and the Docker Compose plugin on the EC2 instance.
2. Copy the following files onto the server (typically `/opt/clarity`):

- `docker-compose.prod.yml`
- `alloy/config.alloy` (keep the `alloy/` directory next to the Compose file)
- production `.env` and `.env.mcp`

3. Authenticate with Docker Hub if the repository is private.

```bash
docker login
```

4. Set `BACKEND_IMAGE_TAG` in production `.env` to a published SemVer tag (for example `v0.1.0`).
5. Pull that versioned image.

```bash
docker compose -f docker-compose.prod.yml pull
```

6. Apply pending database migrations (uses `DATABASE_URL` from production `.env`):

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps api npx prisma migrate deploy
```

7. Start the application.

```bash
docker compose -f docker-compose.prod.yml up -d
```

8. Continue with the verification steps.

---

# SemVer Release Process (production)

Production should only run versioned images such as `v0.1.0`. Git tags are the source of truth.

1. Merge the release work into `main`.
2. From a clean checkout of `main`, create an annotated SemVer tag:

```bash
git checkout main
git pull origin main
git tag -a v0.1.0 -m "Release v0.1.0"
git push origin v0.1.0
```

   The tag must look exactly like `v1.2.3`. The deploy workflow refuses anything else, such as `v1.2.3-beta`.

3. GitHub Actions workflow **Build and Push Backend Docker Image** builds and pushes:
   - `${DOCKERHUB_USERNAME}/journalapp-backend:v0.1.0`
   - `${DOCKERHUB_USERNAME}/journalapp-backend:latest` (convenience only)
   - `${DOCKERHUB_USERNAME}/journalapp-mcp` with the same two tags
4. Workflow **Deploy Backend to EC2** runs after that build succeeds and:
   - syncs `/opt/clarity` with `origin/main` (`git fetch` / `checkout` / `reset --hard`)
   - writes `BACKEND_IMAGE_TAG=v0.1.0` into `/opt/clarity/.env`
   - runs `docker compose -f docker-compose.prod.yml pull`
   - runs `docker compose -f docker-compose.prod.yml run --rm --no-deps api npx prisma migrate deploy`
   - runs `docker compose -f docker-compose.prod.yml up -d`
   - recreates `clarity-alloy`, so that it loads changes to `alloy/config.alloy`
   - verifies all four containers, `http://127.0.0.1:3000/` and `http://127.0.0.1:3001/healthz`

Deploys run one at a time. Let one finish before starting another: GitHub keeps only the newest waiting deploy, so a waiting release could be dropped.

You can also deploy a specific tag manually from GitHub Actions → **Deploy Backend to EC2** → **Run workflow** and set `backend_image_tag` (for example `v0.1.0`).

`BACKEND_IMAGE_TAG` lives only in `/opt/clarity/.env` on the server (or is updated there by the deploy workflow). Do not commit secrets or production `.env` to Git.

---

# Database Migrations

Schema changes use Prisma migrations. The production Docker image includes the Prisma CLI, `prisma/schema.prisma`, `prisma/migrations/`, and `prisma.config.ts` so migrations can run on deploy.

## Local development

When you change the schema:

```bash
cd backend
npx prisma migrate dev --name describe_your_change
```

This updates `prisma/schema.prisma`, creates a folder under `prisma/migrations/`, and applies the migration to your local database.

Commit **both** `schema.prisma` and the new migration folder.

Do **not** use `npx prisma db push` for schema changes you intend to ship to production.

## Production deployment

Production uses **`npx prisma migrate deploy` only**. The deploy workflow runs it automatically after `docker compose pull` and before `docker compose up -d`:

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps api npx prisma migrate deploy
```

The command reads `DATABASE_URL` from `/opt/clarity/.env` via the `api` service `env_file`. It does not use GitHub secrets or committed env files.

Do **not** run `prisma migrate dev` or `prisma db push` against production.

## One-time baseline (existing production DB)

This project previously applied schema changes with `db push`. Production Neon may already have columns that exist in committed migrations but are not recorded in `_prisma_migrations`.

Before the **first** automated `migrate deploy` after enabling this flow, check whether `mood` and `motivation` already exist on the `entries` table (Neon SQL editor):

```sql
SELECT column_name
FROM information_schema.columns
WHERE table_name = 'entries'
  AND column_name IN ('mood', 'motivation');
```

If **both columns exist**, mark the existing migration as already applied (run once on EC2, after pulling an image that includes the Prisma CLI):

```bash
cd /opt/clarity
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml run --rm --no-deps api npx prisma migrate resolve --applied 20260817155200_add_entry_mood_and_motivation
```

If the columns do **not** exist, skip `migrate resolve` and let the deploy workflow run `migrate deploy` normally.

After this one-time step, future deploys only apply **new** pending migrations.

---

# Incremental Deployment

Day-to-day CI still runs on pull requests and pushes to `main` (tests, AI review, optional `latest`/SHA image builds). **Production version bumps** happen when you push a SemVer Git tag as described above.

Config-only changes (`docker-compose.prod.yml`, `alloy/**`, or the deploy workflow) can still trigger deploy on push to `main`; those deploys keep the existing `BACKEND_IMAGE_TAG` already set in `/opt/clarity/.env`.

---

# Verification

Verify that the API, worker, and Alloy containers are running:

```bash
docker compose -f docker-compose.prod.yml ps
```

View Alloy logs:

```bash
docker compose -f docker-compose.prod.yml logs --tail=50 alloy
```

View API logs:

```bash
docker compose -f docker-compose.prod.yml logs --tail=50 api
```

View worker logs:

```bash
docker compose -f docker-compose.prod.yml logs --tail=50 worker
```

Verify the backend:

```bash
curl http://127.0.0.1:3000/
```

Expected response:

```json
{"message":"Backend is running"}
```

Verify:

- API container is running
- Worker container is connected to CloudAMQP
- Alloy container is running
- Login works from the Netlify frontend
- Creating journal entries works
- Dashboard loads correctly
- Existing journal entries can still be viewed
- New log lines appear in Grafana Cloud (see below)

---

# HTTPS between Cloudflare and EC2

Visitors connect to Cloudflare over HTTPS, and Cloudflare connects to Nginx over HTTPS on port 443 and checks its certificate. Set up on 2026-12-28 for two hostnames: `api.shareysanr.xyz` and `mcp.shareysanr.xyz`.

`shareysanr.xyz` itself is a different website on Cloudflare Pages. Limit every Cloudflare change to the two hostnames above. Do not use domain-wide settings such as "Always Use HTTPS".

| Where | What |
|---|---|
| Nginx site | `/etc/nginx/sites-available/clarity` (ports 80 and 443) |
| Certificate | `/etc/ssl/certs/clarity-origin.pem`, a Cloudflare Origin CA certificate for both hostnames |
| Private key | `/etc/ssl/private/clarity-origin.key`, mode 600. Never copy it off the server |
| Cloudflare Configuration Rule | `Clarity origin TLS`: SSL set to Strict |
| Cloudflare Redirect Rule | `Clarity HTTP to HTTPS`: 308, which keeps the request's method and body |
| EC2 security group | Port 443 open to Cloudflare's IPv4 ranges only |

Only Cloudflare trusts this certificate. A browser that connects straight to the server would show a warning.

The domain-wide SSL mode does not affect these hostnames while `Clarity origin TLS` is on. It was Flexible in Automatic mode, and Cloudflare may raise it from 2027-01-19.

## Certificate renewal

**The certificate expires on 2041-12-24, and Cloudflare sends no reminder.** To replace it:

1. On the server, create a signing request from the existing key:

   ```bash
   sudo openssl req -new -key /etc/ssl/private/clarity-origin.key -out /tmp/clarity-origin.csr \
     -subj "/CN=api.shareysanr.xyz" \
     -addext "subjectAltName=DNS:api.shareysanr.xyz,DNS:mcp.shareysanr.xyz"
   ```

2. In Cloudflare, open **SSL/TLS → Origin Server → Create Certificate → Use my private key and CSR**, and list only the two hostnames.
3. Back up the old certificate, save the new one in its place, then run `sudo nginx -t && sudo systemctl reload nginx`.
4. Check the API, then revoke the old certificate in Cloudflare.

## Cloudflare's address ranges

Cloudflare rarely changes its ranges, but a new range that the security group lacks causes timeouts (error 522) for some requests. This lists the differences, and prints nothing when they match:

```bash
diff <(curl -fsS https://www.cloudflare.com/ips-v4 | sort) \
  <(aws ec2 describe-security-groups --region us-east-2 --group-ids <security group ID> \
    --query 'SecurityGroups[0].IpPermissions[?FromPort==`443`].IpRanges[].CidrIp' --output text | tr '\t' '\n' | sort)
```

## Undo

Follow this order, because each step depends on the one before it:

1. Check that port 80 is open in the security group. Cloudflare needs it once step 2 is done.
2. Turn off `Clarity origin TLS`. Cloudflare then uses the domain-wide mode. This works only if that mode is still Flexible, and it sends passwords and tokens unencrypted between Cloudflare and EC2, so use it only briefly.
3. Only if Nginx itself is the problem, restore `/root/clarity.nginx.before-https` to the site file, run `sudo nginx -t`, and reload.

`Clarity HTTP to HTTPS` is independent and can be turned off at any time.

---

# Grafana Cloud Logs

Grafana Alloy reads stdout/stderr from `clarity-api`, `clarity-worker` and `clarity-mcp` and forwards them to Grafana Cloud Logs (Loki). Application code is unchanged.

## Credentials to create

In [Grafana Cloud Portal](https://grafana.com/auth/sign-in/):

1. Open your Grafana Cloud stack.
2. Open **Connections** → **Collector** / **Grafana Alloy**, or **Loki** → **Details**.
3. Copy:

   | Production `.env` variable | Where to get it |
   |----------------------------|-----------------|
   | `GRAFANA_CLOUD_LOGS_URL` | Loki push URL, e.g. `https://logs-prod-xxx.grafana.net/loki/api/v1/push` |
   | `GRAFANA_CLOUD_LOGS_USERNAME` | Loki / Grafana Cloud Logs **instance ID** (numeric username) |
   | `GRAFANA_CLOUD_LOGS_TOKEN` | Access token with **`logs:write`** |

4. Create the token under **Security** → **Access Policies**:
   - Create a policy scoped to this stack
   - Grant **`logs:write`**
   - Create a token and store it only in production `.env` (never in git)

The URL is not secret. The username is the Loki tenant ID. The token is the secret.

Do not expose Alloy’s UI publicly. It is bound to `127.0.0.1:12345` on the EC2 host.

## Verify logs reach Grafana Cloud

On the server:

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs --tail=50 alloy
curl -sS http://127.0.0.1:12345/-/ready
```

Generate traffic (login or `curl http://127.0.0.1:3000/`), then in Grafana Cloud:

1. Open **Explore** (or **Drilldown** → **Logs**).
2. Select the **Loki** / Grafana Cloud Logs data source.
3. Run:

```logql
{app="clarity"}
```

or:

```logql
{container="clarity-api"}
```

```logql
{container="clarity-worker"}
```

You should see Pino JSON lines from the API and worker. If nothing appears, check Alloy logs for 401/403 (bad token) or empty URL (missing env vars).

---

# MCP Server

`https://mcp.shareysanr.xyz/mcp` lets a Clarity user connect Claude and read their own journal entries. `mcp-server/README.md` explains the code and how users connect.

A request goes Claude → Cloudflare → Nginx → `clarity-mcp` → `clarity-api`. The MCP server checks the user's Cognito token, then signs a 60-second token that lets it read that user's entries from the API. It has no database access. Its container has a read-only file system, no Linux capabilities and a 128 MB memory limit, and it shares a network only with the API.

## Settings

Both files are in `/opt/clarity` on the server and are never committed. **Without `.env.mcp`, every Compose command fails, including API deploys.**

| File | MCP settings | Loaded by |
|---|---|---|
| `.env.mcp` (mode 600) | `MCP_TOKEN_PRIVATE_KEY` (secret), `MCP_PUBLIC_URL`, `COGNITO_USER_POOL_ID`, `COGNITO_DOMAIN`, `COGNITO_MCP_CLIENT_ID` | `clarity-mcp` only |
| `.env` | `MCP_TOKEN_PUBLIC_KEY` | API and worker |

Never put the private key in `.env`, because the API and worker load that file.

To replace the keys, create a new pair, update both files and run `docker compose -f docker-compose.prod.yml up -d`. Claude's requests fail for a few seconds while the containers restart, and users stay signed in.

## Cognito resources

Added to the production user pool with the AWS CLI. **Terraform does not manage them.**

| Resource | Value |
|---|---|
| Resource server | `https://mcp.shareysanr.xyz/mcp`, with the scope `entries.read`. It must match `MCP_PUBLIC_URL` exactly |
| App client | `clarity-mcp`, public, ID `65esa1n6qbo5plkvuoblrh9oen` (not secret) |

`aws cognito-idp update-user-pool-client` resets every setting that is left out, so pass all of them when changing the client.

## Take the connector offline

Delete the `mcp` DNS record in Cloudflare. The web app is not affected.

---

# Rollback

If a deployment introduces an issue, roll back to a previous SemVer image.

**Do not go below `v0.5.0`**, the first version with an MCP image. To go back further, first revert the change that added `mcp` to `docker-compose.prod.yml`.

Option A — GitHub Actions (preferred):

1. Actions → **Deploy Backend to EC2** → **Run workflow**
2. Set `backend_image_tag` to a previous tag (for example `v0.5.0`)
3. Run the workflow

Option B — on the server:

```bash
cd /opt/clarity
# edit .env: BACKEND_IMAGE_TAG=v0.5.0
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

To stop the application completely:

```bash
docker compose -f docker-compose.prod.yml down
```

---

# Troubleshooting

| Problem | Resolution |
|----------|------------|
| Docker image cannot be pulled | Verify Docker Hub credentials and confirm the image exists on Docker Hub. |
| API container exits immediately | View the API logs and verify the production `.env` contains all required environment variables. |
| Worker cannot connect to RabbitMQ | Verify `RABBITMQ_URL` points to the CloudAMQP instance rather than `localhost`. |
| Backend unavailable | Verify the API and worker containers are running using `docker compose ps`. |
| `curl` to `127.0.0.1:3000` fails | Ensure the API container is running and listening on port `3000`. |
| Public website unavailable | Verify Nginx is proxying requests to `127.0.0.1:3000` and that Cloudflare DNS is configured correctly. |
| Claude cannot connect or sign in | Check `docker compose -f docker-compose.prod.yml logs mcp`. If requests never arrive, look for blocked requests in Cloudflare under **Security**. |
| Claude signs in, but reading entries fails | The key pair may not match. Look for `mcp_auth_failed` in the API logs. |
| Cloudflare error 521 or 522 | Cloudflare cannot reach the server. Check that Nginx is running and listening on 443, and that the security group has all of Cloudflare's ranges. |
| Cloudflare error 525 | The TLS handshake failed. Run `sudo nginx -t`, and check the certificate and key paths. |
| Cloudflare error 526 | Cloudflare rejected the certificate. Check that it has not expired or been revoked, and that it covers the hostname. |
| CORS errors | Verify `FRONTEND_URL` matches the deployed Netlify frontend URL. |
| Authentication failures | Verify the Cognito User Pool, App Client, and backend Cognito environment variables. |
| Weekly reports are not generated | Verify the worker container is running and connected to CloudAMQP, then inspect the worker logs. |
| Logs do not appear in Grafana Cloud | Confirm Grafana Cloud Logs env vars are set, `alloy/config.alloy` is on the server, and Alloy is running. Inspect `docker compose -f docker-compose.prod.yml logs alloy`. In Grafana Explore query `{app="clarity"}`. |
| Alloy container exits | Alloy needs `/var/run/docker.sock` and a valid `GRAFANA_CLOUD_LOGS_URL`. |
| `prisma migrate deploy` fails with "column already exists" | Production schema was applied via `db push` but `_prisma_migrations` is out of sync. Run the one-time `migrate resolve --applied` command in **Database Migrations** above, then redeploy. |
