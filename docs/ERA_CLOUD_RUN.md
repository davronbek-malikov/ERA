# ERA on Google Cloud Run

**Audience:** the person deploying ERA.

ERA runs on Cloud Run as one container built from the [Dockerfile](../Dockerfile). The database stays on Supabase.
Vercel builds are unchanged: the standalone build is used only when `NEXT_OUTPUT=standalone` (set in the Dockerfile).

## What differs from Vercel

| Vercel | Cloud Run |
|---|---|
| Vercel Analytics | Not loaded (only rendered when `VERCEL` is set) |
| Site address from `VERCEL_URL` | Set `NEXT_PUBLIC_APP_URL` on the service |
| Deploy on push | `gcloud run deploy` (below), or a Cloud Build trigger |
| Telegram cron | Cloud Scheduler calls `/api/cron/telegram` every 5 minutes with `Authorization: Bearer <CRON_SECRET>` |
| First request after idle | 2–5 s (no instance kept warm, to stay in the free tier) |

## Service settings

| Setting | Value | Why |
|---|---|---|
| Region | `asia-northeast3` (Seoul) | Close to the students and the database |
| CPU / memory | 1 vCPU, 1 GiB | Enough for PDF extraction and AI streaming |
| Min / max instances | 0 / 2 | Free when idle; caps the bill |
| Request timeout | 300 s | Study guide generation steps |
| Billing | Request-based (CPU only during requests) | Free tier |

## Secrets

Environment variables are set on the service from a file kept **outside the repository** (in a temporary folder),
then the file is deleted. They are never baked into the image: `.dockerignore` and `.gcloudignore` exclude `.env*`.

## Deploy

```bash
gcloud run deploy era --source . --region asia-northeast3 \
  --cpu 1 --memory 1Gi --min-instances 0 --max-instances 2 --timeout 300 \
  --allow-unauthenticated --env-vars-file <temporary env file>
```

Database migrations are applied separately (as before), never by the container.

## Cost guard

- Budget alert at $1 in Billing → Budgets & alerts.
- `--max-instances 2` limits how much can run at once.
