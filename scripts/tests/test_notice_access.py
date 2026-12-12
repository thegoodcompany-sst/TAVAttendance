from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[2]
ANDROID = ROOT / "Android/app/src/main/java/com/example/tavattendance"
IOS = ROOT / "iOS/TAVAttendance/Views"
WEB = ROOT / "web"


def source(path):
    text = re.sub(r"//[^\n]*|/\*.*?\*/", "", path.read_text(), flags=re.S)
    return re.sub(r"\s+", " ", text)


class NoticeAccessTests(unittest.TestCase):
    def test_web_sign_in_links_to_the_notice_body(self):
        self.assertIn("<AuthShell>", source(WEB / "app/login/page.tsx"))
        self.assertRegex(
            source(WEB / "components/auth/shell.tsx"),
            r'<Link\b[^>]*href="/privacy"[^>]*>\s*Data Protection Notice\s*</Link>',
        )
        page = source(WEB / "app/privacy/page.tsx")
        self.assertIn("await getPrivacyNotice()", page)
        self.assertIn("{notice.body}", page)

    def test_ios_sign_in_opens_the_notice_body(self):
        login = source(IOS / "Auth/LoginView.swift")
        self.assertIn('Button("Privacy Notice") { showingPrivacy = true }', login)
        self.assertIn(".sheet(isPresented: $showingPrivacy) { PrivacyNoticeView()", login)
        page = source(IOS / "PrivacyNoticeView.swift")
        self.assertIn(".fetchPrivacyNotice()", page)
        self.assertIn("Text(document.body)", page)

    def test_android_sign_in_opens_the_notice_body(self):
        login = source(ANDROID / "auth/LoginScreen.kt")
        self.assertRegex(
            login,
            r'TextButton\(onClick = \{[^}]*showNotice = true \}\) \{ Text\("Privacy Notice"\)',
        )
        self.assertIn("if (showNotice) PrivacyNoticeScreen(", login)
        page = source(ANDROID / "screens/PrivacyNoticeScreen.kt")
        self.assertIn(".fetchPrivacyNotice()", page)
        self.assertIn("Text(currentDoc.body", page)
