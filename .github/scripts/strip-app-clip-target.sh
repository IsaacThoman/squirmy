#!/usr/bin/env bash
# Strips the opt-in SquirmyClip target, installed guest sources, and SQUIRMY_APP_CLIP /
# SQUIRMY_GUEST_UI compilation conditions from a prebuilt Squirmy.xcodeproj/project.pbxproj.
#
#   strip-app-clip-target.sh <path/to/project.pbxproj>
#
# Used by the Apple apps workflow to compile the `#if !SQUIRMY_APP_CLIP` iOS app configuration
# incrementally against the already-built Pods and DerivedData without re-running prebuild.
set -euo pipefail

if [ "$#" -ne 1 ]; then
  echo "usage: $0 <path/to/project.pbxproj>" >&2
  exit 2
fi

pbxproj=$1
if [ ! -f "$pbxproj" ]; then
  echo "Missing Xcode project file: $pbxproj" >&2
  exit 1
fi

tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT

plutil -convert json -o "$tmp_dir/project.json" "$pbxproj"

python3 - "$tmp_dir/project.json" <<'PY'
import json
import os
import sys

path = sys.argv[1]
with open(path, "r", encoding="utf-8") as fh:
    project = json.load(fh)

objects = project["objects"]
root = objects[project["rootObject"]]

def find_unique(predicate, label):
    matches = [(uid, obj) for uid, obj in objects.items() if predicate(obj)]
    if len(matches) != 1:
        raise SystemExit(f"Expected 1 {label}, found {len(matches)}.")
    return matches[0]

app_id, app = find_unique(
    lambda o: o.get("isa") == "PBXNativeTarget" and o.get("name") == "Squirmy",
    "Squirmy target",
)
clip_target_id, _ = find_unique(
    lambda o: o.get("isa") == "PBXNativeTarget" and o.get("name") == "SquirmyClip",
    "SquirmyClip target",
)
_, clip_group = find_unique(
    lambda o: o.get("isa") == "PBXGroup"
    and (o.get("name") == "SquirmyClip" or o.get("path") == "SquirmyClip"),
    "SquirmyClip group",
)

clip_refs = set()
def collect_refs(group):
    for child_id in group.get("children", []):
        child = objects.get(child_id, {})
        if child.get("isa") == "PBXGroup":
            collect_refs(child)
        else:
            clip_refs.add(child_id)

collect_refs(clip_group)
if not clip_refs:
    raise SystemExit("SquirmyClip group contains no file references.")

# Remove SQUIRMY_APP_CLIP and SQUIRMY_GUEST_UI from every build configuration of the app target.
dropped_flags = {"SQUIRMY_APP_CLIP", "SQUIRMY_GUEST_UI"}
cfg_list = objects[app["buildConfigurationList"]]
for cfg_id in cfg_list["buildConfigurations"]:
    cfg = objects[cfg_id]
    settings = cfg.get("buildSettings", {})
    raw = settings.get("SWIFT_ACTIVE_COMPILATION_CONDITIONS")
    if raw is None:
        raise SystemExit(f"Missing SWIFT_ACTIVE_COMPILATION_CONDITIONS on Squirmy ({cfg.get('name')}).")
    if isinstance(raw, list):
        tokens = [part for entry in raw for part in str(entry).split() if part]
    else:
        tokens = [part for part in str(raw).split() if part]
    missing = dropped_flags - set(tokens)
    if missing:
        raise SystemExit(
            f"Expected {sorted(missing)} in Squirmy ({cfg.get('name')}) SWIFT_ACTIVE_COMPILATION_CONDITIONS."
        )
    kept = [token for token in tokens if token not in dropped_flags]
    settings["SWIFT_ACTIVE_COMPILATION_CONDITIONS"] = kept if isinstance(raw, list) else " ".join(kept)

# Remove installed guest sources from Squirmy's Sources phase and drop Embed App Clips.
removed_sources = []
remaining_sources = []
embed_phases_removed = 0
new_phases = []

for phase_id in app.get("buildPhases", []):
    phase = objects[phase_id]
    isa = phase.get("isa")
    if isa == "PBXCopyFilesBuildPhase" and phase.get("name") == "Embed App Clips":
        embed_phases_removed += 1
        continue
    if isa == "PBXSourcesBuildPhase":
        kept_files = []
        for bf_id in phase.get("files", []):
            file_ref_id = objects.get(bf_id, {}).get("fileRef")
            file_ref = objects.get(file_ref_id, {})
            file_path = file_ref.get("path") or file_ref.get("name") or ""
            basename = os.path.basename(file_path)
            if file_ref_id in clip_refs:
                removed_sources.append(basename)
            else:
                kept_files.append(bf_id)
                remaining_sources.append(basename)
        phase["files"] = kept_files
    new_phases.append(phase_id)

if "InstalledRemote.swift" not in removed_sources:
    raise SystemExit("Expected InstalledRemote.swift to be removed from Squirmy Sources.")
if "SquirmyReactHost.swift" not in remaining_sources:
    raise SystemExit("Expected SquirmyReactHost.swift to remain in Squirmy Sources.")
if embed_phases_removed != 1:
    raise SystemExit(f"Expected 1 Embed App Clips phase, removed {embed_phases_removed}.")
app["buildPhases"] = new_phases

# Remove SquirmyClip target dependency from Squirmy and from the project's target list.
def targets_clip(dep_id):
    dep = objects.get(dep_id, {})
    if dep.get("target") == clip_target_id:
        return True
    proxy = objects.get(dep.get("targetProxy"), {})
    return proxy.get("remoteGlobalIDString") == clip_target_id

orig_deps = app.get("dependencies", [])
app["dependencies"] = [dep_id for dep_id in orig_deps if not targets_clip(dep_id)]
if len(app["dependencies"]) == len(orig_deps):
    raise SystemExit("Expected Squirmy target dependency on SquirmyClip.")

root["targets"] = [tid for tid in root.get("targets", []) if tid != clip_target_id]

with open(path, "w", encoding="utf-8") as fh:
    json.dump(project, fh, indent=2)

print(
    f"Stripped SquirmyClip from {app_id}: removed {len(removed_sources)} guest source files, "
    f"Embed App Clips phase, and SQUIRMY_APP_CLIP/SQUIRMY_GUEST_UI flags."
)
PY

plutil -convert xml1 -o "$tmp_dir/project.pbxproj" "$tmp_dir/project.json"
plutil -lint "$tmp_dir/project.pbxproj" >/dev/null
mv "$tmp_dir/project.pbxproj" "$pbxproj"
