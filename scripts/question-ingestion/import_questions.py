import argparse
import json
import os
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import pyarrow.parquet as pq

import database
from config import REPORTS_DIR, load_project_environment, resolve_parquet_files
from validator import prepare_question


_BASE_FIELDS = [
    "name", "description", "source", "difficulty", "cf_contest_id", "cf_index",
    "cf_rating", "cf_tags", "time_limit", "memory_limit_bytes", "input_file", "output_file",
]
_NESTED_FIELDS = [
    "public_tests.input", "public_tests.output",
    "private_tests.input", "private_tests.output",
    "generated_tests.input", "generated_tests.output",
    "solutions.language",
]


def _read_rows(path, batch_size):
    parquet_file = pq.ParquetFile(path)
    names = set(parquet_file.schema_arrow.names)
    columns = [name for name in _BASE_FIELDS if name in names]
    columns.extend(
        name for name in _NESTED_FIELDS
        if name.split(".", 1)[0] in names
    )
    offset = 0
    for batch in parquet_file.iter_batches(batch_size=batch_size, columns=list(dict.fromkeys(columns))):
        rows = batch.to_pylist()
        for row_index, row in enumerate(rows, start=offset):
            yield row_index, row
        offset += len(rows)


def _local_database_url():
    load_project_environment()
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        raise RuntimeError("DATABASE_URL is not configured in the process environment or project .env.")
    parsed = urlparse(database_url)
    host = (parsed.hostname or "").lower()
    if host not in {"localhost", "127.0.0.1", "::1"}:
        raise RuntimeError(
            "Dataset imports are restricted to a local PostgreSQL database. "
            "The configured host is not local; no connection or write was attempted."
        )
    if os.getenv("NODE_ENV", "").lower() == "production":
        raise RuntimeError("Dataset imports are disabled when NODE_ENV=production.")
    query = [(key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True) if key != "schema"]
    return urlunparse(parsed._replace(query=urlencode(query)))


def _update_totals(totals, batch_result):
    for key in ("imported", "duplicates", "invalid", "failed"):
        totals[key] += batch_result[key]
    totals["errors"].extend(batch_result["errors"])


def _iter_prepared(files, batch_size, limit, start_row=0):
    global_row_index = 0
    eligible_seen = 0
    pending = []
    for path in files:
        for row_index, raw in _read_rows(path, batch_size):
            source_row_index = global_row_index
            global_row_index += 1
            if source_row_index < start_row:
                continue
            if limit is not None and eligible_seen >= limit:
                if pending:
                    yield pending
                return
            record, failures = prepare_question(raw, path.name, row_index)
            pending.append({
                "filename": path.name,
                "row_index": row_index,
                "source_row_index": source_row_index,
                "record": record,
                "failures": failures,
            })
            if not failures:
                eligible_seen += 1
            if len(pending) >= batch_size:
                yield pending
                pending = []
    if pending:
        yield pending


def _summarize_warnings(rows):
    warnings = Counter()
    for row in rows:
        for warning in row["record"]["warnings"]:
            warnings[warning.split(":", 1)[0]] += 1
    return dict(sorted(warnings.items()))


def _write_report(report, output_path=None):
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    path = Path(output_path) if output_path else REPORTS_DIR / (
        f"import-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}.json"
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    return path


def _rollback(batch_id):
    import psycopg

    with psycopg.connect(_local_database_url()) as connection:
        deleted = database.rollback_import_batch(connection, batch_id)
    print(json.dumps({"batch_id": batch_id, "rolled_back_questions": deleted}, indent=2))


def main():
    parser = argparse.ArgumentParser(description="Import local CodeContests questions into PostgreSQL.")
    parser.add_argument("--file", help="Import one specific local Parquet file.")
    parser.add_argument("--dry-run", action="store_true", help="Validate and report without connecting to PostgreSQL.")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--limit", type=int, help="Process at most this many eligible questions.")
    selection.add_argument("--all", action="store_true", help="Process every eligible row in the selected files.")
    parser.add_argument("--start-row", type=int, default=0, help="Resume at this zero-based row across the selected files.")
    parser.add_argument("--batch-size", type=int, default=20, help="Rows per import transaction batch (1-500).")
    parser.add_argument("--rollback-batch", help="Safely roll back a specific import batch UUID.")
    parser.add_argument("--output", help="Write the run report to this path.")
    args = parser.parse_args()

    if args.rollback_batch:
        if args.dry_run or args.file or args.limit is not None or args.all or args.start_row != 0:
            parser.error("--rollback-batch cannot be combined with import options.")
        _rollback(args.rollback_batch)
        return
    if args.batch_size < 1 or args.batch_size > 500:
        parser.error("--batch-size must be between 1 and 500.")
    if args.limit is not None and args.limit < 1:
        parser.error("--limit must be greater than zero.")
    if args.start_row < 0:
        parser.error("--start-row must be zero or greater.")
    if not args.dry_run and args.limit is None and not args.all:
        parser.error("Choose --dry-run, --limit N, or --all. Imports never run implicitly.")

    files = resolve_parquet_files(args.file)
    totals = {"processed": 0, "eligible": 0, "imported": 0, "duplicates": 0, "invalid": 0, "failed": 0, "errors": []}
    warning_totals = Counter()
    batch_id = None
    source_id = None
    admin_id = None
    connection = None
    if not args.dry_run:
        import psycopg

        connection = psycopg.connect(_local_database_url())
        try:
            with connection.transaction():
                admin_id = database.find_admin_id(connection)
                source_id = database.ensure_source(connection)
            batch_id = database.create_import_job(connection, source_id, admin_id, files)
        except Exception:
            connection.close()
            raise

    try:
        for prepared_rows in _iter_prepared(files, args.batch_size, args.limit, args.start_row):
            totals["processed"] += len(prepared_rows)
            totals["eligible"] += sum(not row["failures"] for row in prepared_rows)
            warning_totals.update(_summarize_warnings(prepared_rows))
            if args.dry_run:
                for row in prepared_rows:
                    if row["failures"]:
                        totals["invalid"] += 1
                        totals["errors"].append({
                            "file": row["filename"],
                            "row_index": row["row_index"],
                            "status": "INVALID",
                            "reasons": row["failures"],
                        })
            else:
                batch_result = database.import_batch(
                    connection, prepared_rows, source_id, admin_id, batch_id,
                )
                _update_totals(totals, batch_result)
                database.update_import_job(connection, batch_id, totals, dict(warning_totals))
            if totals["processed"] % 50 == 0 or totals["processed"] == len(prepared_rows):
                print(
                    f"Processed {totals['processed']} rows "
                    f"({totals['eligible']} eligible, {totals['imported']} imported, "
                    f"{totals['duplicates']} duplicates, {totals['invalid']} invalid).",
                    flush=True,
                )
        if connection:
            database.update_import_job(connection, batch_id, totals, dict(warning_totals), completed=True)
    finally:
        if connection:
            connection.close()

    report = {
        "batch_id": str(batch_id) if batch_id else None,
        "dry_run": args.dry_run,
        "files": [path.name for path in files],
        "start_row": args.start_row,
        "next_start_row": args.start_row + totals["processed"],
        "totals": totals,
        "review_warning_counts": dict(sorted(warning_totals.items())),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
    report_path = _write_report(report, args.output)
    print(json.dumps({
        "batch_id": report["batch_id"],
        "dry_run": args.dry_run,
        "totals": totals,
        "review_warning_counts": report["review_warning_counts"],
        "report": str(report_path),
    }, indent=2))
    if totals["failed"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
