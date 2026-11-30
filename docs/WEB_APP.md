# Upload website: title agents drop a tract, the PC reads it, everyone sees the results

```
 title agent (browser)               Supabase                               PC with the API key
 ---------------------               --------                               -------------------
 sign in (email link / Microsoft) -> Auth
 create package, drop the folder  -> Storage tracts/<tract>/originals/...
                                     packages + package_files rows
 Submit                           -> packages.status = queued
                                                                     <-  titlepilot worker claims it
                                                                         downloads, indexes files + page text
 progress bar (live)              <- packages.progress_*            <-  each document's reading indexed as read
 report, review workbook, flags,  <- runs, documents, parties,      <-  run finished: flags, reports uploaded
 documents, search                   flags, pages
```

The website never sees the API key or the Supabase secret key. It runs with the publishable key, and
row-level security decides what each person can see and do. The program's worker on the PC does all the
reading, exactly as `titlepilot run` does, and writes the results back.

## 1. Supabase (once)

1. Create a project at supabase.com (free tier is fine for the pilot; the Pro plan raises the 50 MB per-file
   upload limit and keeps the project from pausing after a week idle).
2. **SQL Editor**: run all of `supabase/schema.sql`, then all of `supabase/portal.sql`. Both are safe to run again.
3. **Authentication > Sign In / Providers**: keep Email on. Turn **off** "Allow new users to sign up"; people are
   added by invitation (step 5), so nobody can make their own account.
4. **Authentication > URL Configuration**: Site URL = the website's address (e.g. `https://titles.vercel.app`);
   add `http://localhost:3000/**` to Redirect URLs for testing on a PC.
5. **Authentication > Users > Invite user** for each title agent and reviewer. Everyone starts as an **agent**
   (sees only their own packages). Make reviewers landmen or admins in SQL Editor:
   `update public.profiles set role = 'landman' where email = 'name@segland.com';`
6. Optional, company Microsoft sign-in: **Authentication > Providers > Azure**, with an app registration in the
   company's Entra ID; then set `NEXT_PUBLIC_MICROSOFT_LOGIN=1` on the website.

## 2. The website (Vercel)

1. vercel.com > Add New Project > import this GitHub repo; **Root Directory: `web`**.
2. Environment variables (from Supabase > Project Settings > API Keys; see `web/.env.example`):
   `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (the publishable or legacy anon key,
   never the secret key).
3. Deploy. Put the Vercel address in Supabase's Site URL (step 1.4).

To try it on the PC first: `cd web`, copy `.env.example` to `.env.local` and fill it in, `npm install`,
`npm run dev`, open http://localhost:3000.

Pages:

| Page | What it does |
|---|---|
| Packages | your packages (landmen and admins: everyone's), status and progress |
| Upload a tract | tract ID, county, acreage, legal description, notes; drop the tract folder (subfolders kept; a dropped top folder's name fills the tract ID); uploads 3 files at a time, retry on failure, then submits |
| Package | live progress while it is read; problems if it was sent back; add or replace files and submit again; title report and review workbook downloads; flags (landmen and admins mark them confirmed, dismissed or fixed); every document on the tract, each opening its scan |
| Search | owner or party (fuzzy), page text, what was read (types, legal descriptions, fields), recording reference |

## 3. The worker on the PC

`.env` on the PC already has `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (secret key) and the API key (see
docs/SUPABASE_SETUP.md). Then:

```
git pull
pip install -e .
titlepilot worker
```

It checks every 30 seconds for submitted packages and runs them one at a time, printing the same lines as
`titlepilot run`. Leave the window open (or run it at logon with Task Scheduler). Options: `--once` (run what's
waiting, then stop), `--poll 10`, `--name "Rob PC"`, `--mock` (no API calls, for testing), `--no-notify`,
`--no-transcribe` (page text from the PDF text layer only), `--transcribe-model <model id>`.

For each package it:

1. downloads the files into `work\packages\<package>\<tract>\`, with a `tracts.csv` from the acreage, county
   and legal description typed on the website (a `tracts.csv` in the agent's own folder still wins);
2. indexes the files at once, with the text of every PDF page that has a text layer, so they are searchable
   before they are read;
3. runs the tract, saving each document's reading and the full text of every page to Supabase as soon as it
   is read, and moving the progress bar (page text: see below);
4. indexes the finished run (readings, parties, flags, title report, review workbook) and marks it done.

A package the program won't run (no documents, a document list that doesn't match, folder name not matching
the intake form) goes back to the agent as **Sent back** with the problems listed. Anything else that goes wrong
shows as **Failed** with the error, and the worker carries on with the next package. If the PC stops mid-run,
the package is picked up again after 30 minutes (at most 3 tries).

## What's indexed

| Where | What | Searched by |
|---|---|---|
| documents | every file: path, fingerprint, kind, recording reference, type, dates, parties, legal, all fields read | `search_documents`, `tract_documents`, `find_instrument` |
| parties | grantors and grantees with capacity, marital status, share | `search_owner` (fuzzy) |
| pages / page_text | full text of every page of every instrument | `search_pages` (with highlighted snippets) |
| flags | each flag, with its review status | package page |

## Page text: written once, read by anything

While the worker reads each instrument it also writes out the text of every page, so no other tool (such as a
separate document-search database) has to OCR the same scans again:

- If the PDF has a usable text layer on that page (born-digital, or already OCR'd by the county), that text is
  used as is (`source` = `text layer`, no cost).
- Otherwise the model transcribes the page image the program already rendered for reading (`source` =
  `model:<model id>`): exact wording, line breaks, handwriting, stamps and recording marks, `[illegible]`,
  `[signature]`, `[seal]`.
- Each transcription is kept in `runs.sqlite` by the file's fingerprint (sha256) and page, so a re-run or a
  re-uploaded package never pays for the same page twice.
- It goes to Supabase as soon as the document is read.

The model defaults to the reading model (`TITLEPILOT_MODEL`, Sonnet 5.5). Set `TITLEPILOT_TRANSCRIBE_MODEL` in
`.env` (or `--transcribe-model`) to use another one for transcription only. Rough cost per page that needs
transcribing (about 2,000 input tokens for the image and 500-900 output tokens): Sonnet 5.5 about 1 cent,
Haiku 5.5 about 0.06 cents. A 436-page tract with no text layer is then about $5 or about $0.30 on top of the
reading.

To choose, `titlepilot compare-transcribe <tract folder>` tries both models on 40 of the tract's scanned pages
and writes the texts side by side with the cost of each (`--models`, `--pages`).

`titlepilot run --transcribe` does the same on the PC without the website; `titlepilot index --pages` then
sends it to Supabase.

**For other tools: read the `page_text` view** (in Supabase, created by `supabase/portal.sql`). One row per page:

| Column | Meaning |
|---|---|
| tract_id | tract the file was uploaded with |
| file_name, storage_path | the file, and where it is in the `title-packages` bucket |
| sha256 | fingerprint of the file; the same scan on another tract has the same value |
| instrument_id, instrument_type | recording reference and type, as read |
| page_no | page number in the file, from 1 |
| text | the page's full text |
| source | `text layer` or `model:<model id>` |
| complete | true when every page of the file has text (the run transcribed whatever the PDF lacked) |
| created_at, document_id | when it was written; the row in `documents` |

Before OCR'ing a file, look it up by fingerprint:

```sql
select page_no, text, source from page_text
where sha256 = '<sha256 of the file>' and complete
order by page_no;
```

A tool with the service key reads it over the REST API as
`GET /rest/v1/page_text?sha256=eq.<sha256>&complete=is.true&order=page_no`; a signed-in user's key can read it
too. Runsheets, tax printouts and other non-instrument files get text-layer page text only for now.

## Checking the access rules

`tests/sql/portal_check.sql` checks on a plain Postgres that agents can only upload into their own open
packages, can't see other agents' packages, can't change status themselves or take jobs, and that two workers
never get the same package. `pytest` runs it when `TITLEPILOT_TEST_PG` names a database to use, e.g.
`TITLEPILOT_TEST_PG=postgresql://postgres@localhost/tp_test` (the database is wiped).
