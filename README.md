# LOXION BARBER

A barbershop website with online booking and a private owner dashboard. It runs on Cloudflare's free plan.

- **Website:** `/`
- **Owner dashboard:** `/admin`
- **Owner's how-to (no technical knowledge needed):** [OWNER-GUIDE.md](OWNER-GUIDE.md)

## Contents

1. [Try it on your computer](#1-try-it-on-your-computer)
2. [Project structure](#2-project-structure)
3. [Database setup and deployment](#3-database-setup-and-deployment)
4. [Administrator setup](#4-administrator-setup)
5. [Custom domain](#5-custom-domain)
6. [Running costs and limits](#6-running-costs-and-limits)
7. [Security](#7-security)
8. [Backup and recovery](#8-backup-and-recovery)
9. [Testing](#9-testing)
10. [Launch checklist](#10-launch-checklist)

## 1. Try it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer. Nothing else, and no accounts.

```sh
npm run preview
```

- Website: http://localhost:8787
- Dashboard: http://localhost:8787/admin (setup code: `local-setup-code-1234`)

Local data is stored in `.local-data/`. Delete that folder to start again. The preview server is for your computer only; do not put it on the internet.

## 2. Project structure

```
loxion-barber/
├── src/                 Server code (a Cloudflare Worker)
│   ├── worker.js          Routes pages, photos and the API
│   ├── render.js          HTML for the public website (rendered from the database)
│   ├── booking.js         Available times, double-booking protection, approve/reject/cancel
│   ├── api.js             Public and dashboard endpoints, validation, backup
│   ├── auth.js            Owner login and sessions
│   └── util.js            Defaults and shared helpers
├── public/              Static files
│   ├── styles.css  site.js  favicon.svg  _headers
│   └── admin/             The dashboard (index.html, admin.css, admin.js)
├── dev/server.mjs       Local preview server (same code, local SQLite)
├── tests/api.test.mjs   Automated tests
├── schema.sql           Database tables and starting placeholder content
└── wrangler.toml        Cloudflare configuration
```

There is no framework and no build step. The only dependency is `wrangler`, Cloudflare's deployment tool.

## 3. Database setup and deployment

| Need | Service |
|---|---|
| Website hosting and server code | Cloudflare Workers |
| Database | Cloudflare D1 (SQLite) |
| Uploaded photos | Cloudflare Workers KV |
| Owner authentication | Built in, stored in D1 |

About 15 minutes, once. Run the commands in a terminal, inside the `loxion-barber` folder.

1. Create a free account at https://dash.cloudflare.com/sign-up. **Use an email address the business owner controls**, because this account owns the website and its data.
2. Install the deployment tool and sign in:
   ```sh
   npm install
   npx wrangler login
   ```
3. Create the database. Copy the `database_id` it prints into `wrangler.toml`, replacing `PASTE_YOUR_D1_DATABASE_ID_HERE`:
   ```sh
   npx wrangler d1 create loxion-barber
   ```
4. Create the photo storage. Copy the `id` it prints into `wrangler.toml`, replacing `PASTE_YOUR_KV_NAMESPACE_ID_HERE`:
   ```sh
   npx wrangler kv namespace create MEDIA
   ```
   If wrangler offers to add either resource to your config for you, make sure the binding names end up as `DB` and `MEDIA`, with one entry each.
5. Create the tables and the placeholder content (safe to run again later):
   ```sh
   npm run db:setup
   ```
6. Publish the website. Wrangler prints the address, something like `https://loxion-barber.your-name.workers.dev`:
   ```sh
   npm run deploy
   ```
7. Set the setup code. Choose a long random phrase (16+ characters), paste it when asked, and keep it in a password manager:
   ```sh
   npx wrangler secret put SETUP_TOKEN
   ```

To publish code changes later, run `npm run deploy` again. Content changes never need this; they are made in the dashboard.

## 4. Administrator setup

1. Open `https://YOUR-ADDRESS/admin`.
2. Enter the setup code from step 7, the owner's email and a password of at least 10 characters.
3. That is the only administrator account. The database does not allow a second one.

**Forgotten password:** click "Forgot your password?" on the login screen and use the setup code again. If the setup code is lost too, set a new one with `npx wrangler secret put SETUP_TOKEN`.

The email is part of how the password is protected, so to change the login email, use the reset flow with the new email.

## 5. Custom domain

1. Buy the domain from any registrar (for `.co.za`, e.g. domains.co.za or Afrihost).
2. In Cloudflare, add the domain (Free plan) and change the nameservers at the registrar to the two Cloudflare gives you.
3. Go to **Workers & Pages → loxion-barber → Settings → Domains & Routes → Add → Custom domain** and enter the domain.

HTTPS is automatic. No code changes are needed.

## 6. Running costs and limits

Checked against Cloudflare's published limits in December 2026. Confirm on their [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) pages, as they can change.

| Item | Free allowance | What that means for a barbershop |
|---|---|---|
| Server requests | 100,000 per day; static files are free and unlimited | Thousands of visitors a day |
| Server CPU | 10 ms per request | Pages here are light; watch this in the Cloudflare dashboard after launch |
| Database reads / writes | 5 million / 100,000 rows per day | A booking writes a few dozen rows. Far below the cap |
| Database size | 500 MB per database, 7 days of point-in-time recovery | Years of bookings |
| Photo storage (KV) | 1 GB, 100,000 reads and 1,000 writes per day | Roughly 2,000+ photos after automatic resizing. Every photo view is a read, so this is the first limit a viral day would touch |

**Expected cost: R0 a month**, plus the domain if you want one (a `.co.za` is typically in the region of R100 to R200 a year; check the registrar).

**When you might pay:** if traffic outgrows the daily limits or requests hit the CPU limit, Cloudflare's Workers Paid plan starts at US$5 a month and raises all of the above. Automatic SMS or WhatsApp messages to customers would be a separate paid service; this site does not need one (see the owner guide).

## 7. Security

- The owner's password is stretched in the browser with PBKDF2-SHA256 (600,000 rounds); the server stores only a salted hash of the result. No credentials are in the code.
- Sessions are random tokens in `HttpOnly`, `SameSite=Strict` cookies (and `Secure` over HTTPS), stored hashed, expiring after 14 days. Changing the password logs out other devices.
- Every dashboard endpoint checks the session on the server. State-changing requests also check the `Origin` header.
- Login, setup and booking endpoints are rate limited. A phone number can hold at most three pending requests.
- D1 and KV have no public access; only this Worker can reach them. All SQL is parameterised.
- Customer names, numbers, emails and notes are returned only to the logged-in owner. A customer's status link is an unguessable token and shows no contact details.
- Uploads are checked by file content (JPEG, PNG, WebP only). Output is escaped and a Content Security Policy is set.
- Double bookings are prevented by the database itself: each held 5-minute interval per barber is a row with a unique primary key, written in the same transaction as the booking.

## 8. Backup and recovery

- **Weekly, by the owner:** Dashboard → Password and backup → Download backup. One file with data and uploaded photos. Restore it from the same screen. The owner login is deliberately not in the file.
- **Recent mistakes:** D1 keeps 7 days of history on the free plan: `npx wrangler d1 time-travel restore loxion-barber --timestamp=2026-12-20T08:00:00Z` (database only, not photos).
- **Full database dump:** `npx wrangler d1 export loxion-barber --remote --output=backup.sql`. Use this route if the business eventually has too many bookings for the dashboard restore.

Backups contain customers' personal information. Store them privately (POPIA).

## 9. Testing

```sh
npm test
```

37 automated tests against a temporary database, covering login, permissions, prices, hours, services, photos, booking validation, approve/reject/cancel, double booking (including 12 simultaneous requests for one slot), persistence across a restart, and backup/restore.

These run on the local server, which uses SQLite in place of D1 and a folder in place of KV. After your first deploy, do the short live check in the checklist below.

## 10. Launch checklist

- [ ] Make one test booking on the live site from a phone, approve it in the dashboard, check the status link says Confirmed, then cancel it
- [ ] Upload one photo from the owner's phone on the live site
- [ ] Replace all `[bracketed]` details, sample prices and hours
- [ ] Set the number of barbers (Hours and availability → Booking rules)
- [ ] Block public holidays and any days the shop is closed
- [ ] Replace the stock photos (temporary images from [Unsplash](https://unsplash.com/license), loaded from their servers)
- [ ] Replace or delete the three sample reviews
- [ ] Read `/privacy` and adjust it in `src/render.js` if the shop handles data differently
- [ ] Switch on "Let Google list this website" (Business details)
- [ ] Download the first backup
