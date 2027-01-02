#!/bin/sh
# Type-checks the whole app against the iOS SDK. Needs no simulator.
cd "$(dirname "$0")/.." || exit 1
find OpenGBR -name '*.swift' -print0 | xargs -0 xcrun swiftc -typecheck -swift-version 5 \
  -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" -target arm64-apple-ios17.0-simulator 2>&1 | grep -E 'error:|warning:' | sort -u
