# MyEra API

Express API for My Era RX (doses, progress, food, community, push, admin cron).

## Setup

```bash
npm install
npm run shared:build
npm run api
```

## Vercel

Deploy from repo root. Set env vars (`SUPABASE_*`, `CLOUDINARY_*`, `CRON_SECRET`, etc.).

Health check: `GET /health`
