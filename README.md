# Class of ’29 — Portfolio Platform

A high-performance student portfolio platform for a class of 30 students (scalable up to 200+ via MAX_STUDENTS). Built with a butter-yellow editorial aesthetic, fluid animations, Neon PostgreSQL database, S3-compatible Neon Object Storage, and restricted Google OAuth student sign-in.

---

## Features
- **Editorial Design**: Custom typography, 3D tilt ID card, interactive ink blob, and pixel-dissolve transitions.
- **Strict Email Access Control**: Google sign-in is restricted exclusively to authorized student emails matching `^[a-zA-Z]+(?:\.[a-zA-Z]+)*\.s\.129@kalvium\.community$`.
- **Neon Postgres Backend**: Robust, parameterized SQL with automated migration runner (`migrations/`) and idle-reconnect retry logic.
- **S3-Compatible Neon Object Storage**: Direct presigned uploads for avatars (1 MB), project screenshots (1 MB), and optional resumes (3 MB PDF) with owner-controlled privacy.
- **Infinite Scroll & Search**: Debounced crew search across names, roles, and skills, with smooth `IntersectionObserver` pagination.
- **On-Demand Auto-Generated Resume**: Built on-the-fly directly from current profile data via PDFKit with zero storage overhead. Features 3 templates (Classic, Modern with theme accents, Minimal), live completeness indicator, and strict privacy controls.
- **Multi-Tenant Security**: Strict user isolation where editing/deletion only operates on the authenticated session user, with server-generated key paths preventing client file forgery.

---

## Quick Start (Local Development)

### 1. Requirements
- Node.js 18+ (`node -v`)
- Neon PostgreSQL connection string & Object Storage credentials (or run against local mock in tests)

### 2. Installation
Clone the repository and install dependencies:
```bash
npm install
```

### 3. Environment Setup
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```
Fill in your configuration values (see below for description of each variable).

### 4. Run the Server
```bash
node server.js
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

### 5. Local Multi-Student Testing Guide
When testing multiple student accounts on the same machine:
- Browser cookies are shared across all normal tabs and windows.
- To test as a second student simultaneously (e.g. testing concurrent edits, chat, or isolation), **the second student must use an Incognito / Private window or a completely different browser** (e.g. Chrome + Firefox).
- Logging in as Student B in a standard tab will overwrite Student A's active session cookie.

---

## Environment Variables

All settings are configured via environment variables. Never commit `.env` or `.env.local` to git.

### Complete Production Environment Variables Table

| Variable Name | Status in Production | Source / Origin | Description |
|---|---|---|---|
| `NODE_ENV` | **Required** | Fixed value (`production`) | Enforces `__Host-sid` cookie prefix, `Secure` cookie flag, HSTS, production fail-closed security checks, and disables source maps and dev helpers. |
| `DATABASE_URL` | **Required** | **Neon Console** | Postgres connection string with SSL (e.g. `postgresql://user:pass@ep-xyz.us-east-2.aws.neon.tech/neondb?sslmode=require`). App refuses to start if missing. |
| `S3_ENDPOINT` | **Required** | **Neon Object Storage** | S3-compatible endpoint URL for media and resumes. App refuses to start in production if missing. |
| `S3_ACCESS_KEY_ID` | **Required** | **Neon Object Storage** | S3 API Access Key ID. App refuses to start in production if missing. |
| `S3_SECRET_ACCESS_KEY` | **Required** | **Neon Object Storage** | S3 API Secret Access Key. App refuses to start in production if missing. |
| `GOOGLE_CLIENT_ID` | **Required** | **Google Cloud Console** | OAuth 2.0 Web Client ID (`177852311104-...apps.googleusercontent.com`). Required for student authentication. |
| `PUBLIC_SITE_URL` | **Recommended** | Fixed value / Deployment URL | Canonical URL of the website (`https://one29-he6x.onrender.com`). Used for strict CSRF Origin validation. |
| `S3_REGION` | Optional | Neon / S3 (`auto` by default) | Storage region (defaults to `auto` or `us-east-1`). |
| `PUBLIC_FILE_BASE_URL` | Optional | Neon / S3 | Public asset CDN or direct URL (defaults to `${S3_ENDPOINT}/${S3_BUCKET_PUBLIC}`). |
| `S3_BUCKET_PUBLIC` | Optional | Fixed value (`public-media`) | Bucket for student avatars and project images (defaults to `public-media`). |
| `S3_BUCKET_PRIVATE` | Optional | Fixed value (`private-files`) | Bucket for private resume PDF storage (defaults to `private-files`). |
| `MAX_STUDENTS` | Optional | Fixed value (`30`) | Student signup limit (default: `30`). Transaction-locked in database. |
| `PORT` | Optional | Render / Host (default: `3000`) | Port for the HTTP server. Set automatically by Render. |
| `TOKENINFO_URL` | Optional | Google (`https://oauth2.googleapis.com/tokeninfo`) | Google token verification endpoint. |
| `IP_SALT` | Optional | Internal string | Salt used for anonymized IP hashing in `security_events` audit trail. |

> [!CAUTION]
> **DO NOT SET THESE ON RENDER:**
> - `ALLOW_DEV_LOGIN`: Must **NEVER** be set on Render.
> - `ALLOW_PASSWORD_LOGIN`: Must **NEVER** be set on Render.
> - `TEST_PG_MEM`: Must **NEVER** be set on Render (in-memory database fallback is strictly prohibited in production).
>
> In production, the server enforces a fail-closed policy: password login and dev login routes are completely disabled (returning 403 or 404), even if their environment variables are accidentally set.

---

## Auto-Generated Resume & Extended Profile

The platform generates high-quality, downloadable A4 PDF resumes dynamically on demand directly from the student's latest profile entries. Because the PDF is built in-memory on each request, it is never saved to disk and always reflects real-time edits.

### Extended Profile Schema & Limits
The `users` table includes extended profile attributes managed through `migrations/003_add_resume_fields.sql`:
- **Education (`education` JSONB)**: Array of `{school, degree, field, start_year, end_year}` (capped at 6 items).
- **Experience (`experience` JSONB)**: Array of `{title, organisation, start, end, description}` (capped at 8 items).
- **Achievements (`achievements` JSONB)**: Array of short strings (capped at 10 items).
- **Certifications (`certifications` JSONB)**: Array of `{name, issuer, year}` (capped at 10 items).
- **Location (`location` VARCHAR)**: City/country text (capped at 100 chars, visible on profile and resume).
- **Phone (`phone` VARCHAR)**: Contact number (capped at 30 chars). **Strict Privacy:** Phone numbers are *never* displayed on public profiles or included in public resume views; they appear exclusively in the student's editor and on their own downloaded resume.

### Resume Templates
Three clean, printable A4 templates are available via `?template=<name>`:
- **`classic`**: Traditional, elegant styling with serif typography and deep navy section rules.
- **`modern`**: Clean layout using the student's selected portfolio theme color as a vibrant accent on headings and section dividers.
- **`minimal`**: Minimalist monochrome styling with subtle gray dividers and generous whitespace.

### Endpoints
- `GET /api/resume/auto`: Authenticated endpoint for the logged-in student to download their own resume with their phone number included. Supports `?template=classic|modern|minimal` and `?preview=1` for inline tab previewing.
- `GET /api/resume/auto/:username`: Accessible by classmates only if the student has enabled `resume_public` in their profile settings. Excludes private data (phone number and internal Google login emails are completely omitted).

---

## Storage Architecture & Buckets

The platform uses two isolated buckets on S3-compatible Neon Object Storage:

1. **`public-media` (Public Bucket)**:
   - Stores student profile avatars (`users/<username>/avatar/...`) and project screenshots (`users/<username>/project_image/...`).
   - Browser requests an upload URL via `POST /api/files/upload-url` (presigned S3 `PutObject`).
   - Browser directly uploads the binary data to S3 with `Content-Type`.
   - Browser confirms upload via `POST /api/files/complete`. The server verifies existence and size via `HeadObject`, stores the file record in PostgreSQL, and serves it with caching headers.
   - Maximum size: 1 MB. Permitted types: JPEG, PNG, WebP.

2. **`private-files` (Private Bucket)**:
   - Stores student resumes (`users/<username>/resume/...`).
   - Upload follows the same presigned PUT flow.
   - Maximum size: 3 MB (PDF only).
   - Students can mark their resume as public or private in profile settings.
   - Downloads go through `GET /api/resume/:username`, which generates a short-lived (5-minute) presigned GET URL only if permitted.

---

## Database Migrations & Legacy Data Import

### Automatic Migrations
Database tables are managed via versioned SQL migrations in the `migrations/` directory:
- `001_create_users_and_sessions.sql`: Creates `users` and `sessions` tables with indexes.
- `002_create_files.sql`: Creates `files` table for object tracking.

Migrations are automatically checked and applied on server startup. Each applied migration is tracked in the `schema_migrations` table.

### Importing Legacy JSON Data (`data/db.json`)
If you have an existing `data/db.json` from earlier versions, import it into Postgres with:
```bash
node migrate-json.js
```
The script imports user profiles, creates conflict-free records, and optionally uploads base64 avatar strings to Neon Object Storage if S3 credentials are configured.

---

## Running Automated Tests

The test suite uses Node's built-in test runner with `pg-mem` (in-memory PostgreSQL) and an in-memory mock S3 client. No live database or cloud storage connection is required to run tests.

Execute all tests:
```bash
npm test
```

### Test Coverage
- **Unit Tests (`test/email-rule.test.js`)**: Validates regex compliance, normalization, and edge cases.
- **Integration Tests (`test/integration.test.js`)**: Tests Google auth lifecycle, pre-made account linking, audience verification, and duplicate-login idempotency.
- **Scale, Security & Storage Tests (`test/phase-security-scale-storage.test.js`)**:
  - Multi-tenant isolation (acting user strictly taken from session).
  - Storage key forgery prevention and owner verification.
  - S3 file upload, complete, size limit enforcement, and deletion cleanup.
  - Private resume access controls.
  - Server-side pagination and crew grid search.
  - Transactional signup cap enforcement under high concurrency.
  - Account deletion cascade (deleting database rows and S3 objects).
  - Session cookie expiration.

---

## Access & Authentication Rules

- **Student Sign-up & Login**:
  - Exclusively restricted to batch 129 students with an authorized email matching `^[a-zA-Z]+(?:\.[a-zA-Z]+)*\.s\.129@kalvium\.community$` via Google Sign-In.
  - The cohort cap is strictly enforced at 30 students by default (configurable via `MAX_STUDENTS`).
  - Pre-seeded student profiles are automatically linked to their respective Google accounts upon first sign-in.
- **Public Visitors (Browsing & Resume Downloads)**:
  - Any visitor on the internet can freely browse the class directory, view individual portfolio cards, projects, skills, education, experience, and certifications without needing to log in.
  - Public visitors can preview and download a student's resume (both the PDFKit auto-generated PDF and uploaded PDF) directly from their profile page whenever the student has turned ON **"Show my resume publicly"** in their editor settings.
  - Student privacy is strictly preserved: sensitive personal phone numbers and internal Google authentication emails are omitted from all public views and public downloads.

---

## Running with Docker

The application is containerized using a lightweight Alpine-based Node.js runtime and is completely stateless.

### Using Docker Compose (Recommended)
1. Ensure your `.env` file is configured with your `DATABASE_URL` and S3 credentials.
2. Build and start the container:
   ```bash
   docker compose up -d
   ```
3. Access the site at `http://localhost:3000`.
4. To stop:
   ```bash
   docker compose down
   ```

### Using Docker CLI
1. Build the Docker image:
   ```bash
   docker build -t class-portfolio .
   ```
2. Run the container:
   ```bash
   docker run -d -p 3000:3000 --env-file .env --name class-portfolio class-portfolio
   ```

---

## Deployment (Render / Railway / Fly.io / Cloud)

Because data is stored in Neon PostgreSQL and media is stored in Neon Object Storage, the application is **completely stateless**. You do **not** need a persistent disk mounted on your host.

### Click-by-Click Deployment on Render
1. Push your repository to GitHub.
2. In [Render Dashboard](https://dashboard.render.com), click **New +** → **Web Service**.
3. Connect your GitHub repository.
4. Configure service settings:
   - **Environment**: `Node`
   - **Build Command**: `npm ci`
   - **Start Command**: `node server.js`
   - **Instance Type**: `Free`
5. Under **Environment Variables**, add:
   - `NODE_ENV` = `production`
   - `DATABASE_URL` = `<your-neon-postgres-connection-string>`
   - `S3_ENDPOINT` = `<your-neon-storage-endpoint>`
   - `S3_REGION` = `auto`
   - `S3_ACCESS_KEY_ID` = `<your-s3-access-key-id>`
   - `S3_SECRET_ACCESS_KEY` = `<your-s3-secret-access-key>`
   - `S3_BUCKET_PUBLIC` = `public-media`
   - `S3_BUCKET_PRIVATE` = `private-files`
   - `GOOGLE_CLIENT_ID` = `<your-google-oauth-client-id>`
   - `MAX_STUDENTS` = `30`
6. Click **Deploy Web Service**. Render provides a free `https://<app-name>.onrender.com` URL with automatic SSL.

---

## Security Hardening & Data Protection

The application implements defense-in-depth security to ensure only authorized students can manage their own data and that all assets resist common web vulnerabilities:

1. **Strict Content Security Policy (CSP)**:
   - Restricts script execution strictly to `'self'` and Google Sign-in (`https://accounts.google.com/gsi/client`). Inline scripts are completely disallowed.
   - Restricts stylesheet sources to `'self'`, Google Fonts, and Google Sign-in style endpoints.
   - Enforces `frame-ancestors 'none'` to prevent clickjacking and framing attacks.
   - Configures `connect-src` and `img-src` specifically to allow browser communication with the application origin, Google Sign-in, WebSockets (`wss:`), and S3 object storage endpoints.
2. **Modern Security Headers**:
   - `Strict-Transport-Security: max-age=15552000; includeSubDomains` (enforced automatically in production).
   - `X-Content-Type-Options: nosniff`.
   - `X-Frame-Options: DENY`.
   - `Referrer-Policy: same-origin`.
   - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`.
   - `Cross-Origin-Opener-Policy: same-origin-allow-popups` (allows seamless Google popup sign-in).
3. **CSRF & Origin Verification**:
   - Every non-GET state-changing endpoint requires the custom `X-Req: 1` header AND verifies that the request `Origin` or `Referer` matches the site's own host. Cross-origin state mutation is strictly blocked.
4. **File Upload Security & Magic Bytes Verification**:
   - S3 direct uploads and presigned upload completions inspect binary magic bytes (JPEG: `\xFF\xD8\xFF`, PNG: `\x89PNG`, WebP: `RIFF...WEBP`, PDF: `%PDF`). HTML, SVG, scripts, and executables are rejected and immediately purged from storage.
   - Enforces strict per-student storage quotas: max 1 avatar (1 MB), max 1 resume (3 MB), max 6 project images (1 MB each), with an aggregate ceiling of 10 MB and max 8 total files per student.
5. **Session Security & Cap**:
   - In production, session cookies use the `__Host-sid` prefix with `Secure`, `HttpOnly`, `SameSite=Lax`, and `Path=/`.
   - Concurrent active sessions are capped at 5 per user, automatically purging older sessions.
6. **Audit Trail (`security_events`)**:
   - Logs security-relevant occurrences (successful logins, failed auth attempts, rejected email attempts, rate limit events, account deletions) into the `security_events` table with hashed IPs (never raw passwords or tokens). Records are auto-purged after 30 days.
7. **Production Fail-Closed Architecture**:
   - In `NODE_ENV=production`, the application refuses to start if `DATABASE_URL` or S3 credentials are missing.
   - In-memory database fallbacks (`pg-mem`), dev login helpers, and password login are strictly prohibited in production.

---

## Git Pre-Commit Secret Hook

To prevent accidentally committing sensitive `.env` files or API keys into git, a lightweight zero-dependency pre-commit hook is provided in `.githooks/pre-commit`.

Enable it once locally with:
```bash
git config core.hooksPath .githooks
```

Once enabled, git will automatically reject any commit containing `.env` files or patterns matching database connection strings, AWS keys, or API tokens.

---

## Database Backups & Point-in-Time Restore (PITR)

> [!IMPORTANT]
> **Neon Free Plan Retention Limit**:
> Neon free tier provides **6 hours** of continuous point-in-time restore history (verified in Neon Dashboard: *History retention: 6 hours*).
> **Always run `node tools/backup.js` before every deploy, branch merge, or database migration** to guarantee you have a recoverable backup of your production data.

### Local JSON Backup
Export database tables from Neon to a timestamped JSON file (stored in `backups/`, automatically ignored by git):
```bash
node tools/backup.js
```

To restore from a backup file:
```bash
node tools/backup.js --restore backups/backup-<timestamp>.json
```

### Neon Cloud Point-in-Time Restore (PITR)
On the Neon free plan:
- Neon provides **6 hours of continuous point-in-time restore history**.
- You can restore your database to any second within the past 6 hours directly from the **Neon Console** -> **Branches** -> **Create Branch from Point in Time**.
- For longer retention, running `node tools/backup.js` prior to any updates is mandatory.

