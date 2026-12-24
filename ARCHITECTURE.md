# CogNote Architecture

Project layout, database shape, and API surface. For setup and deploy, see [README.md](README.md). For contributing, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Tech stack

| Layer | Technology |
|-------|-----------|
| Framework | [Next.js 16](https://nextjs.org/) (App Router, Turbopack) |
| Language | TypeScript |
| Styling | Tailwind CSS 4 |
| Music Notation | VexFlow 5 (quizzes); OpenSheetMusicDisplay (MusicXML); browser PDF viewer (scores) |
| Charts | Recharts |
| Calendar | [ics](https://www.npmjs.com/package/ics) (.ics files + subscribable feeds) |
| Email | Provider interface — [Resend](https://resend.com) in production, SMTP/Mailpit locally, no-op when unset |
| Database | [Supabase](https://supabase.com/) (PostgreSQL + Auth + Row Level Security) |
| Hosting | Vercel (recommended) |

## Project structure

```
cognote/
├── app/
│   ├── (teacher)/              # Teacher pages (auth required)
│   │   ├── dashboard/
│   │   ├── students/           # List + [id] detail (skills, progress, archive)
│   │   ├── families/
│   │   ├── schedule/
│   │   ├── studio/             # Studio identity, make-up policy, rates, streaks
│   │   ├── account/            # Profile (name + photo), timezone, notifications, AI, import/export (+ hosted plan when COGNOTE_DEPLOYMENT=hosted)
│   │   ├── billing/            # Invoices + Payment settings (BYO Stripe)
│   │   ├── events/
│   │   ├── music/              # Sheet music library
│   │   └── lessons/
│   ├── (student)/
│   │   └── practice/[token]/   # Quiz, free practice, flashcards
│   ├── portal/[token]/         # No-login family portal
│   ├── join/[token]/           # Public new-family intake form (single-use link)
│   ├── api/                    # See API routes below
│   ├── hosting/                # Self-host vs hosted Free / Pro
│   ├── login/
│   ├── try/                    # Public demo lesson (no DB seed required)
│   └── page.tsx                # Landing page
├── components/
│   ├── music/                  # VexFlow, quiz engine, flashcards, library UI
│   ├── teacher/                # Dashboard, schedule, settings, skills, …
│   ├── auth/                   # Login form
│   └── ui/
├── lib/
│   ├── supabase/               # Client, server, middleware, types
│   ├── server/                 # Scheduling, entitlements, SMTP, skills, …
│   ├── hosted-billing/         # Platform Stripe for CogNote Hosted Pro
│   ├── entitlements.ts         # Hosted vs self-host soft limits
│   ├── email.ts / billing.ts / payments.ts / schedule.ts / …
│   └── srs.ts                  # SM-2 spaced repetition
├── public/symbols/             # Bravura SVG glyphs
├── scripts/                    # e.g. extract-bravura-glyphs.js
├── e2e/                        # Playwright smoke (local seeded stack)
├── playwright.config.ts
├── supabase/
│   ├── migrations/
│   ├── seed.sql                # Local test data only
│   └── clear-data.sql          # Wipe students & plans (teachers kept)
└── notes/                      # Design docs (e.g. spaced-repetition.md)
```

## Database schema

```
teachers
  ├── hosted_plan / trial_ends_at / gifted_until / stripe_*   (hosted CogNote sub; ignored unless COGNOTE_DEPLOYMENT=hosted)
  ├── avatar_url                   (public Storage URL; avatars bucket)
  ├── studio_policies              (timezone, cancellation, make-ups, billing, BYO Stripe, AI, streaks, …)
  ├── calendar_token               (revocable token for the read-only teacher .ics feed)
  ├── guardians (families)         (name, email, revocable portal_token)
  ├── family_intake_invites        (single-use /join/[token] link → creates a family + students)
  ├── students                     (guardian_id FK; archived_at for free-tier counting)
  │     ├── lesson_slots           (recurring weekly schedule, local time + IANA tz)
  │     │     └── lessons          (materialized occurrences)
  │     │           ├── attendance     (attended | teacher_cancel | student_cancel | no_show)
  │     │           │     └── makeup FK ← make-up lessons link to the cancellation
  │     │           └── lesson_notes
  │     └── skill_assessments
  ├── skill_dimensions
  ├── plans / student_plans
  │     ├── practice_sessions → note_attempts
  │     └── flashcard_progress
  ├── invoices / invoice_items / payments
  │     └── credit_packages     (prepaid lesson credits, sold through an invoice)
  │           └── credit_redemptions  (ledger: lesson paid by a credit, never also invoiced)
  ├── rate_changes            (append-only log of every rate change and the date it starts, written by triggers)
  ├── music_library_items / sheet_music_assignments
  ├── studio_closures         (days off; weekly lessons are not created on them)
  ├── reschedule_requests     (a family asked to move a lesson; open until moved or declined)
  ├── practice_logs           (minutes a family logged for a student)
  ├── studio_documents        (teacher files: policies, contracts, syllabi; shared_with_families → portal)
  └── events / event_students / event_rsvps
        (send_reminder + reminder_sent_at for day-before emails)

waitlist                           (beta signups)
error_reports                      (app errors, one row each with a count; service role only)
```

All teacher data is protected by **Row Level Security** — a teacher only sees their own rows. Student practice and the family portal use unguessable token links (no login); portal tokens are revocable. Students never see billing or family PII beyond what the portal shows parents.

Migrations live in `supabase/migrations/`.

- **Local:** `npx supabase db reset` reapplies all migrations and seed. If you see “Could not find column X in the schema cache”, reset with Docker/`supabase start` running.
- **Remote:** `npx supabase db push`, or the GitHub Action on `main` when migrations change.

## API routes

### Teacher-side (authenticated)

| Method | Route | Purpose |
|--------|-------|---------|
| GET/POST | `/api/students` | List / create students |
| PUT/DELETE | `/api/students/[id]` | Update (incl. archive) / remove student |
| GET | `/api/students/[id]/analytics` | Student analytics |
| POST | `/api/students/[id]/skills` | Record skill ratings |
| GET/POST | `/api/guardians` | List / create families |
| PUT/DELETE | `/api/guardians/[id]` | Update / remove family |
| POST | `/api/guardians/[id]/rotate-token` | Revoke + reissue portal link |
| GET/POST | `/api/intake-invites` | List open / create a single-use family intake link |
| DELETE | `/api/intake-invites/[id]` | Cancel an unused intake link |
| POST | `/api/teacher/calendar-token` | Rotate the teacher calendar feed link |
| GET/POST | `/api/lessons` | List / create lesson plans |
| PUT/DELETE | `/api/lessons/[id]` | Update / remove plan |
| POST | `/api/lessons/[id]/assign` | Assign plan; email or share URL |
| POST | `/api/schedule/slots` | Create recurring slot |
| PUT/DELETE | `/api/schedule/slots/[id]` | Update / end slot |
| POST | `/api/schedule/lessons` | Ad-hoc or make-up lesson |
| PUT/DELETE | `/api/schedule/lessons/[id]` | Move / update / remove occurrence |
| PUT | `/api/schedule/lessons/[id]/attendance` | Mark attendance |
| PUT | `/api/schedule/lessons/[id]/note` | Save note (optional email) |
| GET/PUT | `/api/settings/policy` | Studio policy |
| POST | `/api/settings/closures` | Add a closure and clear its untouched weekly lessons |
| DELETE | `/api/settings/closures/[id]` | Remove a closure; its lessons come back |
| DELETE | `/api/schedule/move-requests/[id]` | Decline a family's request to move a lesson |
| DELETE | `/api/account` | Permanently delete the account (password required) |
| GET/POST | `/api/skills/dimensions` | List / create skill dimensions |
| PUT/DELETE | `/api/skills/dimensions/[id]` | Rename / delete dimension |
| GET | `/api/dashboard/summary` | Dashboard metrics |
| POST | `/api/billing/rate-impact` | Past lessons a rate change would reprice if backdated (saves nothing) |
| POST | `/api/billing/credit-packages` | Sell prepaid lesson credits (creates a draft invoice) |
| PATCH | `/api/billing/credit-packages/[id]` | Change a package's expiry date |
| DELETE | `/api/billing/credit-redemptions/[id]` | Return a used credit to its package |
| POST | `/api/hosted-billing/checkout` | CogNote Hosted Pro Checkout (platform Stripe) |
| POST | `/api/hosted-billing/portal` | Stripe Customer Portal (cancel / payment method) |
| POST | `/api/hosted-billing/webhook` | Platform subscription webhooks |

**Schedule overlaps.** Slot, one-off, make-up and move writes share one rule (`lib/schedule-overlap.ts`): with `conflictPolicy: "block"` the route returns 409 with the overlapping lessons and events instead of saving; the UI then asks "schedule anyway?" and resends with `"warn"` (the default for API callers). Cancelled lessons free their time. Overlaps are never a database constraint, and a check only covers the time being written now (a slot edit only reports overlaps it adds), so lessons that already overlap stay valid and are never re-prompted for unrelated edits.

### Student & family (token-based, no auth)

| Method | Route | Purpose |
|--------|-------|---------|
| GET | `/api/practice/[token]` | Resolve token → student + plan |
| POST | `/api/practice/[token]/session` | Start session |
| POST | `/api/practice/[token]/session/[id]/attempt` | Record attempt |
| PUT | `/api/practice/[token]/session/[id]/complete` | Complete session |
| GET/PUT | `/api/practice/[token]/flashcards` | Flashcard state |
| GET | `/api/portal/[token]/calendar` | Family .ics feed |
| POST | `/api/portal/[token]/lessons/[id]/move-request` | Ask to move a lesson |
| POST | `/api/portal/[token]/practice-log` | Log practice |
| DELETE | `/api/portal/[token]/practice-log/[id]` | Remove a logged entry |
| POST | `/api/errors` | Browser error report (rate-limited, scrubbed) |
| POST | `/api/join/[token]` | Family intake form submit → family + students (beyond the hosted free cap, added archived), welcome email, portal token |
| GET | `/api/feeds/[token]/calendar` | Teacher .ics feed (lessons + studio events) |

### Cron (Bearer `CRON_SECRET`)

| Method | Route | Purpose |
|--------|-------|---------|
| GET/POST | `/api/cron/event-reminders` | Daily (~14:00 UTC): day-before event reminder emails |
| GET/POST | `/api/cron/lesson-reminders` | Daily (~14:30 UTC): tomorrow's lessons, for studios that turned it on |

Lessons bill at the rates in effect on their own date (`lib/rate-history.ts`). To date a rate change, set `rates_effective_from` in the same `UPDATE` on `students` or `studio_policies`; a trigger logs it to `rate_changes` and clears the column. Unset means today.

Lesson tuition Stripe (BYO per teacher) uses `/api/webhooks/stripe/[teacherId]` — separate from platform hosted billing.

## Error monitoring

`instrumentation.ts` reports uncaught server errors, and the error pages and `components/ErrorListener.tsx` report browser errors to `/api/errors`. `lib/error-report.ts` removes emails, ids, query strings and link tokens before anything is stored. `record_error` counts each distinct error in `error_reports`; with `ERROR_ALERT_EMAIL` set, the first occurrence is emailed, then at most one a day per error and five an hour overall. Rows unseen for 30 days are dropped.

## Deployment modes

| `COGNOTE_DEPLOYMENT` | Behavior |
|----------------------|----------|
| unset / `self_hosted` | Full product; no CogNote soft limits or Account hosting panel. Landing page hides “Hosting options”. |
| `hosted` | Soft limits on free plan; `/hosting` + Account hosting UI; optional platform Stripe |

`NEXT_PUBLIC_BETA_ONLY` + `BETA_ACCESS_CODE` are independent of deployment: beta UI/API vs soft limits / hosting marketing. Never put the access code in `NEXT_PUBLIC_*`.

### Self-hosting topology

`docker-compose.example.yml` runs a trimmed Supabase stack alongside the app: Postgres, GoTrue (Auth), PostgREST, Storage API and an nginx gateway that fronts `/auth/v1`, `/rest/v1` and `/storage/v1` (supabase-js uses one base URL, so those paths must share an origin). Studio, Realtime, Edge Functions, Analytics, Supavisor and imgproxy are omitted — the app uses none of them. `supabase_migrations.schema_migrations` (the same ledger `supabase db push` keeps) records applied files; the `migrate` service is idempotent, so the stack upgrades with `up -d --build`. A `cron` profile replaces Vercel Cron for `/api/cron/event-reminders`.

## Spaced repetition

Flashcards use SM-2 (same algorithm as Anki). Kid-facing ratings and interval rules: [notes/spaced-repetition.md](notes/spaced-repetition.md).
