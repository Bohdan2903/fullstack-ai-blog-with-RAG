# Runbook: deploy and rollback

What happens on a deploy, what the automatic rollback does and does not cover, and how to take
over by hand when it is not enough.

## How a deploy runs

1. CI passes on `master` (`.github/workflows/ci.yml`: typecheck, unit tests, client build, browser
   tests, Docker smoke test).
2. `.github/workflows/deploy.yml` builds the `api` and `web` images for linux/arm64 and pushes them
   to ECR, **tagged with the commit SHA**. There is no `latest`: every tag names one commit.
3. GitHub secrets are copied into Parameter Store (`/posts-ai/env/*`) by `scripts/env-sync.ts`.
   Secrets that are not set change nothing.
4. The workflow sends `deploy/deploy.sh <sha>` to the EC2 instance through SSM Run Command, with
   `deploy/docker-compose.prod.yml`. Both travel with the command, so the server always runs the
   versions from that commit.
5. `deploy.sh` writes `api.env` from Parameter Store, pulls the two images, runs
   `docker compose up -d --wait`, and then calls `/api/health` inside the api container.
6. On success the tag is written to `/opt/app/deployed_tag` and old images are pruned.

Two health checks, on purpose:

- `docker compose --wait` uses the container healthcheck, which calls `/api/health/live`. That
  endpoint runs no query, so Neon can suspend while the site is idle without the container being
  killed.
- `deploy.sh` then calls `/api/health`, which **does** query MongoDB and PostgreSQL. A container
  that starts but cannot reach a database fails the deploy instead of serving errors.

## The automatic rollback

If the new tag does not come up healthy, `deploy.sh` reads the tag in `/opt/app/deployed_tag` -
the last one that passed both checks - pulls it from ECR again and brings the stack up on it.

- The workflow still **fails**: the new version was not deployed. The site is back on the previous
  one instead of staying down.
- The rollback image is pulled rather than taken from the local cache, so image pruning can never
  leave the rollback target missing.
- Nothing is rolled back on the very first deploy after this file was added: there is no recorded
  previous tag yet. The first successful deploy writes one.
- If the rollback also fails, the script says so and the site is down. Go to "By hand" below.

The log line to look for in the workflow output:

```
==> <sha> did not come up. Rolling back to <previous sha>
Rolled back to <previous sha>: the site is up on the previous version, <sha> was not deployed.
```

## What the rollback does **not** cover

**Database migrations are not reverted.** The API applies Drizzle migrations from
`src/modules/auth/db/migrations` on start, and rolling the application back to the previous image
leaves the new schema in place. So a migration must be readable by the image before it:

- Add tables, add nullable columns, add indexes - safe.
- Rename or drop a column, narrow a type, add a `NOT NULL` without a default - **not** safe in one
  release. Split it: add the new column and write to both, deploy; backfill; switch reads, deploy;
  drop the old column in a later release.
- The same rule applies to MongoDB: a new field a post write starts setting must be optional for
  the previous image.

**It is not zero downtime.** One instance, one stack: `docker compose up` restarts the containers,
so there are a few seconds where the site does not answer. A blue/green roll-out would need a
second instance or a load balancer, which this project deliberately does not have.

**RAG index jobs are not lost, but they are paused.** Jobs live in MongoDB
(`src/modules/posts/indexJobStore.ts`); a restart leaves them queued and the next start picks them
up. If the index still looks wrong after an incident, `npm run ai:reindex` rebuilds it from the
posts.

## By hand

Everything below runs on the instance. Get in with Session Manager:

```bash
aws ssm start-session --target "$(aws ssm get-parameter --name /posts-ai/deploy/instance_id --query Parameter.Value --output text)"
sudo -i
cd /opt/app
```

Which tag is running, and which one was last healthy:

```bash
docker compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
cat /opt/app/deployed_tag
```

Roll back to any tag that is still in ECR:

```bash
./deploy.sh <sha>        # same checks, and it records the tag when it comes up
```

Why it is unhealthy:

```bash
docker compose logs --tail 200 api
docker compose exec -T api node -e "fetch('http://127.0.0.1:5050/api/health').then(r=>r.text()).then(console.log)"
```

Tags available to roll back to:

```bash
aws ecr describe-images --repository-name posts-ai-api \
  --query 'reverse(sort_by(imageDetails,&imagePushedAt))[:10].[imageTags[0],imagePushedAt]' --output table
```

## Checklist for a risky release

- [ ] The migration is additive, or the release is split as described above.
- [ ] `docs/IMPROVEMENT_PLAN.md` and `.env.example` mention any new environment variable, and it is
      in Parameter Store **before** the deploy (`npm run env:push`, then the Deploy workflow).
- [ ] You know which tag is currently healthy (`cat /opt/app/deployed_tag`).
- [ ] After the deploy: `/api/health` answers, a post page loads, and the chat answers one question.
