"""Check native UI data access and the web lockfile without either native SDK."""

from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
# Swift and Kotlin share these comment and string delimiters. Preserve line numbers.
NON_CODE = re.compile(
    r'//[^\n]*|/\*.*?\*/|""".*?"""|"(?:\\.|[^"\\])*"|'
    r"'(?:\\.|[^'\\])*'",
    re.DOTALL,
)
QUERY = re.compile(
    r"\b(?:db|client|supabase|postgrest)\s*\??\.\s*(?:from|rpc)\s*\("
    r"|\.\s*rpc\s*\("
    r"|\b(?!storage\b)\w+\s*\.\s*from\s*\([^)]*\)\s*\.\s*(?:select|insert|upsert|update|delete)\b"
    r"|\bimport\s+io\.github\.jan\.supabase\.postgrest\.(?:from\b|postgrest\b|rpc\b|\*)"
)
SWIFT_UI = re.compile(r"\b(?:struct|class|enum)\s+\w+[^{};]*:\s*(?:SwiftUI\.)?(?:App|View|ViewModifier)\b")
COMPOSE_UI = re.compile(r"@(?:androidx\.compose\.runtime\.)?Composable\b|\bsetContent\s*\{")


def violations(root=ROOT):
    views = set(root.glob("iOS/TAVAttendance/**/*.swift"))
    screens = set(root.glob("Android/app/src/main/**/*.kt"))
    for path in sorted(views | screens):
        source = path.read_text(encoding="utf-8")
        code = NON_CODE.sub(lambda m: " " + "\n" * m[0].count("\n"), source)
        if path in views:
            if re.search(r"\bimport\s+(?:\w+\s+)?CoreNFC\b", code):
                yield f"{path.relative_to(root)}: The arrival station owns card reading."
            if "Views" not in path.parts and not SWIFT_UI.search(code):
                continue
        elif ("screens" not in path.parts and not path.stem.endswith("Screen")
              and not COMPOSE_UI.search(code)):
            continue
        match = QUERY.search(code)
        if match:
            line = code.count("\n", 0, match.start()) + 1
            target = "an AttendanceService extension" if path in views else "data/service"
            yield f"{path.relative_to(root)}:{line}: Move Supabase queries to {target}."

    for path in [root / "iOS/project.yml", *root.glob("iOS/TAVAttendance/**/*.entitlements")]:
        if path.is_file() and "com.apple.developer.nfc.readersession" in path.read_text():
            yield f"{path.relative_to(root)}: Unexpected NFC entitlement on the tap-name kiosk."

    project = root / "iOS/TAVAttendance.xcodeproj/project.pbxproj"
    if project.exists():
        pbx = project.read_text(encoding="utf-8")
        for path in sorted(root.glob("iOS/TAVAttendance*/**/*.swift")):
            if f"{path.name} in Sources" not in pbx:
                yield f"{path.relative_to(root)}: Missing from Xcode sources. Regenerate with XcodeGen."

    if not (root / "web/bun.lock").is_file():
        yield "web/bun.lock is required. Run bun install in web/ and commit the lockfile."
    for name in ("package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb"):
        if (root / "web" / name).exists():
            yield f"web/{name}: Use Bun and web/bun.lock."


if __name__ == "__main__":
    errors = list(violations())
    if errors:
        sys.exit("\n".join(errors))
