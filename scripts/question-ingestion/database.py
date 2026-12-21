import json
import re
import uuid

from normalizer import content_hash, slugify

SOURCE_ATTRIBUTION = (
    "Google DeepMind CodeContests dataset; original problem metadata references Codeforces. "
    "Redistribution rights must be reviewed before publication."
)


def _json(value):
    from psycopg.types.json import Jsonb

    return Jsonb(value)


def find_admin_id(connection):
    with connection.cursor() as cursor:
        cursor.execute(
            'SELECT "id" FROM "User" WHERE "role" = %s AND "status" = %s '
            'ORDER BY "createdAt" LIMIT 1',
            ("ADMIN", "ACTIVE"),
        )
        row = cursor.fetchone()
    if not row:
        raise RuntimeError("No active ADMIN account exists in the local development database.")
    return row[0]


def ensure_source(connection):
    with connection.cursor() as cursor:
        cursor.execute(
            'SELECT "id" FROM "CodingQuestionSource" WHERE "name" = %s',
            ("Google DeepMind CodeContests",),
        )
        existing = cursor.fetchone()
        if existing:
            return existing[0]
        source_id = uuid.uuid4()
        cursor.execute(
            'INSERT INTO "CodingQuestionSource" '
            '("id", "name", "url", "attribution", "datasetVersion", "kind", "createdAt", "updatedAt") '
            'VALUES (%s, %s, %s, %s, %s, %s, NOW(), NOW()) '
            'ON CONFLICT ("name") DO NOTHING',
            (
                source_id,
                "Google DeepMind CodeContests",
                "https://huggingface.co/datasets/deepmind/code_contests",
                SOURCE_ATTRIBUTION,
                "local-parquet",
                "EXTERNAL_METADATA",
            ),
        )
        cursor.execute(
            'SELECT "id" FROM "CodingQuestionSource" WHERE "name" = %s',
            ("Google DeepMind CodeContests",),
        )
        return cursor.fetchone()[0]


def create_import_job(connection, source_id, admin_id, files):
    job_id = uuid.uuid4()
    file_names = [path.name for path in files]
    with connection.transaction():
        with connection.cursor() as cursor:
            cursor.execute(
                'INSERT INTO "CodingImportJob" '
                '("id", "sourceId", "createdById", "fileName", "format", "status", '
                '"summary", "startedAt") '
                'VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())',
                (
                    job_id,
                    source_id,
                    admin_id,
                    file_names[0] if len(file_names) == 1 else f"{len(file_names)} parquet files",
                    "PARQUET",
                    "VALIDATING",
                    _json({"files": file_names}),
                ),
            )
    return job_id


def _ensure_tag(connection, name):
    slug = re.sub(r"[^a-z0-9-]", "", re.sub(r"\s+", "-", name.casefold())).strip("-")[:80]
    if not slug:
        raise ValueError("A normalized topic tag has no valid slug.")
    tag_id = uuid.uuid4()
    with connection.cursor() as cursor:
        cursor.execute(
            'INSERT INTO "CodingQuestionTag" ("id", "name", "slug", "createdAt") '
            'VALUES (%s, %s, %s, NOW()) ON CONFLICT ("slug") DO NOTHING',
            (tag_id, name[:80], slug),
        )
        cursor.execute(
            'SELECT "id" FROM "CodingQuestionTag" WHERE "slug" = %s',
            (slug,),
        )
        row = cursor.fetchone()
        if row:
            return row[0]
        cursor.execute(
            'SELECT "id" FROM "CodingQuestionTag" WHERE "name" = %s',
            (name[:80],),
        )
        row = cursor.fetchone()
    if not row:
        raise RuntimeError("Could not resolve a normalized topic tag.")
    return row[0]


def _is_content_duplicate(connection, record):
    with connection.cursor() as cursor:
        cursor.execute(
            'SELECT "id", "title", "statement", "inputFormat", "outputFormat", '
            '"constraints", "contentHash" FROM "CodingQuestion" '
            'WHERE "datasetExternalId" = %s OR "contentHash" = %s '
            'OR lower("title") = lower(%s)',
            (record["external_id"], record["content_hash"], record["title"]),
        )
        candidates = cursor.fetchall()
    for candidate in candidates:
        question_id, title, statement, input_format, output_format, constraints, stored_hash = candidate
        if stored_hash == record["content_hash"]:
            return question_id
        if content_hash(title, statement, input_format, output_format, constraints) == record["content_hash"]:
            return question_id
    return None


def _insert_question(connection, record, source_id, admin_id, import_job_id):
    duplicate_id = _is_content_duplicate(connection, record)
    if duplicate_id:
        return "DUPLICATE"

    question_id = uuid.uuid4()
    contest_id = record["cf_contest_id"]
    problem_index = record["cf_index"]
    suffix = f"cf-{contest_id}-{problem_index}" if contest_id and problem_index else record["content_hash"][:12]
    slug = slugify(record["title"], suffix)
    original_filename = record["filename"][:255]
    dataset_external_id = record["external_id"][:255]
    validation_status = "REQUIRES_REVIEW" if record["warnings"] else "VALIDATED"

    with connection.cursor() as cursor:
        cursor.execute(
            'INSERT INTO "CodingQuestion" ('
            '"id", "slug", "title", "difficulty", "statement", "inputFormat", "outputFormat", '
            '"constraints", "hints", "timeLimitMs", "memoryLimitKb", "supportedLanguages", '
            '"comparisonMode", "status", "currentVersion", "sourceId", "externalId", '
            '"datasetExternalId", "questionOrigin", "datasetName", "originalFileName", '
            '"originalRowIndex", "sourcePlatform", "originalSourceId", "originalDifficulty", '
            '"originalRating", "cfContestId", "cfIndex", "inputFile", "outputFile", "contentHash", '
            '"importBatchId", "referenceSolutionMetadata", "reviewStatus", "validationStatus", '
            '"rightsReviewStatus", "reviewWarnings", "attribution", "createdById", "createdAt", "updatedAt") '
            'VALUES ('
            '%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, %s, %s, %s, %s, %s, '
            '%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW(), NOW())',
            (
                question_id,
                slug,
                record["title"],
                record["difficulty"],
                record["statement"],
                record["input_format"],
                record["output_format"],
                record["constraints"],
                _json([]),
                record["time_limit_ms"],
                record["memory_limit_kb"],
                record["supported_languages"],
                "TRIMMED",
                "DRAFT",
                source_id,
                record["external_id"][:200],
                dataset_external_id,
                "IMPORTED",
                "Google DeepMind CodeContests",
                original_filename,
                record["row_index"],
                record["source_platform"],
                record["original_source_id"],
                record["original_difficulty"],
                record["original_rating"],
                contest_id,
                problem_index,
                record["input_file"],
                record["output_file"],
                record["content_hash"],
                import_job_id,
                _json(record["solution_metadata"]),
                "PENDING_REVIEW",
                validation_status,
                "PENDING",
                _json(record["warnings"]),
                SOURCE_ATTRIBUTION,
                admin_id,
            ),
        )

        for tag_name in record["tags"]:
            tag_id = _ensure_tag(connection, tag_name)
            cursor.execute(
                'INSERT INTO "CodingQuestionTagLink" ("questionId", "tagId") VALUES (%s, %s)',
                (question_id, tag_id),
            )

        for position, test_case in enumerate(record["test_cases"], start=1):
            cursor.execute(
                'INSERT INTO "CodingQuestionTestCase" '
                '("id", "questionId", "position", "groupName", "input", "expectedOutput", '
                '"isSample", "weight", "createdAt", "updatedAt") '
                'VALUES (%s, %s, %s, %s, %s, %s, %s, 1, NOW(), NOW())',
                (
                    uuid.uuid4(),
                    question_id,
                    position,
                    test_case["group_name"],
                    test_case["input"],
                    test_case["expected_output"],
                    test_case["is_sample"],
                ),
            )

        snapshot = {
            "title": record["title"],
            "difficulty": record["difficulty"],
            "statement": record["statement"],
            "inputFormat": record["input_format"],
            "outputFormat": record["output_format"],
            "constraints": record["constraints"],
            "timeLimitMs": record["time_limit_ms"],
            "memoryLimitKb": record["memory_limit_kb"],
            "supportedLanguages": record["supported_languages"],
            "comparisonMode": "TRIMMED",
            "tags": record["tags"],
            "testCases": [
                {
                    "position": position,
                    "groupName": test_case["group_name"],
                    "input": test_case["input"],
                    "expectedOutput": test_case["expected_output"],
                    "isSample": test_case["is_sample"],
                    "weight": 1,
                }
                for position, test_case in enumerate(record["test_cases"], start=1)
            ],
        }
        cursor.execute(
            'INSERT INTO "CodingQuestionVersion" '
            '("id", "questionId", "version", "snapshot", "status", "createdAt") '
            'VALUES (%s, %s, 1, %s, %s, NOW())',
            (uuid.uuid4(), question_id, _json(snapshot), "DRAFT"),
        )
    return "IMPORTED"


def import_batch(connection, rows, source_id, admin_id, import_job_id):
    result = {"total": len(rows), "imported": 0, "duplicates": 0, "invalid": 0, "failed": 0, "errors": []}
    for row in rows:
        if row["failures"]:
            result["invalid"] += 1
            result["errors"].append({
                "file": row["filename"],
                "row_index": row["row_index"],
                "status": "INVALID",
                "reasons": row["failures"],
            })
            continue
        try:
            with connection.transaction():
                status = _insert_question(connection, row["record"], source_id, admin_id, import_job_id)
            if status == "DUPLICATE":
                result["duplicates"] += 1
            else:
                result["imported"] += 1
        except Exception as error:
            result["failed"] += 1
            result["errors"].append({
                "file": row["filename"],
                "row_index": row["row_index"],
                "status": "FAILED",
                "error_type": type(error).__name__,
                "sqlstate": getattr(error, "sqlstate", None),
            })
    return result


def update_import_job(connection, import_job_id, totals, warnings, completed=False):
    summary = {
        "warnings": warnings,
        "status": "COMPLETED" if completed else "VALIDATING",
    }
    status = "COMPLETED" if completed else "VALIDATING"
    if totals["failed"]:
        status = "FAILED" if completed else "VALIDATING"
        summary["status"] = status
    with connection.transaction():
        with connection.cursor() as cursor:
            cursor.execute(
                'UPDATE "CodingImportJob" SET "status" = %s, "totalRecords" = %s, '
                '"importedCount" = %s, "skippedCount" = %s, "failedCount" = %s, '
                '"errors" = %s, "summary" = %s, "completedAt" = %s '
                'WHERE "id" = %s',
                (
                    status,
                    totals["processed"],
                    totals["imported"],
                    totals["duplicates"],
                    totals["invalid"] + totals["failed"],
                    _json(totals["errors"]),
                    _json(summary),
                    __import__("datetime").datetime.now(__import__("datetime").timezone.utc) if completed else None,
                    import_job_id,
                ),
            )


def rollback_import_batch(connection, batch_id):
    try:
        batch_uuid = uuid.UUID(batch_id)
    except ValueError as error:
        raise ValueError("Import batch ID must be a UUID.") from error

    with connection.transaction():
        with connection.cursor() as cursor:
            cursor.execute(
                'SELECT "id", "status" FROM "CodingImportJob" WHERE "id" = %s FOR UPDATE',
                (batch_uuid,),
            )
            job = cursor.fetchone()
            if not job:
                raise ValueError("Import batch was not found.")

            cursor.execute(
                'SELECT q."id" FROM "CodingQuestion" q '
                'WHERE q."importBatchId" = %s AND (q."status" <> %s '
                'OR q."reviewStatus" <> %s OR EXISTS ('
                'SELECT 1 FROM "CodingProblem" p WHERE p."codingQuestionId" = q."id") '
                'OR (SELECT COUNT(*) FROM "CodingQuestionVersion" v '
                'WHERE v."questionId" = q."id") > 1) FOR UPDATE',
                (batch_uuid, "DRAFT", "PENDING_REVIEW"),
            )
            unsafe = cursor.fetchall()
            if unsafe:
                raise ValueError(
                    f"Rollback refused: {len(unsafe)} imported question(s) were reviewed, edited, "
                    "published, or attached to a contest."
                )

            cursor.execute(
                'DELETE FROM "CodingQuestion" WHERE "importBatchId" = %s',
                (batch_uuid,),
            )
            deleted = cursor.rowcount
            cursor.execute(
                'UPDATE "CodingImportJob" SET "status" = %s, "importedCount" = 0, "summary" = %s, '
                '"completedAt" = NOW() WHERE "id" = %s',
                (
                    "FAILED",
                    _json({"rolledBack": True, "deletedQuestions": deleted}),
                    batch_uuid,
                ),
            )
    return deleted
