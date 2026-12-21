import math
import re

from config import MAX_GENERATED_TESTS, MAX_PRIVATE_TESTS, MAX_TEST_BYTES, SUPPORTED_LANGUAGES
from normalizer import content_hash, extract_formats, normalize_tags, normalize_text, normalize_title


def _pairs(group):
    group = group or {}
    return group.get("input") or [], group.get("output") or []


def _time_limit_ms(value):
    if not isinstance(value, dict):
        return None
    seconds = value.get("seconds")
    nanos = value.get("nanos")
    if seconds is None and nanos is None:
        return None
    return int(seconds or 0) * 1000 + math.ceil(int(nanos or 0) / 1_000_000)


def _rating_difficulty(rating):
    if not isinstance(rating, int) or isinstance(rating, bool) or rating <= 0:
        return "UNRATED"
    if rating <= 1200:
        return "EASY"
    if rating <= 1800:
        return "MEDIUM"
    return "HARD"


def _spread_indices(length, maximum):
    if length <= maximum:
        return list(range(length))
    if maximum <= 1:
        return [0]
    return sorted({round(index * (length - 1) / (maximum - 1)) for index in range(maximum)})


def _normalize_group(group_name, source, maximum, warnings, failures):
    inputs, outputs = _pairs(source)
    if len(inputs) != len(outputs):
        failures.append(f"{group_name} input/output counts do not match")
        return []
    if not inputs:
        return []
    selected = _spread_indices(len(inputs), maximum) if maximum is not None else list(range(len(inputs)))
    if len(selected) < len(inputs):
        warnings.append(f"{group_name.upper()}_TESTS_TRUNCATED:{len(inputs) - len(selected)}")

    cases = []
    for index in selected:
        input_value = inputs[index]
        output_value = outputs[index]
        if not isinstance(input_value, str) or not isinstance(output_value, str):
            failures.append(f"{group_name} test case {index + 1} has a non-string value")
            continue
        if "\x00" in input_value or "\x00" in output_value:
            if group_name == "public":
                failures.append(f"public test case {index + 1} contains a null character")
            else:
                warnings.append(f"{group_name.upper()}_TEST_WITH_NULL_CHARACTER_OMITTED")
            continue
        size = len(input_value.encode("utf-8")) + len(output_value.encode("utf-8"))
        if size > MAX_TEST_BYTES:
            if group_name == "public":
                failures.append(f"public test case {index + 1} exceeds MAX_TEST_BYTES")
            else:
                warnings.append(f"{group_name.upper()}_TEST_EXCEEDS_MAX_TEST_BYTES_OMITTED")
            continue
        cases.append({
            "input": input_value,
            "expected_output": output_value,
            "is_sample": group_name == "public",
            "group_name": group_name.upper(),
        })
    return cases


def prepare_question(row, filename, row_index):
    failures = []
    warnings = []
    title = normalize_title(row.get("name"))
    original_description = normalize_text(row.get("description"))
    if not title or len(title) > 200:
        failures.append("title is missing or exceeds 200 characters")
    if len(original_description) < 20 or len(original_description) > 100_000:
        failures.append("description is missing or exceeds 100000 characters")

    statement, input_format, output_format, constraints = extract_formats(original_description)
    if not input_format or not output_format:
        statement = original_description
        input_format = ""
        output_format = ""
        constraints = ""

    if row.get("input_file") or row.get("output_file"):
        failures.append("file-based input/output is unsupported")

    time_limit_ms = _time_limit_ms(row.get("time_limit"))
    memory_bytes = row.get("memory_limit_bytes")
    if time_limit_ms is None or not 100 <= time_limit_ms <= 30_000:
        failures.append("time limit is missing or outside supported range")
    if memory_bytes is None:
        failures.append("memory limit is missing")
        memory_limit_kb = None
    else:
        memory_limit_kb = math.ceil(int(memory_bytes) / 1024)
        if not 16_384 <= memory_limit_kb <= 2_097_152:
            failures.append("memory limit is outside supported range")

    test_cases = []
    test_cases.extend(_normalize_group("public", row.get("public_tests"), None, warnings, failures))
    test_cases.extend(_normalize_group("private", row.get("private_tests"), MAX_PRIVATE_TESTS, warnings, failures))
    test_cases.extend(_normalize_group("generated", row.get("generated_tests"), MAX_GENERATED_TESTS, warnings, failures))
    if not any(case["is_sample"] for case in test_cases):
        failures.append("no usable public samples")
    if not any(not case["is_sample"] for case in test_cases):
        failures.append("no usable hidden test cases")
    hidden_count = sum(not case["is_sample"] for case in test_cases)
    if hidden_count < 5:
        warnings.append("INSUFFICIENT_HIDDEN_TESTS")

    seen_inputs = {}
    for case in test_cases:
        previous = seen_inputs.get(case["input"])
        if previous is not None and previous != case["expected_output"]:
            warnings.append("CONFLICTING_OUTPUTS_FOR_IDENTICAL_INPUT")
        elif previous == case["expected_output"] and not case["is_sample"]:
            warnings.append("DUPLICATE_HIDDEN_TEST_CASE")
        else:
            seen_inputs[case["input"]] = case["expected_output"]

    tags = normalize_tags(row.get("cf_tags"))
    if "interactive" in {tag.casefold() for tag in tags}:
        warnings.append("INTERACTIVE_PROBLEM")
    searchable_description = original_description.casefold()
    if re.search(r"\b(special judge|custom checker|checker program)\b", searchable_description):
        warnings.append("CUSTOM_VALIDATOR_REQUIRED")
    if re.search(r"\b(relative error|absolute error|floating[- ]point tolerance|error not exceeding)\b", searchable_description):
        warnings.append("FLOATING_POINT_TOLERANCE_REVIEW")
    if re.search(r"\b(any order|any valid|any of the following|multiple valid outputs)\b", searchable_description):
        warnings.append("MULTIPLE_VALID_OUTPUTS_REVIEW")
    if any(warning.endswith("_TRUNCATED") or "_TRUNCATED:" in warning for warning in warnings):
        warnings.append("INCOMPLETE_TEST_SUITE")

    contest_id = row.get("cf_contest_id")
    problem_index = normalize_title(row.get("cf_index"))
    if contest_id is not None and problem_index:
        external_id = f"google-deepmind-code-contests:codeforces:{contest_id}:{problem_index}"
    else:
        external_id = f"google-deepmind-code-contests:{filename}:{row_index}"

    time_limit = row.get("time_limit") or {}
    source_languages = (row.get("solutions") or {}).get("language") or []
    solution_languages = sorted({int(value) for value in source_languages if value is not None})
    record = {
        "title": title,
        "statement": statement,
        "input_format": input_format,
        "output_format": output_format,
        "constraints": constraints,
        "difficulty": _rating_difficulty(row.get("cf_rating")),
        "original_difficulty": row.get("difficulty"),
        "original_rating": row.get("cf_rating"),
        "tags": tags,
        "source_platform": "Codeforces" if contest_id is not None else "Unknown",
        "original_source_id": row.get("source"),
        "source_dataset": "Google DeepMind CodeContests",
        "source_url": "https://huggingface.co/datasets/deepmind/code_contests",
        "filename": filename,
        "row_index": row_index,
        "external_id": external_id,
        "cf_contest_id": contest_id,
        "cf_index": problem_index or None,
        "time_limit_ms": time_limit_ms,
        "memory_limit_kb": memory_limit_kb,
        "input_file": row.get("input_file"),
        "output_file": row.get("output_file"),
        "solution_metadata": {
            "available_solution_count": len(source_languages),
            "language_ids": solution_languages,
        },
        "supported_languages": SUPPORTED_LANGUAGES,
        "test_cases": test_cases,
        "warnings": sorted(set(warnings)),
    }
    record["content_hash"] = content_hash(
        title, statement, input_format, output_format, constraints,
    )
    return record, failures
