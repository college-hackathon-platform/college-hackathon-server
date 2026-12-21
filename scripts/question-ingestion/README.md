# CodeContests question ingestion

This standalone Python utility reads only locally available Parquet files. It does
not download dataset files, execute reference solutions, or run with the Node
application. The default discovery paths include both `datasets/code_contests/`
and the existing workspace location `../dataset/code_contests/`.

## Setup

From `college-hackathon-server`:

```powershell
python -m venv scripts\question-ingestion\.venv
scripts\question-ingestion\.venv\Scripts\python.exe -m pip install -r scripts\question-ingestion\requirements.txt
```

The utility loads the server's existing `.env` without printing its values.
Imports and rollback are restricted to `localhost`, `127.0.0.1`, or `::1`, and
refuse to run when `NODE_ENV=production`. Set `DATABASE_URL` in the process
environment to override the local development connection.

## Inspect and import

```powershell
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\inspect_dataset.py
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\inspect_dataset.py --file ..\dataset\code_contests\test-00000-of-00001-9c49eeff30aacaa8.parquet
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\import_questions.py --dry-run
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\import_questions.py --limit 10
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\import_questions.py --limit 100
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\import_questions.py --all
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\import_questions.py --file path\to\local.parquet --limit 100
```

`--limit` counts eligible rows selected from the beginning of the file list.
Repeating a command is safe: a stable Codeforces contest/problem key and a
normalized-content hash prevent duplicate question creation. Imported questions
are drafts with pending rights review; content/test warnings are retained in the
import report. They are not contest-selectable until reviewed and published.

To resume from a report's `next_start_row`, pass it as `--start-row`. This is a
zero-based offset across the selected Parquet files. Batches before that offset
are not read into the import job; re-running an overlapping range remains
idempotent through the source-key and content-hash duplicate checks.

`MAX_PRIVATE_TESTS`, `MAX_GENERATED_TESTS`, and `MAX_TEST_BYTES` can be set in
the process environment. Defaults are 20, 10, and 1,048,576 bytes per input/output
pair. Public samples are not capped. Oversized or unpaired cases are reported;
truncated suites require review.

Each import creates a `CodingImportJob`. Reports are written under `reports/`;
they contain sanitized examples and aggregate counts, never hidden test contents
or solution source code. Generated JSON reports and virtual environments are
ignored by Git.

Rollback is deliberately limited to an unreviewed, unpublished batch with no
contest attachments or subsequent question versions:

```powershell
scripts\question-ingestion\.venv\Scripts\python.exe scripts\question-ingestion\import_questions.py --rollback-batch <import-batch-uuid>
```

Before importing into a new database, apply the additive Prisma migration to the
local/development database only:

```powershell
npm exec prisma -- migrate deploy --schema=prisma\schema.prisma
```

Do not run imports or migrations against a production database.

## Tests

```powershell
Set-Location scripts\question-ingestion
.\.venv\Scripts\python.exe -m unittest discover -s tests
```
