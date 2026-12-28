# LineworX

An installable phone/tablet app for underground crews and the office:

- **Crews** fill in the daily ticket (job, who worked, removal and placing runs, reels, manholes, hours) and tap Save. With no signal the ticket waits on the phone and sends itself when signal comes back.
- **Office** sees every ticket, weekly billing per job and across jobs, crew pay, and edits the money rules, crew list and prices.

Money rules (change them under Setup):
- Work week runs Sunday to Saturday.
- Retainer = 6.5% of billed.
- Crew pool = 30% of billed (before retainer) minus $350 for each day worked. Each project can set its own amount, and each project worked that day takes its own (see Prints, below).
- Company = billed − retainer − crew pool.
- Crew pool is split by each person's share % among the people checked on each ticket (or evenly, or the other options under Setup).

## One-time setup (about 20 minutes)

### 1. Database (Supabase, free)
1. Go to supabase.com, sign up, and click **New project**. Pick any name and a strong database password, and the region closest to you.
2. When it's ready, open **SQL Editor → New query**, paste everything from `supabase/schema.sql`, and press **Run**. You should see "Success". Then do the same with `supabase/002_project_types.sql`, `supabase/003_project_money_rules.sql`, `supabase/004_companies.sql`, `supabase/005_payment_access.sql`, `supabase/006_project_crews.sql` and `supabase/007_hourly_pay.sql`, in that order.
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
2. Crew members join with an invite link from **Setup → Company** (after update 4), or before update 4 they create accounts and you tick **Approved** under **Setup → People with access**.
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

## Company accounts and subscriptions (update 4)

After `supabase/004_companies.sql` is run, the app is multi-company:
- **Everything already in the database becomes the first company**, on a free ("comped") plan. Rename it under **Setup → Company**.
- **Starting a new company:** anyone who opens the app without an invite link and creates an account starts their own company (14-day free trial) as its office account, with its own crew, prices, projects and tickets. Companies never see each other's data.
- **Adding people:** **Setup → Company → New crew invite link**, then text or email the link. Whoever opens it and creates an account joins your company as crew, already approved. Office invite links work for one person for 7 days. Turn a link off any time.
- **When the trial or subscription ends**, people can still sign in, see and print everything, and download CSVs, but new tickets can't be saved until the office subscribes again.

### Turning on payments (Stripe)
1. Create a Stripe account at stripe.com. Stay in **Test mode** until everything works.
2. **Product catalog → Add product**, e.g. "LineworX monthly", with a recurring monthly price. Copy the price ID (`price_…`).
3. **Developers → API keys**: copy the **Secret key** (`sk_test_…`). Never put it in `config.js` or anywhere in this repo.
4. In Supabase, **Edge Functions → Deploy a new function → Via editor**, create three functions with these exact names and paste in each file:
   - `create-checkout` ← `supabase/functions/create-checkout/index.ts`
   - `billing-portal` ← `supabase/functions/billing-portal/index.ts`
   - `stripe-webhook` ← `supabase/functions/stripe-webhook/index.ts` — then open its **Details** and turn **Verify JWT** off (Stripe can't sign in).
5. In Stripe, **Developers → Webhooks → Add endpoint**: URL `https://<your-project>.supabase.co/functions/v1/stripe-webhook`, events `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`. Copy its **Signing secret** (`whsec_…`).
6. In Supabase, **Edge Functions → Secrets**, add `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID` and `STRIPE_WEBHOOK_SECRET`.
7. In Stripe, **Settings → Billing → Customer portal**, turn it on (lets customers change card, see invoices and cancel).
8. Test: make a new company with a second email, press **Setup → Subscribe**, and pay with card `4242 4242 4242 4242`. The plan should change to "Subscribed" within a few seconds.
9. When it works, switch Stripe to Live mode and repeat steps 2, 3, 5 and 6 with the live keys.

### On a desktop
Open the app link in Chrome or Edge on the office computer and click the **Install** icon in the address bar. It gets its own window and desktop icon, the same as on phones.

## Which crews see which projects (update 6)
Under **Setup → Projects**, the **Crews who can use it** column lists your crew logins. Tick the crews for a project and save. Leave all unticked and every crew can use it. Crews only ever see projects open to them in the Project # list, can only save tickets for a listed project, and only see tickets they created themselves. The office sees everything.

## Hourly pay (update 7)
Each project (or project type) has **Crew paid by**: *Production %* (the crew pool, as before) or *Hourly*. Set hourly rates per person in **Setup → Crew list** (only the office can see them). On an hourly project, the ticket's Who worked list asks for each person's hours, and Pay = hours × rate. The $/day deduction applies only to production-% tickets. Company = billed − retainer − crew pay.

**Hours for print work (update 11, `supabase/011_print_hours.sql`, run after 010):** when a crew enters footage on a print of an hourly project, that day needs hours too. The print shows a reminder, and leaving it asks if they are done for the day. Once the day is over (4 in the morning Eastern) that login can't use anything in LineworX or Prints until the hours are saved. This also holds with no signal. Hours from anyone on the same crew count, and the office is never stopped. A week that has locked is not asked for, because crews can't add to it; the office fills it in. The rules are in `hours.js`, used by both parts of the app; after changing it, build `prints-src/` again.

## Import a rate sheet
The office **Import** tab reads a customer's price list (Excel .xlsx, CSV, or a PDF with real text, not a scan), finds each code, description, unit and pay rate, and shows them in a table to check and fix before saving. Save them as a new project type, or into an existing one (optionally updating prices for codes it already has). Libraries: `vendor/read-excel-file.min.js` (MIT) and `vendor/pdfjs/` (pdf.js, Apache-2.0), loaded only when the Import tab is used.

## Prints, locked weeks and office-made logins (updates 8 to 10)
Run `supabase/008_prices_office_only.sql`, `009_prints.sql` and `010_week_lock.sql` in that order, after the new app files are online. Then make an Edge Function named `crew-logins` from `supabase/functions/crew-logins/index.ts`.

- **Prints** is the print reading and redlining section. It uses the same sign-in and the same projects. The office adds a project's PDF there; crews who can use the project can open it.
- **Print work goes on tickets by itself.** When the office opens Billing, Pay or List, finished cable and terminals are added to that crew's ticket for that day and project, or to a new ticket if there is none. They are priced from the project's type, so that type needs the FP codes (Import reads them from the billing template).
- **Prices are office only.** The database never sends prices, money rules or pay to a crew login.
- **$ off per day** is each project's own amount, taken once a day per project. Crews on the same project that day share it. A crew that works two projects in a day is charged half of each if they billed the same on both, or in proportion to what they billed.
- **Weeks lock** when they end (midnight Eastern). The office can press **Unlock to fix a mistake** under Billing or Pay; it locks again after 24 hours or with **Lock again now**. The week keeps the money rules it ended with unless the office picks **Use today's pay rules for this week**.
- **Corrections on a print** for a locked week bill as a difference in the current week. Made while that week is unlocked, they bill in that week.
- **Deleting a print** (office only) is under Prints, next to each print. Its pins, markups and footage go with it, and the footage comes off open weeks' tickets. A print with work in a locked week can't be deleted until that week is unlocked.
- **Uploading a completed redline:** *Add print or redline (PDF)* recognizes footage callouts, either Bluebeam comments or a redlined PDF downloaded from Prints. It lists each cable and terminal it read and what it couldn't, the office fills in the crew, date and Primary/Secondary, and Save enters it on the print, which bills it. Uploading the same redline again updates that print instead of billing twice. Handwritten or flattened scans aren't read; they are added as plain prints. The reader is `prints-src/src/lib/readRedline.ts`.
- **Logins:** Setup, People with access, Add a person or crew. Usernames work without an email address.

The source of the Prints section is `prints-src/`. After changing it, run `npm ci && npm run build` there; it writes `prints/`, which is what the site serves. Never edit `prints/` by hand.
