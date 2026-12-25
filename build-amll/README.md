# AMLL integration

This directory contains the source for Rika’s AMLL bridge. Its build entry point is `build.mjs`. Install this directory’s locked dependencies before rebuilding. See the repository’s third-party notices and the bundled AMLL license.

RIKA 2.0.3 has local AMLL changes. The source changes are in src/bridge.jsx and patch-core.mjs; the build hook applies the patch to the pinned upstream core before bundling. The checked-in vendor/amll-full/amll-full.js is the distributed bundle.
