# <img src="mark.svg" alt="" height="30"> guru

Ask guru a question and it answers with exact quotations from 127 classic books of
philosophy and scripture, each cited to its page, or to its chapter when the edition has no page numbers. The model never types a quote.
It picks sentences by id, the app copies their wording from the book, and anything that fails
that check is removed before you see it. When the shelf has nothing on your question, it says
so instead of making something up.

![The guru landing page with an example answer](assets/screenshot-desktop.png)

<img src="assets/screenshot-mobile.png" alt="The same page on a phone" width="300">

**The reading room is open at [guru.alanj.dev](https://guru.alanj.dev).** Search the starter
shelf, 127 public-domain books, as much as you like and with no model in the loop. Five
composed answers come with the visit, which is enough to ask something the shelf covers,
something it covers badly, and something it does not cover at all. The last one is the
interesting one.

The shelf runs from scripture through to the writers who left scripture behind: the Tao Te
Ching, the Gita, the Dhammapada and the Analects alongside Emerson, Thoreau, Whitman and
Margaret Fuller; the Stoics and Plotinus alongside Schopenhauer, Nietzsche and Pascal;
Underhill and Maeterlinck studying mysticism rather than preaching it; the whole New Thought
line from Trine and Troward to Atkinson and Allen; Muir and Burroughs and Richard Jefferies
finding it outdoors; Okakura, Nitobe and Hearn on the Japanese inner life; Tagore, Bucke,
Austin and Spinoza on nature and universal consciousness. Every id is
resolved against Gutenberg rather than recalled.

See [CONFIGURATION.md](CONFIGURATION.md) to run another library on the same engine.
[RETRIEVAL.md](RETRIEVAL.md) records the current local search measurements.
[SPEC.md](SPEC.md) contains historical design notes and measurements.

## How it refuses to misquote

The model is never allowed to type a quotation. It cites a sentence id and the exact wording
is spliced in from the source, so a misquote is not expressible rather than merely detected.
The renderer builds each quotation and its citation from the selected source record.
The model's own prose is kept only where it rests on a sentence id, and the quotation that
id names is spliced in beside it. A claim whose ids do not resolve is dropped with them. The
synopsis above the answer is the model's summary, set apart in the page's own voice so it can
never pass for a book. An explicit refusal produces a fixed message.

The tests verify this contract against stub model responses. Historical model scores in
SPEC.md predate the current renderer and must be remeasured before comparing answer quality.
Quotation fidelity does not establish whether a passage answers the question.

Retrieval refuses too. If the reranker judges that nothing on the shelf bears on the question,
the answer is one sentence saying so, with no citations under it.

## Run it

Node 24+ and Python 3, for the ingest sidecar.

```sh
npm install
python -m venv .venv && .venv/bin/pip install -r ingest/requirements.txt
cp .env.example .env                    # then add a model API key

npm test                                # no API key needed, downloads the search model once (440 MB)

node src/cli.ts starter --limit 5       # five books, ~3 minutes after that
node src/cli.ts ask "what is the self?"
node src/cli.ts find "quieting a restless mind"
node src/cli.ts books                  # IDs in the current library
node src/cli.ts find --book 1 "what is the self?"
```

Drop `--limit` for the whole starter library. That is 127 books and **hours** of CPU, because
every chunk is embedded locally, so it is worth knowing before you start it rather than after.
The first five books are already four traditions, which is enough to see whether the
cross-tradition answers are what you want.

`node src/cli.ts add "Author - Title.pdf"` adds your own books. The `Author - Title` filename
is used in preference to the file's own metadata, because a catalogue record makes a poor
citation. `GURU_DB` picks the database, default `data/library.db`.

Any OpenAI-compatible endpoint works, or Anthropic directly. Set a base URL and the protocol
is inferred. Embedding is local, so ingest and search cost nothing and run offline; only
query expansion, reranking and the answer itself call a model.

## Web

```sh
GURU_DB=data/starter.db node src/cli.ts starter   # once, build the template
npm run serve                                     # http://localhost:8080
npm run worker                                    # separate process, drains the ingest queue
```

Choose a book with Search in to limit Find or Ask to that source. All books searches the
whole shelf. Duplicate titles show a filename and book ID so you can choose the intended copy.

Uploads are PUT with the file as the raw body (no multipart), capped while streaming, and
restricted to `.pdf` and `.epub`. The server only writes the file and records a job; parsing
and embedding happen in the worker, because a book is minutes of CPU and PDF parsers are an
RCE surface worth keeping in another process. Re-uploading a book replaces it rather than
shelving a second copy.

Each reader gets their own SQLite file under `data/users/`, cloned from the starter template
the first time they appear. Isolation is by filesystem, not by `WHERE` clause.

### Sign-in

Sign-in is Clerk. Without `CLERK_SECRET_KEY` the server runs unauthenticated and every request
resolves to one local user (`GURU_USER`, default `demo`), which is fine for development and
refuses to boot under `NODE_ENV=production`. To turn auth on:

```sh
CLERK_SECRET_KEY=sk_...        # Clerk dashboard, API keys
CLERK_PUBLISHABLE_KEY=pk_...
GURU_ORIGINS=https://example.com  # origins allowed to present a session token
```

For a handful of people who know each other, a password each is enough and Clerk is more than
you need. `GURU_SINGLE_USER` runs without it, and `GURU_BASIC_AUTH` takes a comma-separated
list of `user:password`:

```sh
GURU_SINGLE_USER=reader
GURU_BASIC_AUTH=ada:replace-with-a-long-password,lin:use-a-different-long-password
```

The username that matches is the reader's id, so each one gets `data/users/<username>.db`.
Renaming a username hands that person a fresh library and leaves their books under the old
name. Usernames must be `[A-Za-z0-9_-]`, since they become filenames, and the app refuses to
start if one is not.

`GURU_LIBRARIAN` names who may add books and download the whole library, comma-separated.
Unset means everyone, which is right for a one-person deployment. Everyone else can still ask
questions, and still export their own data, which is their ask history rather than the corpus.

## Deploy

`docker-compose.yml` builds one image and runs it twice, as `serve` and as `worker`. They
share a volume because the worker writes into the reader's database. On first boot the
entrypoint builds the starter library once onto the volume, hours of CPU at 127 books, and it
is rebuilt when the book list or the extractor changes. Only the first build blocks: a rebuild
runs in the background and the old shelf keeps answering until it is ready.

Set `GURU_URL` to the public URL, and the model provider variables from `.env.example`.

The image runs as `node` (UID/GID 1000). Before upgrading an existing root-owned data
volume, take a verified backup and stop both roles. Migrate its ownership once, then
start the new image. Fresh named volumes get the image's ownership automatically.

```sh
docker compose stop guru worker
docker compose run --rm --no-deps --user 0:0 --entrypoint sh guru -c 'chown -R node:node /app/data'
docker compose up -d --build guru worker
```

Bind mounts need the same UID/GID ownership. Keep the source and dependencies root-owned.

### Backups

A reader's whole library is one SQLite file, so a backup is a snapshot of that file, and
`deploy/backup.sh` takes one of every database on the volume nightly.

It uses `VACUUM INTO` rather than copying the file. These databases run in WAL mode, so the
`.db` on its own is missing whatever is still in its `-wal` sidecar, and a plain copy of a live
one restores as a library with books quietly absent. It also runs inside the serving container
rather than a throwaway one with the volume mounted read-only, because a WAL database has to
touch its `-shm` file even to be read and a read-only mount fails before it reads a byte.

```sh
install -m755 deploy/backup.sh        /home/deploy/backup-guru.sh
install -m755 deploy/backup-verify.sh /home/deploy/backup-verify-guru.sh
install -m644 deploy/snapshot.cjs deploy/verify-snapshot.cjs /home/deploy/
(crontab -l 2>/dev/null; echo '30 2 * * * /home/deploy/backup-guru.sh >> /home/deploy/backups/guru-backup.log 2>&1') | crontab -
```

`deploy/backup-verify.sh` restores the newest archive into a throwaway directory, runs SQLite's
integrity check on every database and reads a chunk of text back out. Run it monthly. A backup
nobody has restored is a file, not a backup. Set `GURU_ALERT` in `~/.guru-backup.env` to a
command that takes one message, and a failed check will run it.

`deploy/watch.sh` uses the same command to report an outage of the site or of the model provider,
once when it starts and once when it ends. Its header has the install steps. The provider check
reads the account and the model list, so it costs nothing.

**A local snapshot is half a backup.** It covers the losses that actually happen, someone types
DELETE into the delete box, a deploy goes wrong, a file is corrupted. It does not cover the disk
going away, because it is on that disk. Set `GURU_BACKUP_REMOTE` to an `rclone` remote and the
same script copies off-site as well; without one it says so on every run rather than letting the
gap go quiet.

## Eval

Retrieval and answering are scored separately, because a cheap answer model otherwise looks
bad for the search stage's reasons.

```sh
GURU_DB=data/eval.db node src/cli.ts starter   # once, to build the eval corpus
node eval/run.ts                               # hybrid search only, offline and free
node eval/compare.ts --output /tmp/retrieval.json # paired local search comparison
node eval/run.ts --hyde --rerank               # the full stack
node eval/answers.ts --cache data/answer-cases.json --limit 30
```

`eval/run.ts` scores whether the right passage reaches the top 5. `eval/answers.ts` scores
whether a rendered quotation contains the case's expected source span. Neither score proves
that the answer supports the reader's intended claim. The answer evaluation freezes retrieved
passages so models can be compared against the same input. The paired retrieval check records
excluded cases and the corpus identity. Model-based runs can incur provider charges.

Subsets are not interchangeable. The eval's `--limit` strides through the case file rather than
taking a prefix, because the file is ordered by book and a prefix is one author's cases. Two
different limits therefore select two different subsets, and runs that used different ones are
not comparable, however similar the numbers look. (`starter --limit` is the plain meaning: the
first N books.)

## Licence

ISC. See [LICENSE](LICENSE).

Built by [Alan De Vaney](https://alanj.dev). The engine is library-agnostic.
Swap in your own texts and nothing else changes.

### Reading sources

Citations carry a book revision and chunk identity. Replacing a source invalidates
older links, including saved answers. Open a fresh result to read the new edition.

The source reader uses the stored original PDF. It requests byte ranges and renders
one page at a time in a local PDF.js worker. It supports selectable text, page jumps,
zoom and rotation. PDF contents load when opened. Page bookmarks and passage
bookmarks stay in this browser. EPUB sources have text navigation without a PDF.

Book titles on the shelf open a passage browser. The source picker supports title
and author search. Choose up to four books for an explicit comparison. Each gets a
separate retrieval pass. The answer flags books from which no quote was selected.
This can cost more than an unrestricted Ask.

Optional `bookDetails` entries in the deployment profile provide `tradition` and
`edition` filters. Entries match `title` and `author` exactly. Add `source` to select
a specific filename when multiple editions share those fields. Missing tags do not
exclude a book from the library.

### Personal history

Signed-in readers can open `/privacy` even on a fixed shelf. Export question history,
turn future question logging off, or clear the server log and this browser's answer
history. Books and bookmarks stay. Usage counts and dates still enforce the Ask allowance, even after library deletion.
Other browsers retain their local history. Existing backups retain their snapshots
until the configured retention expires.

### Verify original files

PDF ingestion reports pages with little or no extractable text and records the
report with the book. A warning means search coverage needs review. It does not
prove a page is damaged. OCR is not applied to source quotations.

For a legacy library without stored PDFs, first check the originals against every
stored passage at its cited pages. The report lists exclusions individually.

```sh
.venv/bin/python ingest/verify_source.py data/library.db --files data/originals --manifest starter/library.json --output data/source-report.json
node src/attach-sources.ts --plan data/source-report.json --database data/library.db
```

The second command validates the report without writing. After a backup and a review,
add `--apply` to attach verified files. It checks file hashes and stored text again.
It leaves text, chunk IDs and search indexes intact. Source revisions change.
Use `--files DIRECTORY` when the originals have moved since verification.

### Complete Ask evaluation

`npm run eval:pipeline` is a dry run by default. It lists the corpus eligibility
and exclusions before any model request. Supported questions stay in the scored
denominator when retrieval misses. Use `--unsupported FILE` for refusal cases
belonging to the deployment's library.

An actual run requires `--run`, an output path and current model prices per million
tokens. `--budget` must cover the printed planning estimate. This is a conservative
estimate with a retry allowance, not a provider billing limit. Use isolated data.

The report separates exact source wording from citation metadata. It also records
whether the expected passage was quoted. Claim support and omitted caveats remain
explicit human review fields. Exact quotations alone do not prove a useful answer.
Errors remain visible in the denominators.

`--method paired` tests separate original and expanded query retrieval with rank
fusion. `--context` adds adjacent passages for answer selection. Neighbors keep
their own source identities and page citations. Neither experiment changes the
production default. Use `--freeze-expansions FILE` for both sides of a comparison
so query generation cannot change between runs. Cache checks bind expansions to
the corpus and the model configuration. Test a held-out split before promotion.

### Backup recovery

Install `deploy/snapshot.cjs` and `deploy/verify-snapshot.cjs` beside the backup shell scripts. Snapshots capture the job
queue first, including the files needed by pending jobs, then the libraries. A
consumed or missing pending file fails the backup rather than producing an archive
that cannot resume ingestion. Retry the backup after the worker finishes.

`snapshot.json` maps each archived database and upload to its original path under
the data directory. Restore those paths with services stopped. Start one worker to
requeue interrupted jobs. Run `deploy/backup-verify.sh ARCHIVE` before restoring.
The checker validates pending file hashes as well as database integrity.

When `GURU_BACKUP_REMOTE` is configured, failed transfers return an error. Off-host
recovery still needs a configured destination and a restore test using a downloaded
archive. A local archive does not cover loss of the host.

Ask gives each reader five initial requests. After those are used, five requests become available each day starting the following day at 00:00 UTC. A question whose answer fails is not counted. Find and source reading are free. Guest limits use a signed browser cookie with a shared network ceiling. Question text is erased after 90 days (`GURU_QUESTION_DAYS`, 0 keeps it), and the time and outcome stay for counting use. A guest who has not asked anything for 30 days is forgotten, network address included, the next time the server starts. Explicit `GURU_OPERATORS` (or the configured `GURU_LIBRARIAN` fallback) have unlimited Ask access and retain library controls in demo mode.
