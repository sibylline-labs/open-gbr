#!/bin/sh
# Runs the state-rule tests on the Mac. Core is Foundation-only, so no simulator is needed.
# The package lives in the user cache so repeat runs are incremental.
root="$(cd "$(dirname "$0")/.." && pwd)"; pkg="$HOME/Library/Caches/opengbr-core-tests"
mkdir -p "$pkg/Sources" "$pkg/Tests"
ln -sfn "$root/OpenGBR/Core" "$pkg/Sources/OpenGBR"; ln -sfn "$root/OpenGBRTests" "$pkg/Tests/OpenGBRTests"
[ -f "$pkg/Package.swift" ] || cat > "$pkg/Package.swift" <<'P'
// swift-tools-version:5.9
import PackageDescription
let package = Package(name: "OpenGBR", platforms: [.macOS(.v14)],
    targets: [.target(name: "OpenGBR"), .testTarget(name: "OpenGBRTests", dependencies: ["OpenGBR"])])
P
out="$(swift test --package-path "$pkg" 2>&1)"; rc=$?
echo "$out" | grep -E 'error:|Executed|failed' | cut -c1-300 | sort -u | tail -n 30
exit $rc
