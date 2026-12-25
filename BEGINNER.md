# Caseleaf AI — Beginner Setup & Handover Guide

Welcome! This guide explains in plain English how to run, configure, deploy, and test Caseleaf AI safely. You never need to paste secret keys into chat or commit them to Git.

---

## 1. How This Project Runs (Important Note)

Caseleaf AI is built in this workspace as a single full-stack TypeScript project (`package.json` at the root) using **React + Vite + Express (`server.ts`)** so it runs smoothly on port 3000 without separate servers and works out of the box in live preview.

It supports two seamless modes:
- **Live Cloud Mode (Supabase + Gemini):** When you supply the four environment variables below, authentication, private file storage, PostgreSQL + `pgvector` hybrid retrieval, and live Gemini answers/OCR/embeddings are active.
- **Local Workspace Mode (No live keys required to build or explore):** Builds pass without live keys, and you can immediately test login, uploads, the fictional Indian commercial sample case, noisy scans, PDF.js highlighting, citations, follow-ups, deletion, and PDF/DOCX exports using isolated per-account local storage on the server (with optional live Gemini whenever `GEMINI_API_KEY` is provided).

> **Note on Next.js vs. Vite + Express:** Because the starter folder provided here uses Vite + Express on port 3000, this project preserved those existing files and keeps everything inside one root `package.json` and single server entry point (`server.ts`). If you ever decide to migrate the server handlers from `server.ts` to Next.js App Router route handlers, `SETUP.sql`, the Supabase adapter, the citation verifier, and all React UI components can be reused directly.

---

## 2. The Four Environment Variables (Exact Names & Order)

Set these four variables in **Vercel → Project Settings → Environment Variables** (or in your local `.env` file, which is ignored by Git):

1. `NEXT_PUBLIC_SUPABASE_URL` — Public (your Supabase Project URL)
2. `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — Public (your Supabase anon/publishable key)
3. `SUPABASE_SECRET_KEY` — **Server-only** (your Supabase service-role/secret key; never share publicly)
4. `GEMINI_API_KEY` — **Server-only** (your Google AI Studio Gemini API key)

See `.env.example` at the root of the project for the exact blank template.

---

## 3. Setting Up Supabase (Database, Auth & Private Storage)

1. Go to [supabase.com](https://supabase.com) and create a free project (choose **Mumbai / ap-south-1** for India latency if available).
2. Open **SQL Editor** inside Supabase, click **New Query**, paste the entire contents of `SETUP.sql` from this project root, and click **Run**.
   - This creates the `pgvector` extension, all tables, full-text and HNSW vector indexes, Row Level Security (RLS) policies, and three **private** storage buckets (`case-documents`, `web-snapshots`, `exports`).
3. Go to **Authentication → URL Configuration**:
   - Set **Site URL** to your deployed URL (e.g., `https://your-app.vercel.app`).
   - Add your local and preview URLs under **Redirect URLs** so email confirmation and password reset links return cleanly to your app.
4. Go to **Project Settings → API** and copy:
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - Publishable / anon key → `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   - Secret / service_role key → `SUPABASE_SECRET_KEY`

---

## 4. Deploying & Running Locally

### Local Run
1. Install Node.js 20+ and run `npm install`.
2. Copy `.env.example` to `.env` and fill in your four keys (optional for basic preview).
3. Run `npm run dev` and open `http://localhost:3000`.
4. To test a production build without live keys, run `npm run build`.

### Vercel Deployment (Manual — We Never Deploy Automatically)
1. Push this folder to a private GitHub repository (confirm `.env` is **not** committed).
2. Import the repository into [vercel.com](https://vercel.com).
3. Add the four environment variables in the exact order listed above.
4. Deploy. Update your Supabase **Site URL** to the live Vercel URL.

---

## 5. Background Jobs & Indexing

Document extraction, scan cleanup, chunking, and Gemini embedding generation run in **bounded, resumable batches** with up to 3 automatic retries per job.
- You can monitor progress in the **Knowledge Base** panel.
- A source only shows **Ready** after extraction and indexing finish.
- If a document fails or hits a rate limit, click **Retry / Reprocess** next to the file.
- Deleting a source immediately disables it from search and chat and purges its derived pages, chunks, and jobs.

---

## 6. Quotas & Cost Tips

- **Gemini Free Tier:** Uses `gemini-helium` (default) and `gemini-3.5-flash-lite` for fast answers and `gemini-embedding-2` for embeddings. Large scanned PDFs trigger vision OCR only on pages flagged as low-quality/noisy to conserve quota.
- **Supabase Free Tier:** Includes 500 MB database and 1 GB private storage. Keep uploaded media concise and delete unused drafts.

---

## 7. Troubleshooting

| Symptom | Plain-Language Fix |
|---|---|
| "Gemini unavailable — using local search" | Confirm `GEMINI_API_KEY` is set on the server and click **Test Connection** in **Settings**. |
| Email confirmation link goes to localhost | Update **Authentication → URL Configuration → Site URL** in Supabase to your live domain. |
| "Permission denied" on document preview | Confirm `SETUP.sql` was run completely and that you are signed in as a member of the selected case. |
| Uploaded scan shows "Needs review" | Low-confidence names, dates, or missing prices were intentionally flagged. Open the page in **Knowledge Base** to inspect raw vs. cleaned text and save corrections. |
| Website import blocked | Private/local network addresses (`localhost`, `127.0.0.1`, `192.168.*`, `10.*`) are blocked for safety. Use public `https://` URLs only. |

---

## 8. Simulated vs. Live Testing Summary

When checking this build without live cloud keys:
- **Verified locally (simulated storage / real parsers & PDF.js):** Production build without live keys, account isolation, file upload parsing, PDF.js rendering + citation highlight overlays, OCR noise cleanup rules, structured claim verification & retry fallback, missing price / unsigned draft safeguards, deletion purge, and PDF/DOCX report export.
- **Requires your live keys to verify end-to-end:** Live Supabase email confirmation emails, live Supabase RLS enforcement against your project, live Gemini vision OCR on fresh hand-scanned images, and live `gemini-embedding-2` vector queries in PostgreSQL.

---

## 9. Final Handover Checklist

- [ ] `.env` is excluded from Git (verify with `git status`).
- [ ] `SETUP.sql` executed on your fresh Supabase database.
- [ ] All four environment variables added in Vercel in exact order.
- [ ] Supabase Site URL and Redirect URLs match your live domain.
- [ ] Gemini connection tested in **Settings → Test Connection**.
- [ ] Upload one real PDF and verify a clickable citation opens the exact page.
