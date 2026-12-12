"""Check the working tree against a Git base from the repository root (pglast==7.25)."""

import argparse
from pathlib import Path
import re
import subprocess
import sys

from pglast import ast, enums, parse_plpgsql, parse_sql, parser
from pglast.enums import TransactionStmtKind as Tx
from pglast.stream import RawStream


MIGRATIONS = Path("supabase/migrations")
DOWN = MIGRATIONS / "down"
NAME = re.compile(r"[0-9]{3}_[a-z0-9][a-z0-9_]*\.sql")
RELOADS = (
    parse_sql("NOTIFY pgrst, 'reload schema'")[0].stmt,
    parse_sql("SELECT pg_notify('pgrst', 'reload schema')")[0].stmt,
)
FUNCTION_KINDS = (enums.ObjectType.OBJECT_FUNCTION, enums.ObjectType.OBJECT_ROUTINE)
PG_ERROR = 21  # PostgreSQL elog level for RAISE EXCEPTION in pglast 7.25.


def sql_paths(*args, paths=(MIGRATIONS,)):
    output = subprocess.check_output(["git", *args, "--", *paths], text=True)
    return {Path(name) for name in output.split("\0") if name.lower().endswith(".sql")}


def class_aliases(source):
    if isinstance(source, ast.JoinExpr):
        yield from class_aliases(source.larg)
        yield from class_aliases(source.rarg)
    elif isinstance(source, ast.RangeVar) and source.relname == "classes":
        yield source.alias.aliasname if source.alias else source.relname


def excludes_study_space(expr, aliases):
    def flag(node):
        if not isinstance(node, ast.ColumnRef):
            return False
        fields = node.fields
        return fields[-1] == ast.String(sval="is_study_space") and (
            len(fields) == 1 or fields[-2].sval in aliases
        )

    match expr:
        case ast.BoolExpr(boolop=enums.BoolExprType.AND_EXPR, args=args):
            return any(excludes_study_space(arg, aliases) for arg in args)
        case ast.BoolExpr(boolop=enums.BoolExprType.NOT_EXPR, args=args):
            return flag(args[0])
        case ast.BooleanTest(booltesttype=enums.BoolTestType.IS_FALSE, arg=arg):
            return flag(arg)
        case ast.A_Expr(
            kind=enums.A_Expr_Kind.AEXPR_OP, name=(ast.String(sval="="),), lexpr=left, rexpr=right
        ):
            false = ast.A_Const(isnull=False, val=ast.Boolean(boolval=False))
            return (flag(left) and right == false) or (flag(right) and left == false)
    return False


def changes_function(stmt):
    match stmt:
        case ast.CreateFunctionStmt(is_procedure=False):
            return True
        case ast.AlterFunctionStmt(objtype=kind) | ast.DropStmt(removeType=kind):
            return kind in FUNCTION_KINDS
        case ast.RenameStmt(renameType=kind) | ast.AlterObjectSchemaStmt(objectType=kind):
            return kind in FUNCTION_KINDS
    return False


def function_name(parts):
    # Match signature changes too. Unqualified TAVA RPCs live in public.
    name = tuple(part.sval for part in parts)
    return ("public", *name) if len(name) == 1 else name


def check_transactions(path, statements):
    transaction = None
    committed = []
    dropped = {}
    for index, raw in enumerate(statements):
        stmt = raw.stmt
        if isinstance(stmt, ast.TransactionStmt):
            match stmt.kind:
                case Tx.TRANS_STMT_BEGIN | Tx.TRANS_STMT_START:
                    if transaction is not None:
                        yield f"{path}: nested BEGIN does not start a new transaction"
                    transaction = index
                case Tx.TRANS_STMT_COMMIT:
                    if transaction is None:
                        yield f"{path}: unmatched COMMIT"
                    committed.append((transaction, index))
                    transaction = index if stmt.chain else None
                case Tx.TRANS_STMT_SAVEPOINT | Tx.TRANS_STMT_RELEASE:
                    if transaction is None:
                        yield f"{path}: savepoints require BEGIN"
                case Tx.TRANS_STMT_ROLLBACK | Tx.TRANS_STMT_ROLLBACK_TO:
                    yield f"{path}: ROLLBACK can discard changes or schema reloads"
                    return
                case _:
                    yield f"{path}: two-phase transactions cannot be verified in one migration"
                    return
        elif isinstance(stmt, ast.DropStmt) and stmt.removeType in FUNCTION_KINDS:
            for obj in stmt.objects:
                dropped.setdefault(function_name(obj.objname), transaction)
        elif isinstance(stmt, ast.CreateFunctionStmt) and not stmt.is_procedure:
            name = function_name(stmt.funcname)
            if name in dropped:
                start = dropped.pop(name)
                if start is None or start != transaction:
                    yield f"{path}: drop and recreate {'.'.join(name)} in the same BEGIN/COMMIT"
    if transaction is not None:
        yield f"{path}: missing COMMIT at end of migration"
    if path.parent == MIGRATIONS and committed != [(0, len(statements) - 1)]:
        yield f"{path}: wrap the entire forward migration in one BEGIN/COMMIT"


def needs_verification(stmt):
    match stmt:
        case ast.CreateStmt() | ast.CreateFunctionStmt(is_procedure=False):
            return True
        case ast.AlterTableStmt(cmds=cmds):
            return any(cmd.subtype == enums.AlterTableType.AT_AddColumn for cmd in cmds)
    return False


def has_assertion(node):
    if isinstance(node, list):
        return any(map(has_assertion, node))
    if not isinstance(node, dict):
        return False
    return (
        "PLpgSQL_stmt_assert" in node
        or node.get("PLpgSQL_stmt_raise", {}).get("elog_level") == PG_ERROR
        or any(map(has_assertion, node.values()))
    )


def check_verification(path, statements):
    if not any(needs_verification(raw.stmt) for raw in statements):
        return
    final = next((raw.stmt for raw in reversed(statements[:-1]) if raw.stmt not in RELOADS), None)
    if isinstance(final, ast.DoStmt):
        try:
            if has_assertion(parse_plpgsql(RawStream()(final))):
                return
        except parser.ParseError:
            yield f"{path}: invalid PL/pgSQL verification block"
            return
    yield f"{path}: verify new columns and functions in a final DO block with ASSERT or RAISE EXCEPTION"


def disables_invoker(action):
    if action.subtype not in (
        enums.AlterTableType.AT_SetRelOptions, enums.AlterTableType.AT_ResetRelOptions
    ):
        return False
    return any(
        option.defname == "security_invoker" and option.arg != ast.String(sval="true")
        for option in action.def_
    )


def changes_access(stmt):
    match stmt:
        case ast.CreatePolicyStmt() | ast.AlterPolicyStmt() | ast.GrantStmt() | ast.GrantRoleStmt():
            return True
        case ast.DropStmt(removeType=enums.ObjectType.OBJECT_POLICY):
            return True
        case ast.AlterTableStmt(cmds=cmds):
            return any(cmd.subtype.name.endswith("RowSecurity") for cmd in cmds)
        case ast.CreateFunctionStmt(options=options) | ast.AlterFunctionStmt(actions=options):
            return any(option.defname == "security" for option in options or ())
    return False


def check_access_tests(base):
    paths = ("scripts/prod-security-check.sql", "supabase/tests")
    files = sql_paths("diff", "--name-only", "--no-renames", "-z", "--end-of-options", base, paths=paths)
    files |= sql_paths("ls-files", "--others", "--exclude-standard", "-z", paths=paths)
    if Path(paths[0]) not in files or not Path(paths[0]).is_file():
        yield "Update scripts/prod-security-check.sql for changed access rules"
    if not any(path.parent == Path(paths[1]) and path.is_file() for path in files):
        yield "Add a SQL regression in supabase/tests for changed access rules"


def check_sql(path, statements):
    if not statements:
        yield f"{path}: empty migration"
        return

    yield from check_transactions(path, statements)
    if path.parent == MIGRATIONS:
        yield from check_verification(path, statements)
    needs_reload = False
    for raw in statements:
        stmt = raw.stmt
        if changes_function(stmt):
            needs_reload = True
        elif stmt in RELOADS:
            needs_reload = False
        elif isinstance(stmt, ast.ViewStmt) and stmt.view.relname == "attendance_summary":
            if not any(
                option.defname == "security_invoker" and option.arg == ast.String(sval="true")
                for option in stmt.options or ()
            ):
                yield f"{path}: attendance_summary requires WITH (security_invoker = true)"
            aliases = {
                name for source in stmt.query.fromClause or () for name in class_aliases(source)
            }
            if not aliases or not excludes_study_space(stmt.query.whereClause, aliases):
                yield f"{path}: attendance_summary requires WHERE classes.is_study_space = FALSE"
        elif isinstance(stmt, ast.AlterTableStmt) and stmt.relation.relname == "attendance_summary":
            if any(disables_invoker(action) for action in stmt.cmds):
                yield f"{path}: attendance_summary must keep security_invoker = true"
    if needs_reload:
        yield f"{path}: add NOTIFY pgrst, 'reload schema'; after the last function change"


def check_migrations(base):
    if not MIGRATIONS.is_dir():
        yield f"{MIGRATIONS} is missing. Run from the repository root."
        return
    existing = sql_paths("ls-tree", "-rz", "--name-only", "--end-of-options", base)
    options = ("--name-only", "-z", "--no-renames", "--end-of-options", base)
    staged = sql_paths("diff", "--cached", *options)
    for path in sorted((staged - existing) & sql_paths("diff", "--name-only", "-z", "--no-renames")):
        yield f"{path}: staged and working SQL differ, check both before committing"
    changed = staged | sql_paths("diff", *options)
    changed |= sql_paths("ls-files", "-z", "--others", "--exclude-standard")
    for path in sorted(changed & existing):
        yield f"{path}: migrations are append-only, add a new numbered pair"

    next_number = 1 + max(
        (int(path.name[:3]) for path in existing if path.parent == MIGRATIONS),
        default=0,
    )
    added = changed - existing
    access_changed = False
    for path in sorted(added):
        if path.parent not in (MIGRATIONS, DOWN) or not NAME.fullmatch(path.name):
            yield f"{path}: expected [down/]NNN_name.sql"
            continue
        if path.parent == MIGRATIONS:
            if int(path.name[:3]) != next_number:
                yield f"{path}: expected migration number {next_number:03d}"
            next_number += 1
            partner = DOWN / path.name
        else:
            partner = MIGRATIONS / path.name
        if partner not in added:
            yield f"{path}: missing matching {partner}"
        if path.is_symlink() or not path.is_file():
            yield f"{path}: expected a regular SQL file"
        else:
            try:
                statements = parse_sql(path.read_text(encoding="utf-8"))
            except parser.ParseError:
                yield f"{path}: invalid SQL"
                continue
            if path.parent == MIGRATIONS and any(changes_access(raw.stmt) for raw in statements):
                access_changed = True
            yield from check_sql(path, statements)
    if access_changed:
        yield from check_access_tests(base)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("base", nargs="?", default="HEAD", help="base commit (default HEAD)")
    try:
        errors = list(check_migrations(cli.parse_args().base))
    except subprocess.CalledProcessError:
        sys.exit("Cannot compare migration history. Check that the Git base is available.")
    if errors:
        sys.exit("\n".join(errors))
    print("Migration checks passed.")
