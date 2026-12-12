#!/usr/bin/env python3
"""Compare the XcodeGen settings and Swift inputs that CI actually builds."""

from collections import Counter
import json
from pathlib import Path
import plistlib
import re
import subprocess
import sys
from xml.parsers.expat import ExpatError


IOS = Path(__file__).resolve().parents[1] / "iOS"


def load_spec():
    return json.loads(subprocess.check_output(
        ["ruby", "-ryaml", "-rjson", "-e", "puts JSON.generate(YAML.safe_load(STDIN.read))"],
        input=(IOS / "project.yml").read_bytes(), stderr=subprocess.DEVNULL, timeout=15,
    ))


def parse_project(text):
    # Xcode's OpenStep plist uses strings, arrays and dictionaries. Object IDs
    # can change on each regeneration, so follow references and ignore comments.
    tokens = iter(t for t in re.findall(
        r'//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|[{}()=;,]|[^\s{}()=;,"]+', text, re.S
    ) if not t.startswith(("//", "/*")))

    def expect(symbol):
        if next(tokens) != symbol:
            raise ValueError

    def value(token):
        if token == "{":
            result = {}
            while (key := next(tokens)) != "}":
                key = key.strip('"')
                if key in result:
                    raise ValueError
                expect("=")
                result[key] = value(next(tokens))
                expect(";")
            return result
        if token == "(":
            items = []
            token = next(tokens)
            while token != ")":
                items.append(value(token))
                token = next(tokens)
                if token == ",":
                    token = next(tokens)
            return items
        return json.loads(token) if token.startswith('"') else token

    project = value(next(tokens))
    if next(tokens, None) is not None:
        raise ValueError
    return project


def swift_inputs(sources):
    for source in sources:
        path = IOS / source["path"]
        if path.is_file():
            yield path
            continue
        if not path.is_dir():
            raise ValueError
        excluded = [path / name for name in source.get("excludes", [])]
        for file in path.rglob("*.swift"):
            if not any(file == skip or skip in file.parents for skip in excluded):
                yield file


def differences(spec, project):
    objects = project["objects"]
    root = objects[project["rootObject"]]
    packages = [objects[key] for key in root["packageReferences"]]
    requirements = {p["repositoryURL"]: p["requirement"] for p in packages}
    if len(packages) != len(spec["packages"]):
        yield "package count"
    for name, package in spec["packages"].items():
        expected = {"kind": "upToNextMajorVersion", "minimumVersion": package["from"]}
        if requirements.get(package["url"]) != expected:
            yield f"{name} package URL or minimum version"

    paths = {}

    def collect_paths(ref, directory):
        obj = objects[ref]
        paths[ref] = directory / obj.get("path", "")
        for child in obj.get("children", []):
            collect_paths(child, paths[ref])

    collect_paths(root["mainGroup"], IOS)
    targets = {objects[key]["name"]: objects[key] for key in root["targets"]}
    if targets.keys() != spec["targets"].keys():
        yield "project targets"
    for name, target in spec["targets"].items():
        if name not in targets:
            continue
        generated = targets[name]
        sources = []
        for ref in generated["buildPhases"]:
            phase = objects[ref]
            if phase["isa"] == "PBXSourcesBuildPhase":
                sources.extend(paths[objects[key]["fileRef"]] for key in phase["files"])
        if Counter(sources) != Counter(swift_inputs(target["sources"])):
            yield f"{name} Swift sources"

        settings = target["settings"]
        base = dict(settings["base"], IPHONEOS_DEPLOYMENT_TARGET=target["deploymentTarget"])
        if info := target.get("info"):
            base["INFOPLIST_FILE"] = info["path"]
            plist = plistlib.loads((IOS / info["path"]).read_bytes())
            for key, expected in info["properties"].items():
                if json.dumps(plist.get(key), sort_keys=True) != json.dumps(expected, sort_keys=True):
                    yield f"{name} Info.plist {key}"

        configs = objects[generated["buildConfigurationList"]]["buildConfigurations"]
        if sorted(objects[key]["name"] for key in configs) != ["Debug", "Release"]:
            yield f"{name} build configurations"
        for key in configs:
            config = objects[key]
            mode = config["name"]
            expected = {**base, **settings.get("configs", {}).get(mode, {})}
            for setting, value in expected.items():
                if config["buildSettings"].get(setting) != value:
                    yield f"{name} {mode} {setting}"
            config_file = objects.get(config.get("baseConfigurationReference"), {}).get("path")
            if config_file != target.get("configFiles", {}).get(mode):
                yield f"{name} {mode} xcconfig"


if __name__ == "__main__":
    try:
        spec = load_spec()
        pbx = IOS / f'{spec["name"]}.xcodeproj/project.pbxproj'
        drift = list(differences(spec, parse_project(pbx.read_text())))
    except (OSError, subprocess.SubprocessError, KeyError, ValueError, TypeError, AttributeError,
            ExpatError, plistlib.InvalidFileException, StopIteration, RecursionError):
        sys.exit("Cannot read iOS project inputs. Check Ruby, project.yml, plists and the Xcode project.")
    if drift:
        sys.exit("iOS project drift. Reconcile project.yml and run xcodegen generate in iOS.\n"
                 + "\n".join(drift))
    print("Xcode project matches declared packages, Swift sources, settings and plist properties.")
