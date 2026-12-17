"""Run R-07 mutation controls against disposable PostgreSQL databases.

The clean integration suite must pass before and after each deliberate mutant.
Every source replacement must match exactly once, and the original file is
restored in a finally block even when pytest or the mutation itself errors.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

EXECUTOR = Path("handrail/pg/executor.py")


@dataclass(frozen=True)
class Mutant:
    name: str
    old: str
    new: str
    selected_test: str


MUTANTS = (
    Mutant(
        "MUT-STALE",
        "            if row_digest(dict(row)) != row_digest(expected[pk].before):\n",
        "            if False:\n",
        "tests/integration/test_engine.py::test_apply_conflicts_when_a_non_predicate_column_changes",
    ),
    Mutant(
        "MUT-UNDO",
        "        if conflicts:\n            detail = tuple(f\"undo_conflict:{pk}:{column}\" for pk, column in conflicts)\n            raise ExecutionConflict(detail)\n",
        "        if False:\n            detail = tuple(f\"undo_conflict:{pk}:{column}\" for pk, column in conflicts)\n            raise ExecutionConflict(detail)\n",
        "tests/integration/test_engine.py::test_undo_conflict_is_all_or_nothing",
    ),
)


def pytest_run(*args: str) -> tuple[int, str]:
    environment = {
        **os.environ,
        "HANDRAIL_REQUIRE_INTEGRATION": "1",
    }
    process = subprocess.run(
        [sys.executable, "-m", "pytest", "-q", "-rf", "--tb=short", "-p", "no:cacheprovider", *args],
        capture_output=True,
        text=True,
        env=environment,
        check=False,
    )
    return process.returncode, process.stdout + process.stderr


def summary(output: str) -> str:
    matches = re.findall(r"\d+ (?:passed|failed|skipped|error)[^\n]*", output)
    return matches[-1] if matches else "no pytest summary"


def run_baseline(label: str, results: list[dict[str, object]]) -> bool:
    code, output = pytest_run("tests/integration")
    ok = code == 0 and "skipped" not in summary(output) and "error" not in summary(output)
    results.append({"name": label, "ok": ok, "summary": summary(output)})
    return ok


def main() -> int:
    report_path = None
    if "--report" in sys.argv:
        index = sys.argv.index("--report")
        report_path = Path(sys.argv[index + 1])
    results: list[dict[str, object]] = []
    ok = run_baseline("BASELINE-BEFORE", results)

    original = EXECUTOR.read_text(encoding="utf-8")
    for mutant in MUTANTS:
        if original.count(mutant.old) != 1:
            results.append({"name": mutant.name, "ok": False, "error": "mutation site did not match exactly once"})
            ok = False
            continue
        try:
            EXECUTOR.write_text(original.replace(mutant.old, mutant.new), encoding="utf-8")
            code, output = pytest_run(mutant.selected_test)
        finally:
            EXECUTOR.write_text(original, encoding="utf-8")
        failed_named_test = mutant.selected_test in output and "DID NOT RAISE" in output
        setup_error = bool(re.search(r"^ERROR ", output, re.MULTILINE))
        mutant_ok = code == 1 and failed_named_test and not setup_error
        results.append(
            {
                "name": mutant.name,
                "ok": mutant_ok,
                "selected_test": mutant.selected_test,
                "failure_proves_safety_assertion": failed_named_test,
                "setup_error": setup_error,
            }
        )
        ok = ok and mutant_ok

    ok = run_baseline("BASELINE-AFTER", results) and ok
    report = json.dumps(results, indent=2)
    print(report)
    if report_path:
        report_path.parent.mkdir(parents=True, exist_ok=True)
        report_path.write_text(report, encoding="utf-8")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
