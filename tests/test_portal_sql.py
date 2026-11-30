"""The website's database rules (supabase/portal.sql) on a real Postgres, when one is given.

Set TITLEPILOT_TEST_PG to a database URL to run it (that database is wiped), e.g.
  TITLEPILOT_TEST_PG=postgresql://postgres@localhost/tp_test pytest tests/test_portal_sql.py
"""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PG = os.environ.get("TITLEPILOT_TEST_PG")
pytestmark = pytest.mark.skipif(not PG or not shutil.which("psql"), reason="set TITLEPILOT_TEST_PG to run")


def psql(*args):
    return subprocess.run(["psql", PG, "-q", "-v", "ON_ERROR_STOP=1", *args], capture_output=True, text=True)


def test_portal_rules():
    r = psql("-c", "drop schema if exists public cascade; drop schema if exists storage cascade; "
                   "drop schema if exists auth cascade; create schema public;")
    assert r.returncode == 0, r.stderr
    # portal.sql twice: it must be safe to run again
    for f in ("tests/sql/supabase_stubs.sql", "supabase/schema.sql", "supabase/portal.sql", "supabase/portal.sql"):
        r = psql("-f", str(ROOT / f))
        assert r.returncode == 0, f"{f}: {r.stderr}"
    r = psql("-f", str(ROOT / "tests/sql/portal_check.sql"))
    out = r.stdout + r.stderr
    assert r.returncode == 0, out
    assert "FAIL" not in out and out.count("PASS") == 12, out
