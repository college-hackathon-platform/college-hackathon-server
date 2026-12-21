import os
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parents[2]
REPORTS_DIR = Path(__file__).resolve().parent / "reports"
load_dotenv(PROJECT_ROOT / ".env", override=False)
DATASET_NAME = "Google DeepMind CodeContests"
DATASET_URL = "https://huggingface.co/datasets/deepmind/code_contests"
SOURCE_NAME = "Google DeepMind CodeContests"
SOURCE_PLATFORM = "Codeforces"
SUPPORTED_LANGUAGES = ["c", "cpp", "java", "python", "javascript", "csharp", "go"]

MAX_PRIVATE_TESTS = int(os.getenv("MAX_PRIVATE_TESTS", "20"))
MAX_GENERATED_TESTS = int(os.getenv("MAX_GENERATED_TESTS", "10"))
MAX_TEST_BYTES = int(os.getenv("MAX_TEST_BYTES", "1048576"))


def load_project_environment():
    load_dotenv(PROJECT_ROOT / ".env", override=False)


def dataset_directories():
    return (
        PROJECT_ROOT / "datasets" / "code_contests",
        PROJECT_ROOT.parent / "datasets" / "code_contests",
        PROJECT_ROOT.parent / "dataset" / "code_contests",
    )


def discover_parquet_files():
    files = []
    seen = set()
    for directory in dataset_directories():
        if not directory.is_dir():
            continue
        for path in sorted(directory.glob("*.parquet")):
            resolved = path.resolve()
            if resolved not in seen:
                files.append(resolved)
                seen.add(resolved)
    return files


def resolve_parquet_files(file_argument=None):
    if file_argument:
        path = Path(file_argument).expanduser().resolve()
        if not path.is_file() or path.suffix.lower() != ".parquet":
            raise FileNotFoundError(f"Parquet file does not exist: {path}")
        return [path]
    files = discover_parquet_files()
    if not files:
        searched = ", ".join(str(path) for path in dataset_directories())
        raise FileNotFoundError(f"No local Parquet files found. Searched: {searched}")
    return files
