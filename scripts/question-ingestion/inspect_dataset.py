import argparse
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import pyarrow.parquet as pq

from config import DATASET_NAME, DATASET_URL, REPORTS_DIR, resolve_parquet_files
from normalizer import normalize_text
from validator import prepare_question


_BASE_FIELDS = [
    "name", "description", "source", "difficulty", "cf_contest_id", "cf_index",
    "cf_rating", "cf_tags", "time_limit", "memory_limit_bytes", "input_file", "output_file",
]
_NESTED_FIELDS = [
    "public_tests.input", "public_tests.output",
    "private_tests.input", "private_tests.output",
    "generated_tests.input", "generated_tests.output",
    "solutions.language", "incorrect_solutions.language",
]


def _columns(parquet_file):
    names = set(parquet_file.schema_arrow.names)
    columns = [name for name in _BASE_FIELDS if name in names]
    for path in _NESTED_FIELDS:
        parent = path.split(".", 1)[0]
        if parent in names:
            columns.append(path)
    return list(dict.fromkeys(columns))


def _safe_excerpt(description):
    text = normalize_text(description)
    text = re.sub(r"\s+", " ", text)
    return text[:180]


def inspect_file(path):
    parquet_file = pq.ParquetFile(path)
    schema = parquet_file.schema_arrow
    column_names = set(schema.names)
    columns = _columns(parquet_file)
    missing = Counter()
    distributions = {
        "source_ids": Counter(),
        "original_difficulty_ids": Counter(),
        "codeforces_ratings": Counter(),
        "rating_mapped_difficulty": Counter(),
        "source_platform": Counter(),
        "topic_tags": Counter(),
        "solution_language_ids": Counter(),
        "incorrect_solution_language_ids": Counter(),
        "questions_with_reference_solutions": Counter(),
        "questions_with_incorrect_solutions": Counter(),
    }
    test_stats = {
        name: {"paired": 0, "unpaired": 0, "missing_values": 0, "max_case_bytes": 0}
        for name in ("public_tests", "private_tests", "generated_tests")
    }
    duplicate_hashes = set()
    duplicate_ids = set()
    duplicate_content_count = 0
    duplicate_external_count = 0
    warnings = Counter()
    invalid_reasons = Counter()
    sanitized_examples = []
    row_count = 0
    eligible_count = 0

    for batch in parquet_file.iter_batches(batch_size=64, columns=columns):
        for row in batch.to_pylist():
            row_index = row_count
            row_count += 1
            for name in _BASE_FIELDS:
                if name in column_names and row.get(name) is None:
                    missing[name] += 1
            for name in (
                "public_tests", "private_tests", "generated_tests",
                "solutions", "incorrect_solutions",
            ):
                if name in column_names and row.get(name) is None:
                    missing[name] += 1

            source_id = row.get("source")
            if source_id is not None:
                distributions["source_ids"][str(source_id)] += 1
            original_difficulty = row.get("difficulty")
            if original_difficulty is not None:
                distributions["original_difficulty_ids"][str(original_difficulty)] += 1
            rating = row.get("cf_rating")
            if rating is not None:
                distributions["codeforces_ratings"][str(rating)] += 1
            record, failures = prepare_question(row, path.name, row_index)
            distributions["rating_mapped_difficulty"][record["difficulty"]] += 1
            distributions["source_platform"][record["source_platform"]] += 1
            if failures:
                for failure in failures:
                    invalid_reasons[failure] += 1
            else:
                eligible_count += 1
            for warning in record["warnings"]:
                warnings[warning.split(":", 1)[0]] += 1
            for tag in record["tags"]:
                distributions["topic_tags"][tag] += 1

            contest_id = row.get("cf_contest_id")
            problem_index = row.get("cf_index")
            if contest_id is not None and problem_index:
                external_id = f"{contest_id}:{problem_index}"
                if external_id in duplicate_ids:
                    duplicate_external_count += 1
                duplicate_ids.add(external_id)
            if record["content_hash"] in duplicate_hashes:
                duplicate_content_count += 1
            duplicate_hashes.add(record["content_hash"])

            for group_name in ("public_tests", "private_tests", "generated_tests"):
                group = row.get(group_name) or {}
                inputs = group.get("input") or []
                outputs = group.get("output") or []
                stats = test_stats[group_name]
                stats["paired"] += min(len(inputs), len(outputs))
                stats["unpaired"] += abs(len(inputs) - len(outputs))
                stats["missing_values"] += int(group.get("input") is None or group.get("output") is None)
                for value in inputs + outputs:
                    if not isinstance(value, str):
                        stats["missing_values"] += 1
                    else:
                        stats["max_case_bytes"] = max(
                            stats["max_case_bytes"], len(value.encode("utf-8")),
                        )

            solutions = row.get("solutions") or {}
            solution_languages = solutions.get("language") or []
            if solution_languages:
                distributions["questions_with_reference_solutions"]["available"] += 1
            else:
                distributions["questions_with_reference_solutions"]["unavailable"] += 1
            for language_id in solution_languages:
                distributions["solution_language_ids"][str(language_id)] += 1
            incorrect = row.get("incorrect_solutions") or {}
            incorrect_languages = incorrect.get("language") or []
            if incorrect_languages:
                distributions["questions_with_incorrect_solutions"]["available"] += 1
            else:
                distributions["questions_with_incorrect_solutions"]["unavailable"] += 1
            for language_id in incorrect_languages:
                distributions["incorrect_solution_language_ids"][str(language_id)] += 1

            if len(sanitized_examples) < 3 and row.get("name"):
                sanitized_examples.append({
                    "title": record["title"][:100],
                    "description_excerpt": _safe_excerpt(row.get("description")),
                    "difficulty": record["difficulty"],
                    "rating": rating,
                    "tags": record["tags"][:8],
                    "public_test_count": sum(
                        len((row.get("public_tests") or {}).get(key) or [])
                        for key in ("input",)
                    ),
                    "hidden_test_count": sum(
                        len((row.get(group_name) or {}).get("input") or [])
                        for group_name in ("private_tests", "generated_tests")
                    ),
                    "warnings": record["warnings"],
                })

    report = {
        "dataset": DATASET_NAME,
        "reference": DATASET_URL,
        "file": path.name,
        "file_size_bytes": path.stat().st_size,
        "row_count": parquet_file.metadata.num_rows,
        "row_groups": parquet_file.metadata.num_row_groups,
        "columns": [
            {"name": field.name, "type": str(field.type), "nullable": field.nullable}
            for field in schema
        ],
        "rows_scanned": row_count,
        "missing_values": dict(sorted(missing.items())),
        "duplicate_questions": {
            "normalized_content": duplicate_content_count,
            "codeforces_contest_and_index": duplicate_external_count,
        },
        "eligible_count": eligible_count,
        "invalid_reasons": dict(sorted(invalid_reasons.items())),
        "review_warning_counts": dict(sorted(warnings.items())),
        "distributions": {
            key: dict(sorted(counter.items(), key=lambda item: (-item[1], item[0])))
            for key, counter in distributions.items()
        },
        "test_cases": test_stats,
        "sanitized_examples": sanitized_examples,
        "reference_solution_sources_loaded": False,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
    return report


def main():
    parser = argparse.ArgumentParser(description="Inspect local CodeContests Parquet files.")
    parser.add_argument("--file", help="Inspect one specific local Parquet file.")
    parser.add_argument("--output", help="Write the JSON inspection report to this path.")
    args = parser.parse_args()

    files = resolve_parquet_files(args.file)
    reports = [inspect_file(path) for path in files]
    result = {"files": reports, "total_rows": sum(report["row_count"] for report in reports)}
    output = Path(args.output) if args.output else REPORTS_DIR / "inspection-report.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({
        "report": str(output),
        "files": [
            {
                "file": report["file"],
                "rows": report["row_count"],
                "eligible": report["eligible_count"],
                "invalid": sum(report["invalid_reasons"].values()),
            }
            for report in reports
        ],
        "total_rows": result["total_rows"],
    }, indent=2))


if __name__ == "__main__":
    main()
