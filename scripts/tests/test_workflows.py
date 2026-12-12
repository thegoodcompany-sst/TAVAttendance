"""Check repository automation offline. Never execute workflow commands."""

from copy import deepcopy
import json
from pathlib import Path
import re
import shlex
import subprocess
import unittest
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parents[2]
PROTECTED = {"remote-security.yml": "push", "advisors.yml": "schedule"}
CREDENTIALS = {"TAVA_DB_URL", "SUPABASE_DB_PASSWORD", "SUPABASE_ACCESS_TOKEN"}
SECRET_NAME = r"(?:" + "|".join(CREDENTIALS) + r")\b"
SECRET_VAR = re.compile(r"\$\{?" + SECRET_NAME)
SECRET_EXPR = re.compile(
    r"\b(?:secrets|env)\s*(?:\.|\[)\s*[\\'\"]*" + SECRET_NAME
    + r"|\btoJSON\(\s*(?:secrets|env)\s*\)", re.I
)


def workflows():
    for path in sorted((ROOT / ".github/workflows").iterdir()):
        if path.suffix not in {".yaml", ".yml"}:
            continue
        data = json.loads(subprocess.check_output(
            ["ruby", "-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"],
            input=path.read_bytes(), stderr=subprocess.DEVNULL, timeout=15,
        ))
        # Ruby's YAML 1.1 parser reads an unquoted 'on' as the boolean true.
        if "true" in data:
            data["on"] = data.pop("true")
        yield path.name, data


def commands(script):
    # shlex consumes the newline after a comment. Keep a second command boundary
    # so --local on a subsequent line cannot qualify a preceding reset.
    script = script.replace("\\\n", "").replace("\n", "\n\n")
    lexer = shlex.shlex(script, posix=True, punctuation_chars=";&|()\n")
    lexer.whitespace = " \t\r"
    lexer.whitespace_split = True
    words = []
    for word in lexer:
        if re.fullmatch(r"[;&|()\n]+", word):
            if words:
                yield words
                words = []
        else:
            words.append(word)
    if words:
        yield words


def contains_remote_url(text):
    return any(urlsplit(url).hostname not in {"127.0.0.1", "localhost", "::1"}
               for url in re.findall(r"postgres(?:ql)?://[^\s'\"\\]+", text, re.I))


def shell_issues(script):
    for words in commands(script):
        for i, word in enumerate(words):
            if contains_remote_url(word):
                yield "Non-local database URL in a command."
            if SECRET_VAR.search(word):
                # Bash presence checks do not pass the value to an external command.
                if words[i - 2:i] not in (["[", "-z"], ["[[", "-z"]):
                    yield "Keep database credentials out of command arguments."
            if re.fullmatch(r"(?:.*/)?supabase(?:@\S+)?", word):
                args = words[i + 1:]
                if "db" not in args:
                    continue
                if "push" in args:
                    yield "Do not automate supabase db push."
                if "reset" in args and ("--local" not in args or any(
                    flag.startswith(("--linked", "--db-url", "--local="))
                    or "$" in flag or flag == "--" for flag in args
                )):
                    yield "Use supabase db reset --local without a remote target."
            if word in {"bash", "sh"} and len(words) > i + 2 and words[i + 1] == "-c":
                yield from shell_issues(words[i + 2])
            for nested in re.findall(r"\$\(([^()]*)\)", word):
                yield from shell_issues(nested)


def literal_commands(source):
    # Direct command strings and contiguous argv literals, including Node's
    # spawn("supabase", ["db", ...]). Dynamic commands need human review.
    literal = r"""(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`)"""
    for group in re.finditer(rf"{literal}(?:\s*,\s*\[?\s*{literal})*", source):
        if "supabase" in group[0]:
            yield " ".join(word[1:-1] for word in re.findall(literal, group[0]))


class WorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workflows = dict(workflows())

    def test_production_checks_run_only_on_main_with_environment_secrets(self):
        self.assertLessEqual(PROTECTED.keys(), self.workflows.keys())
        for name, workflow in self.workflows.items():
            if name in PROTECTED:
                trigger = PROTECTED[name]
                events = workflow["on"]
                self.assertTrue(events.get(trigger), name)
                self.assertLessEqual(set(events), {trigger, "workflow_dispatch"}, name)
                if trigger == "push":
                    self.assertEqual(events[trigger].get("branches"), ["main"])
            for job_id, job in workflow["jobs"].items():
                with self.subTest(workflow=name, job=job_id):
                    environment = job.get("environment")
                    if isinstance(environment, dict):
                        environment = environment.get("name")
                    if name not in PROTECTED:
                        self.assertNotEqual(str(environment).lower(), "production-security")
                        continue
                    self.assertEqual(environment, "production-security")
                    guard = job.get("if", "").strip().removeprefix("${{").removesuffix("}}")
                    self.assertRegex(guard.strip(), r"^github\.ref\s*==\s*'refs/heads/main'$")

    def test_only_protected_steps_receive_production_credentials_via_env(self):
        for name, workflow in self.workflows.items():
            # Remove allowed bindings from a copy. Check all remaining fields,
            # including workflow/job env, action inputs and inline expressions.
            remaining = deepcopy(workflow)
            if name in PROTECTED:
                bound = set()
                for job in remaining["jobs"].values():
                    for step in job["steps"]:
                        env = step.get("env", {})
                        for key in CREDENTIALS.intersection(env):
                            self.assertIn("run", step.keys(), name)
                            self.assertTrue(re.fullmatch(
                                r"\$\{\{\s*secrets\." + key + r"\s*\}\}", env.pop(key)
                            ), name)
                            bound.add(key)
                self.assertEqual(bound, CREDENTIALS, name)
            text = json.dumps(remaining)
            self.assertTrue(SECRET_EXPR.search(text) is None,
                            f"{name} uses production credentials outside the approved step env.")
            self.assertFalse(contains_remote_url(text), f"{name} contains a non-local database URL.")

    def test_external_actions_are_pinned_and_checkout_drops_credentials(self):
        for name, workflow in self.workflows.items():
            for job in workflow["jobs"].values():
                for item in [job, *job.get("steps", [])]:
                    action = item.get("uses", "")
                    if not action or action.startswith("./"):
                        continue
                    self.assertRegex(action, r"@[0-9a-f]{40}$", name)
                    if action.startswith("actions/checkout@"):
                        options = item.get("with", {})
                        self.assertIs(options.get("persist-credentials"), False, name)
                        if name in PROTECTED:
                            self.assertNotIn("ref", options.keys(), name)

    def test_workflow_shell_commands(self):
        for name, workflow in self.workflows.items():
            for job_id, job in workflow["jobs"].items():
                for index, step in enumerate(job.get("steps", []), 1):
                    with self.subTest(workflow=name, job=job_id, step=index):
                        self.assertEqual(list(shell_issues(step.get("run", ""))), [])

    def test_repository_scripts(self):
        files = subprocess.check_output([
            "git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--",
            "*.sh", "*.bash", "*.zsh", ".githooks/*", "package.json", "*/package.json",
            "scripts/*", "*/scripts/*", "supabase/tests/*.py", ":!scripts/tests/*",
        ], cwd=ROOT, text=True)
        for file in filter(None, files.split("\0")):
            with self.subTest(file=file):
                path = ROOT / file
                if path.name == "package.json":
                    scripts = json.loads(path.read_text()).get("scripts", {}).values()
                elif path.suffix in {".py", ".js", ".mjs", ".cjs", ".ts"}:
                    source = path.read_text()
                    self.assertFalse(contains_remote_url(source), "Non-local database URL in script.")
                    scripts = literal_commands(source)
                elif path.suffix in {"", ".sh", ".bash", ".zsh"} or ".githooks" in path.parts:
                    scripts = [path.read_text()]
                else:
                    continue
                for script in scripts:
                    self.assertEqual(list(shell_issues(script)), [])

    def test_command_boundaries_and_quoted_arguments(self):
        for script in [
            "supabase db reset # --local\nsupabase db lint --local",
            "supabase db reset && supabase db lint --local",
            'npx "supabase@2" db reset --local \\\n  --db-url="$URL"',
            'supabase --linked db "reset" --local',
            "bash -c 'supabase db push --local'",
            'out="$(supabase db reset)"',
            'psql "postgresql://example.invalid/database"',
            'psql "$TAVA_DB_URL"',
            'supabase link --password="${SUPABASE_DB_PASSWORD}"',
        ]:
            with self.subTest(script=script):
                self.assertTrue(list(shell_issues(script)))
        self.assertEqual(list(shell_issues(
            '# supabase db push\nsupabase db reset \\\n  "--local" && supabase db diff --from linked --to local'
        )), [])

    def test_python_and_node_subprocess_literals(self):
        for source in [
            'subprocess.run(["supabase", "db",\n "reset"], check=True)',
            'spawn("supabase", ["db", "push"])',
            'exec("supabase db reset --linked")',
        ]:
            with self.subTest(source=source):
                self.assertTrue(any(list(shell_issues(cmd)) for cmd in literal_commands(source)))
