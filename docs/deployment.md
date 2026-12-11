# ReadFluent deployment

Production Worker: `readfluent`.
Production branch: `main`.
Deployment command: `npx wrangler deploy`.
Runtime Firebase key: `FIREBASE_API_KEY` (configured in Cloudflare, never commit its value).
Existing D1 binding: `RF_LIBRARY_DB`.

The first automated deployment validates the imported production baseline before feature changes. No database migrations are required for this baseline.
