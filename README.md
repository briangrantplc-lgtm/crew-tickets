# Crew Tickets

An installable phone/tablet app for underground crews and the office:

- **Crews** fill in the daily ticket (job, who worked, removal and placing runs, reels, manholes, hours) and tap Save. With no signal the ticket waits on the phone and sends itself when signal comes back.
- **Office** sees every ticket, weekly billing per job and across jobs, crew pay, and edits the money rules, crew list and prices.

Money rules (change them under Setup):
- Work week runs Sunday to Saturday.
- Retainer = 6.5% of billed.
- Crew pool = 30% of billed (before retainer) minus $350 for each day worked. If two jobs are worked the same day, the $350 is split between them by what each billed.
- Company = billed − retainer − crew pool.
- Crew pool is split by each person's share % among the people checked on each ticket (or evenly, or the other options under Setup).

## One-time setup (about 20 minutes)

### 1. Database (Supabase, free)
1. Go to supabase.com, sign up, and click **New project**. Pick any name and a strong database password, and the region closest to you.
2. When it's ready, open **SQL Editor → New query**, paste everything from `supabase/schema.sql`, and press **Run**. You should see "Success". Then do the same with `supabase/002_project_types.sql` and `supabase/003_project_money_rules.sql`, in that order.
3. Open **Project Settings → API**. Copy the **Project URL** and the **anon public** key.
4. Put them into `config.js`:
   ```js
   SUPABASE_URL: "https://xxxx.supabase.co",
   SUPABASE_ANON_KEY: "eyJ..."
   ```
5. Optional, easier for crews: **Authentication → Sign In / Providers → Email** and turn off **Confirm email**, so new accounts work right away without an email link.

### 2. Put the app online (GitHub Pages, free)
1. This folder is the whole app; it needs no build step.
2. In the GitHub repository: **Settings → Pages → Build and deployment → Deploy from a branch → main / (root) → Save**.
3. After a minute the app is at `https://<your-github-name>.github.io/<repo-name>/`.

(Netlify or Cloudflare Pages work too: drag this folder onto their "deploy" page.)

### 3. First sign-in
1. Open the app link and tap **New here? Create an account**. **The very first account becomes the office account**, so do this yourself first.
2. Crew members open the same link, create their own accounts, and appear under **Setup → People with access**. Tick **Approved** for each one.
3. Crew only see their own tickets and never see prices or pay.

### 4. Install on phones and tablets
- **iPhone/iPad (Safari):** open the link → Share button → **Add to Home Screen**.
- **Android (Chrome):** open the link → ⋮ menu → **Install app** (or **Add to Home screen**).

It opens full screen with its own icon, like a normal app.

## Files
- `index.html`, `styles.css`, `app.js`: the app
- `config.js`: your Supabase address and public key
- `supabase/schema.sql`: tables, starting crew list and prices, and who-can-see-what rules
- `sw.js`, `manifest.webmanifest`, `icons/`: what makes it installable and work offline
- `vendor/supabase.js`: Supabase's browser library (v2.119.2), kept here so the app opens offline

## Project types, codes and prices
Under **Setup → Project types and prices** the office can:
- Add a **new project type** (for example Aerial or Fiber splicing), optionally starting from a copy of another type's codes and prices.
- Pick its **ticket layout**: *Underground* (removal/placing runs, reels, manholes) or *Simple* (code and quantity lines).
- Give it its own **crew pool %** and **retainer %**, or leave them blank to use the main settings.
- Add, edit or remove **codes and prices** for that type.

Each project can also have its own **crew pool %**, **retainer %**, **$ off per day** and **crew pay split**. Blank boxes use the project type's setting, and that falls back to the main Money rules. Billing and Pay have a **project picker** to see one project at a time.

Under **Setup → Projects** add each project # with its name, city and project type. When a crew picks that project # on a ticket, the city and the right codes fill in automatically.

## Backups and Excel
Billing and Pay each have a **Download (Excel CSV)** button. Supabase also lets you export any table from **Table Editor → Export to CSV**.
