#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ "$(uname -s)" != Darwin ]; then
    echo 'Creating the signed iPhone app requires macOS and Xcode. The web extension can be built with npm run build:safari on any platform.' >&2
    exit 1
fi
bundle_id=${1:-com.example.Locoloader}
node scripts/build.mjs safari
# Xcode 26 renamed the converter. Both names produce Apple's containing app
# and Safari extension targets, avoiding a hand-maintained Xcode project.
if xcrun --find safari-web-extension-packager >/dev/null 2>&1; then
    packager=safari-web-extension-packager
else
    packager=safari-web-extension-converter
fi
xcrun "$packager" dist/safari \
    --project-location safari \
    --app-name Locoloader \
    --bundle-identifier "$bundle_id" \
    --swift --ios-only --no-open --no-prompt
printf '\nOpen the generated project in safari/Locoloader, choose your signing team for both targets, and run the iOS app on your iPhone.\n'
