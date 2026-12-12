from copy import deepcopy
from pathlib import Path
import runpy
import unittest


check = runpy.run_path(str(Path(__file__).resolve().parents[1] / "check-xcodegen.py"))
differences = check["differences"]


class XcodeGenTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.spec = check["load_spec"]()
        pbx = check["IOS"] / "TAVAttendance.xcodeproj/project.pbxproj"
        cls.project = check["parse_project"](pbx.read_text())

    def test_current_project(self):
        self.assertEqual(list(differences(self.spec, self.project)), [])

    def test_dependabot_updates_must_reach_the_spec(self):
        spec = deepcopy(self.spec)
        spec["packages"]["Supabase"]["from"] = "2.53.0"
        spec["packages"]["OpenTelemetry"]["from"] = "2.5.0"
        self.assertCountEqual(list(differences(spec, self.project)), [
            "Supabase package URL or minimum version",
            "OpenTelemetry package URL or minimum version",
        ])

    def test_plist_types_and_release_overrides(self):
        spec = deepcopy(self.spec)
        app = spec["targets"]["TAVAttendance"]
        app["info"]["properties"]["ITSAppUsesNonExemptEncryption"] = 0
        app["settings"]["configs"]["Release"]["CODE_SIGN_STYLE"] = "Automatic"
        app["configFiles"]["Debug"] = "Other.xcconfig"
        self.assertCountEqual(list(differences(spec, self.project)), [
            "TAVAttendance Info.plist ITSAppUsesNonExemptEncryption",
            "TAVAttendance Release CODE_SIGN_STYLE",
            "TAVAttendance Debug xcconfig",
        ])

    def test_layout_lab_membership_cannot_mask_missing_app_source(self):
        project = deepcopy(self.project)
        objects = project["objects"]
        target = next(obj for obj in objects.values()
                      if obj["isa"] == "PBXNativeTarget" and obj["name"] == "TAVAttendance")
        phase = next(objects[ref] for ref in target["buildPhases"]
                     if objects[ref]["isa"] == "PBXSourcesBuildPhase")
        shared = next(ref for ref in phase["files"]
                      if objects[objects[ref]["fileRef"]]["path"] == "KioskRouter.swift")
        phase["files"].remove(shared)
        self.assertEqual(list(differences(self.spec, project)), ["TAVAttendance Swift sources"])

    def test_openstep_comments_and_quoted_object_ids(self):
        text = '''// heading
            { "TEMP_123" /* mixed */ = ( "https://example.org/a", b, );
              empty = {}; }'''
        self.assertEqual(check["parse_project"](text), {
            "TEMP_123": ["https://example.org/a", "b"], "empty": {},
        })
