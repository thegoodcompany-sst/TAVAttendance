from pathlib import Path
import runpy
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "check-boundaries.py"
violations = runpy.run_path(str(SCRIPT))["violations"]
IOS = "iOS/TAVAttendance/Views/Roster.swift"
ANDROID = "Android/app/src/main/java/com/example/tavattendance/screens/Roster.kt"


class BoundaryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.write("web/bun.lock", "")

    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)

    def test_native_database_access(self):
        for path, code in [
            (IOS, 'try await SupabaseManager.shared.client\n.from("result_slips").insert(row)'),
            (IOS, 'try await db /* request */ .rpc("get_my_classes").execute()'),
            (ANDROID, 'val rows = backend.from(table)\n.select { }'),
            (ANDROID, 'import io.github.jan.supabase.postgrest.from as table'),
            (ANDROID.replace("screens/Roster", "auth/LoginScreen"), 'db.from(table).update(payload)'),
            (ANDROID.replace("screens/Roster", "auth/BiometricGate"),
             '@Composable fun Lock() { api.rpc("check") }'),
            (ANDROID.replace("screens/Roster", "MainActivity"),
             'setContent { api.rpc("check") }'),
            (IOS.replace("Views/Roster", "Demo/Overlay"),
             'struct Overlay: SwiftUI.View { func reload() { backend.rpc("read") } }'),
            (IOS.replace("Views/Roster", "App"), 'struct Centre: App { let user = db.from("profiles") }'),
        ]:
            with self.subTest(code=code):
                self.write(path, code)
                self.assertIn(f"{path}:1:", next(violations(self.root)))
                (self.root / path).unlink()

    def test_native_services_auth_and_unrelated_from_calls(self):
        self.write(IOS, '''// db.from(table)
            Text("client.rpc()")
            db.storage.from("photos").update(path, data: photo)
        ''')
        self.write(ANDROID, '''/* import io.github.jan.supabase.postgrest.from */
            val user = SupabaseClient.client.auth.currentUserOrNull()
            val manager = BiometricManager.from(context)
        ''')
        self.write(IOS.replace("Views", "Services"), 'db.from("classes").select()')
        self.write(ANDROID.replace("screens", "data/service"), 'db.from("classes").select()')
        self.assertEqual(list(violations(self.root)), [])

    def test_requires_bun_lock_only(self):
        (self.root / "web/bun.lock").unlink()
        self.write("web/package-lock.json", "")
        self.write("web/yarn.lock", "")
        self.assertEqual(len(list(violations(self.root))), 3)

    def test_ios_does_not_take_over_the_card_reader(self):
        self.write(IOS, '// import CoreNFC\nlet text = "import CoreNFC"')
        self.assertEqual(list(violations(self.root)), [])
        self.write(IOS.replace("Views", "Services"), "@preconcurrency import CoreNFC")
        self.write("iOS/TAVAttendance/App.entitlements", "<key>com.apple.developer.nfc.readersession.formats</key>")
        self.assertEqual(len(list(violations(self.root))), 2)

    def test_new_swift_files_are_in_the_generated_project(self):
        pbx = "iOS/TAVAttendance.xcodeproj/project.pbxproj"
        self.write(IOS, "struct Roster: View {}")
        self.write(pbx, "/* Roster.swift */")
        self.assertIn("Regenerate with XcodeGen", next(violations(self.root)))
        self.write(pbx, "/* Roster.swift in Sources */")
        self.assertEqual(list(violations(self.root)), [])
