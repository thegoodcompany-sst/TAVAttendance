"""Exercise the CLI in an isolated Git tree. No database or credentials required."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest


CHECK = Path(__file__).resolve().parents[1] / "check-migrations.py"
FUNCTION = """
CREATE OR /* nested /* comment */ here */ REPLACE
FUNCTION public.example() RETURNS text LANGUAGE sql AS $body$
    SELECT 'example';
$body$;
"""
RELOAD = "NOTIFY pgrst, 'reload schema';"
VERIFY = """
DO $check$
BEGIN
    ASSERT to_regprocedure('public.example()') IS NOT NULL, 'missing example';
END;
$check$;
"""
DROP = 'DROP FUNCTION IF EXISTS public.other(), "example"(integer);'
VIEW = """
CREATE OR REPLACE
VIEW "public"."attendance_summary"
WITH (security_invoker = true)
AS SELECT c.id FROM public.classes c
WHERE c.is_active AND c.is_study_space = FALSE;
"""


class MigrationTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.migrations = self.root / "supabase/migrations"
        (self.migrations / "down").mkdir(parents=True)
        self.git("init", "-q")
        self.write("001_legacy.sql", FUNCTION)
        self.write("002_old.sql", "SELECT 1;")
        self.write("down/002_old.sql", "SELECT 2;")
        self.git("add", ".")
        self.base = self.git("write-tree")

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True).strip()

    def write(self, name, sql):
        (self.migrations / name).write_text(sql, encoding="utf-8")

    def pair(self, forward, reverse="SELECT 1;", name="003_new.sql"):
        self.write(name, forward)
        self.write("down/" + name, reverse)

    def check(self, *errors):
        result = subprocess.run(
            [sys.executable, CHECK, self.base], cwd=self.root, capture_output=True, text=True
        )
        self.assertEqual(result.returncode, 1 if errors else 0, result.stderr)
        for message in errors:
            self.assertIn(message, result.stderr)

    def test_checks_staged_and_untracked_pairs_but_leaves_legacy_sql_alone(self):
        self.pair("BEGIN;" + FUNCTION + VERIFY + RELOAD + "COMMIT;", VIEW)
        self.git("add", ".")
        self.pair("BEGIN;" + VIEW + "COMMIT;", FUNCTION + "SELECT pg_notify('pgrst', 'reload schema');", "004_next.sql")
        self.check()

    def test_unknown_base_fails_closed(self):
        self.base = "missing-base"
        self.check("Cannot compare migration history")

    def test_changed_access_requires_replay_and_read_only_assertions(self):
        for statement in (
            "CREATE POLICY example ON students FOR SELECT USING (true);",
            "DROP POLICY example ON students;",
            "REVOKE ALL ON students FROM anon;",
            "ALTER TABLE students FORCE ROW LEVEL SECURITY;",
            "ALTER FUNCTION f() SECURITY DEFINER;" + RELOAD,
        ):
            with self.subTest(statement=statement):
                self.pair("BEGIN;" + statement + "COMMIT;")
                self.check("scripts/prod-security-check.sql", "SQL regression")
        for name in ("supabase/tests/access.sql", "scripts/prod-security-check.sql"):
            path = self.migrations.parents[1] / name
            path.parent.mkdir(exist_ok=True)
            path.write_text("SELECT 1;")
        self.check()

    def test_unstaged_restoration_cannot_mask_staged_mutations(self):
        self.write("002_old.sql", "SELECT 3;")
        self.pair(FUNCTION)
        self.git("add", ".")
        self.write("002_old.sql", "SELECT 1;")
        self.pair(FUNCTION + RELOAD)
        self.check("002_old.sql: migrations are append-only", "003_new.sql: staged and working SQL differ")

    def test_existing_edits_deletes_and_renames_are_rejected(self):
        self.write("002_old.sql", "SELECT 3;")
        (self.migrations / "down/002_old.sql").unlink()
        (self.migrations / "001_legacy.sql").rename(self.migrations / "003_new.sql")
        self.git("add", "-A")
        self.check(
            "001_legacy.sql: migrations are append-only",
            "migrations/002_old.sql: migrations are append-only",
            "down/002_old.sql: migrations are append-only",
        )

    def test_exact_pairs_and_consecutive_numbers(self):
        self.write("003_new.sql", "SELECT 1;")
        self.write("down/003_wrong.sql", "SELECT 1;")
        self.write("003_bad.down.sql", "SELECT 1;")
        self.pair("SELECT 1;", name="005_gap.sql")
        self.check(
            "missing matching supabase/migrations/down/003_new.sql",
            "missing matching supabase/migrations/003_wrong.sql",
            "expected [down/]NNN_name.sql",
            "expected migration number 004",
        )

    def test_duplicate_and_reused_numbers(self):
        self.pair("SELECT 1;")
        self.pair("SELECT 1;", name="003_twice.sql")
        self.check("003_twice.sql: expected migration number 004")
        self.pair("SELECT 1;", name="002_reused.sql")
        self.check("002_reused.sql: expected migration number 003")

    def test_empty_and_invalid_sql(self):
        self.pair("-- placeholder", "NOT VALID SQL;")
        self.check("empty migration", "invalid SQL")

    def test_reload_must_follow_last_change_in_each_direction(self):
        self.pair(RELOAD + FUNCTION + "-- " + RELOAD, FUNCTION + RELOAD + FUNCTION)
        self.check("migrations/003_new.sql: add NOTIFY", "down/003_new.sql: add NOTIFY")

    def test_rename_and_drop_need_a_reload(self):
        self.pair("ALTER FUNCTION f() RENAME TO g;", "DROP FUNCTION g();")
        self.check("migrations/003_new.sql: add NOTIFY", "down/003_new.sql: add NOTIFY")
        self.pair("BEGIN; ALTER FUNCTION f() RENAME TO g;" + RELOAD + "COMMIT;", "DROP FUNCTION g();" + RELOAD)
        self.check()

    def test_drop_and_recreate_must_share_a_transaction(self):
        self.pair(
            DROP + FUNCTION + RELOAD,
            "BEGIN;" + DROP + "COMMIT; BEGIN;" + FUNCTION + RELOAD + "COMMIT;",
        )
        self.check(
            "migrations/003_new.sql: drop and recreate public.example",
            "down/003_new.sql: drop and recreate public.example",
        )
        self.pair(
            "START TRANSACTION;" + DROP + FUNCTION + VERIFY + RELOAD + "END;",
            DROP + FUNCTION.replace("public.", "private.") + RELOAD,
        )
        self.check()

    def test_commit_and_chain_starts_a_different_transaction(self):
        self.pair("BEGIN; DROP ROUTINE example(); COMMIT AND CHAIN;" + FUNCTION + RELOAD + "COMMIT;")
        self.check("drop and recreate public.example")

    def test_explicit_transactions_must_be_balanced(self):
        self.pair("BEGIN;" + FUNCTION + RELOAD + "-- COMMIT;", "SELECT 'BEGIN'; END;")
        self.check("migrations/003_new.sql: missing COMMIT", "down/003_new.sql: unmatched COMMIT")
        self.pair("BEGIN; BEGIN; SELECT 1; COMMIT;", "BEGIN; SELECT 1; COMMIT AND CHAIN;")
        self.check("nested BEGIN", "down/003_new.sql: missing COMMIT")

    def test_one_transaction_covers_the_whole_forward_migration(self):
        for sql in (
            "SELECT 'BEGIN; COMMIT;';",
            "SELECT 1; BEGIN; SELECT 2; COMMIT;",
            "BEGIN; SELECT 1; COMMIT; SELECT 2;",
            "BEGIN; SELECT 1; COMMIT; BEGIN; SELECT 2; COMMIT;",
            "BEGIN; SELECT 1; COMMIT AND CHAIN; SELECT 2; COMMIT;",
        ):
            with self.subTest(sql=sql):
                self.pair(sql)
                self.check("entire forward migration in one BEGIN/COMMIT")

    def test_create_and_replace_need_a_final_verification_before_commit(self):
        for sql in (
            "CREATE TABLE example (id integer);",
            "ALTER TABLE example ADD COLUMN label text;",
            FUNCTION.replace("OR /* nested /* comment */ here */ REPLACE", "") + RELOAD,
            FUNCTION + RELOAD,
            VERIFY + FUNCTION + RELOAD,
            FUNCTION + VERIFY + "SELECT 1;" + RELOAD,
            FUNCTION + "DO $$ BEGIN /* ASSERT false; */ RAISE NOTICE 'RAISE EXCEPTION'; END $$;" + RELOAD,
        ):
            with self.subTest(sql=sql):
                self.pair("BEGIN;" + sql + "COMMIT;")
                self.check("final DO block with ASSERT or RAISE EXCEPTION")
        self.pair("BEGIN;" + FUNCTION + "DO $$ BEGIN ASSERT ; END $$;" + RELOAD + "COMMIT;")
        self.check("invalid PL/pgSQL verification block")

    def test_column_check_and_nested_function_check_with_schema_reload(self):
        self.pair("""
            BEGIN;
            ALTER TABLE example ADD COLUMN label text;
            DO $$ BEGIN
                IF NOT EXISTS (SELECT FROM information_schema.columns
                               WHERE table_name = 'example' AND column_name = 'label') THEN
                    RAISE EXCEPTION 'missing example.label';
                END IF;
            END $$;
            COMMIT;
        """)
        self.check()
        self.pair("BEGIN;" + FUNCTION + """
            DO $$
            DECLARE rpc regprocedure;
            BEGIN
                FOREACH rpc IN ARRAY ARRAY['public.example()'::regprocedure] LOOP
                    ASSERT (SELECT NOT prosecdef FROM pg_proc WHERE oid = rpc);
                END LOOP;
            END $$;
            SELECT pg_notify('pgrst', 'reload schema');
            COMMIT;
        """)
        self.check()

    def test_rolled_back_reload_cannot_satisfy_a_function_change(self):
        self.pair(
            FUNCTION + "BEGIN;" + RELOAD + "ROLLBACK;",
            FUNCTION + "BEGIN; SAVEPOINT s;" + RELOAD + "ROLLBACK TO s; COMMIT;",
        )
        self.check("migrations/003_new.sql: ROLLBACK", "down/003_new.sql: ROLLBACK")

    def test_savepoints_and_prepared_transactions_cannot_replace_a_commit(self):
        self.pair("SAVEPOINT s; RELEASE s;", "BEGIN; SELECT 1; PREPARE TRANSACTION 'pending';")
        self.check("savepoints require BEGIN", "two-phase transactions")
        self.pair("BEGIN; SAVEPOINT s; SELECT 1; RELEASE s; COMMIT;")
        self.check()

    def test_comments_and_quoted_bodies_are_not_statements(self):
        self.pair("BEGIN; /* " + FUNCTION + " */ SELECT $$" + VIEW + "$$; COMMIT;")
        self.check()
        self.pair(FUNCTION + "SELECT $$" + RELOAD + "$$;")
        self.check("add NOTIFY")

    def test_each_view_definition_needs_both_guards(self):
        unsafe = VIEW.replace("WITH (security_invoker = true)", "/* security_invoker = true */")
        missing = VIEW.replace("c.is_study_space = FALSE", "TRUE /* c.is_study_space = FALSE */")
        self.pair(unsafe + VIEW, missing.replace("OR REPLACE", ""))
        self.check("requires WITH (security_invoker = true)", "down/003_new.sql: attendance_summary requires WHERE")

    def test_view_options_cannot_be_weakened_after_creation(self):
        self.pair(
            VIEW + "ALTER VIEW attendance_summary RESET (security_invoker);",
            "ALTER VIEW public.attendance_summary SET (security_invoker = false);",
        )
        self.check(
            "migrations/003_new.sql: attendance_summary must keep",
            "down/003_new.sql: attendance_summary must keep",
        )

    def test_study_space_filter_must_be_a_required_condition(self):
        self.pair(VIEW.replace("AND", "OR"), VIEW.replace("= FALSE", "IS DISTINCT FROM FALSE"))
        self.check(
            "migrations/003_new.sql: attendance_summary requires WHERE",
            "down/003_new.sql: attendance_summary requires WHERE",
        )
        self.pair(
            "BEGIN;" + VIEW.replace("c.is_study_space = FALSE", "NOT c.is_study_space") + "COMMIT;",
            VIEW.replace("= FALSE", "IS FALSE"),
        )
        self.check()
