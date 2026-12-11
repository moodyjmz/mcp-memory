# Changelog

## [4.2.0](https://github.com/moodyjmz/mcp-memory/compare/v4.1.0...v4.2.0) (2026-12-11)

### Features

* ✨ add memory_health, and catch memory.db up with its WAL at startup ([#142](https://github.com/moodyjmz/mcp-memory/issues/142)) ([60f300c](https://github.com/moodyjmz/mcp-memory/commit/60f300c79d1024e345168caeda62e71916e11885))

## [4.1.0](https://github.com/moodyjmz/mcp-memory/compare/v4.0.2...v4.1.0) (2026-12-10)

### Features

* ✨ add keyword search fused with vectors and dedup within a project ([#121](https://github.com/moodyjmz/mcp-memory/issues/121)) ([6fff58a](https://github.com/moodyjmz/mcp-memory/commit/6fff58a5735b00a62d0bca4fb8baf6cd3dec0925))

## [4.0.2](https://github.com/moodyjmz/mcp-memory/compare/v4.0.1...v4.0.2) (2026-11-05)

### Bug Fixes

* 🐛 declare zod and pin its string limits to code points ([#135](https://github.com/moodyjmz/mcp-memory/issues/135)) ([5a6c44e](https://github.com/moodyjmz/mcp-memory/commit/5a6c44e528151f6beeace1b2fc15c121a03cce3e)), references [#130](https://github.com/moodyjmz/mcp-memory/issues/130)

## [4.0.1](https://github.com/moodyjmz/mcp-memory/compare/v4.0.0...v4.0.1) (2026-09-30)

### Bug Fixes

* 🐛 heal unsearchable memories and make startup safe across processes ([9fd8481](https://github.com/moodyjmz/mcp-memory/commit/9fd84818df4fc73025c490fb8336566624a0c3fe))
* 🐛 load the embedding model once per process ([7f67317](https://github.com/moodyjmz/mcp-memory/commit/7f673178311721621d0fdc45df1945ce547c74e3))
* 🐛 never evict the memory that was just stored ([2b9f700](https://github.com/moodyjmz/mcp-memory/commit/2b9f700ee7bea1af0265a5aea9104c168e74f76e))
* 🐛 refuse to start on an invalid MEMORY_MAX_COUNT ([363138d](https://github.com/moodyjmz/mcp-memory/commit/363138d4afdf3eca3524f5a075d82abc4d9bc01b))
* 🐛 store vectors in SQLite so every session searches the same index ([3c0fa7c](https://github.com/moodyjmz/mcp-memory/commit/3c0fa7ce6e54be5e38adb2ecbb13912763a60cdb))

# [4.0.0](https://github.com/moodyjmz/mcp-memory/compare/v3.1.0...v4.0.0) (2026-09-30)

* fix!: 🔒 write memory_store_file notes only under a server-built path ([99f27ec](https://github.com/moodyjmz/mcp-memory/commit/99f27eccd4eff7973bd689a07dda85f2144ec301))

### Bug Fixes

* 🐛 log instead of crashing when owner-only permissions can't be applied ([7660c7d](https://github.com/moodyjmz/mcp-memory/commit/7660c7dd5e49364902ccaf40127b6ec29c1e75bf))
* 🐛 reject a relative MEMORY_FILES_DIR ([8ac9616](https://github.com/moodyjmz/mcp-memory/commit/8ac9616a7db1f4a1ef934788614b43a7359a76c5))
* 🔒 bound repo_unlink id and check numeric arguments in the limits test ([1f98fdd](https://github.com/moodyjmz/mcp-memory/commit/1f98fddde8039365658a9b89fe9c5a158e0e1d32))
* 🔒 cap the size of every tool argument ([3e0b7f1](https://github.com/moodyjmz/mcp-memory/commit/3e0b7f10396d8c2a0e9213eb712d95b273fa32e4))
* 🔒 reapply owner-only permissions to the data folder on every start ([afc0911](https://github.com/moodyjmz/mcp-memory/commit/afc0911f41a0dcd44cc7238df66760a4442ad2b7))

### BREAKING CHANGES

* memory_store_file takes `name` instead of `file_path`;
  `file_path` is now only a project hint.

# [3.1.0](https://github.com/moodyjmz/mcp-memory/compare/v3.0.2...v3.1.0) (2026-09-29)

### Features

* ✨ serve memory-use instructions through the MCP instructions field ([dd05e3b](https://github.com/moodyjmz/mcp-memory/commit/dd05e3b320d9bc6fb81861445de060573b959313)), closes [#112](https://github.com/moodyjmz/mcp-memory/issues/112)

## [3.0.2](https://github.com/moodyjmz/mcp-memory/compare/v3.0.1...v3.0.2) (2026-09-29)

### Bug Fixes

* 🐛 keep the host when the session-start hook normalises SSH remotes ([aff18a5](https://github.com/moodyjmz/mcp-memory/commit/aff18a5483a73067beb56142f8e11eb03efbeb71))
* 🐛 normalise explicitly passed project IDs ([5f5b255](https://github.com/moodyjmz/mcp-memory/commit/5f5b255387e78546c94cccb10783d2794cac9308))

## [3.0.1](https://github.com/moodyjmz/mcp-memory/compare/v3.0.0...v3.0.1) (2026-08-24)

# [3.0.0](https://github.com/moodyjmz/mcp-memory/compare/v2.6.4...v3.0.0) (2026-08-24)

* fix!: derive cm-findings location from org/repo instead of hardcoding repo-root ([8146600](https://github.com/moodyjmz/mcp-memory/commit/81466002f2a69940814bf5f5bdd39a0a6ad0d998)), closes [#84](https://github.com/moodyjmz/mcp-memory/issues/84)

### BREAKING CHANGES

* cm-findings/ no longer lives inside the repo. Existing
  per-repo cm-findings/ directories are not migrated automatically — move their
  contents to ~/cm-findings/<org>/<repo>/ by hand, then re-run `npm run setup`
  to pick up the updated hooks and CLAUDE.md instructions. See README.md's
  Upgrading section.

## [2.6.4](https://github.com/moodyjmz/mcp-memory/compare/v2.6.3...v2.6.4) (2026-08-17)

## [2.6.3](https://github.com/moodyjmz/mcp-memory/compare/v2.6.2...v2.6.3) (2026-08-17)

## [2.6.2](https://github.com/moodyjmz/mcp-memory/compare/v2.6.1...v2.6.2) (2026-08-17)

## [2.6.1](https://github.com/moodyjmz/mcp-memory/compare/v2.6.0...v2.6.1) (2026-08-17)

# [2.6.0](https://github.com/moodyjmz/mcp-memory/compare/v2.5.3...v2.6.0) (2026-06-26)


### Features

* **cm-findings:** add per-repo local investigation notes ([#83](https://github.com/moodyjmz/mcp-memory/issues/83)) ([ee3f3ed](https://github.com/moodyjmz/mcp-memory/commit/ee3f3ed8df48c7e923fc05bc4a76a2bdb7787b0e))

## [2.5.3](https://github.com/moodyjmz/mcp-memory/compare/v2.5.2...v2.5.3) (2026-06-25)


### Bug Fixes

* stop release bot firing on docs and dep-bump commits ([#78](https://github.com/moodyjmz/mcp-memory/issues/78)) ([1f5afe6](https://github.com/moodyjmz/mcp-memory/commit/1f5afe6ebcb6f76969e9ce3db5a5e517074dd5a5))

## [2.5.2](https://github.com/moodyjmz/mcp-memory/compare/v2.5.1...v2.5.2) (2026-06-25)

## [2.5.1](https://github.com/moodyjmz/mcp-memory/compare/v2.5.0...v2.5.1) (2026-06-25)

# [2.5.0](https://github.com/moodyjmz/mcp-memory/compare/v2.4.7...v2.5.0) (2026-06-25)


### Features

* add person category exempt from LRU eviction ([#76](https://github.com/moodyjmz/mcp-memory/issues/76)) ([de30f78](https://github.com/moodyjmz/mcp-memory/commit/de30f7892ad36f4b73f39e5d899be1bf8b5a2426))

## [2.4.7](https://github.com/moodyjmz/mcp-memory/compare/v2.4.6...v2.4.7) (2026-06-25)


### Bug Fixes

* **deps-dev:** Bump vitest from 4.1.7 to 4.1.8 ([#70](https://github.com/moodyjmz/mcp-memory/issues/70)) ([bf51e26](https://github.com/moodyjmz/mcp-memory/commit/bf51e265e131d3967813968eff39cb0082be693b))

## [2.4.6](https://github.com/moodyjmz/mcp-memory/compare/v2.4.4...v2.4.6) (2026-06-25)


### Bug Fixes

* **deps-dev:** Bump @vitest/coverage-v8 from 4.1.7 to 4.1.8 ([#69](https://github.com/moodyjmz/mcp-memory/issues/69)) ([1f00d3f](https://github.com/moodyjmz/mcp-memory/commit/1f00d3f4d0392e17c81524a088c6f230c01cf28d))
* **deps-dev:** Bump release-it from 20.0.1 to 20.2.0 ([#67](https://github.com/moodyjmz/mcp-memory/issues/67)) ([60921fc](https://github.com/moodyjmz/mcp-memory/commit/60921fcfdea459f4017771cef28b36c6f9f813b5))
* **deps-dev:** Bump vite from 8.0.14 to 8.0.16 ([#73](https://github.com/moodyjmz/mcp-memory/issues/73)) ([700da40](https://github.com/moodyjmz/mcp-memory/commit/700da4030f42691b1321cf589a313069abc54497))

## [2.4.5](https://github.com/moodyjmz/mcp-memory/compare/v2.4.4...v2.4.5) (2026-06-25)


### Bug Fixes

* **deps-dev:** Bump release-it from 20.0.1 to 20.2.0 ([#67](https://github.com/moodyjmz/mcp-memory/issues/67)) ([60921fc](https://github.com/moodyjmz/mcp-memory/commit/60921fcfdea459f4017771cef28b36c6f9f813b5))
* **deps-dev:** Bump vite from 8.0.14 to 8.0.16 ([#73](https://github.com/moodyjmz/mcp-memory/issues/73)) ([700da40](https://github.com/moodyjmz/mcp-memory/commit/700da4030f42691b1321cf589a313069abc54497))

## [2.4.4](https://github.com/moodyjmz/mcp-memory/compare/v2.4.3...v2.4.4) (2026-06-25)


### Bug Fixes

* **deps:** Bump hono from 4.12.18 to 4.12.26 ([#74](https://github.com/moodyjmz/mcp-memory/issues/74)) ([24728c3](https://github.com/moodyjmz/mcp-memory/commit/24728c3aeb08de2edba781866e7d69f6029fe5d5))

## [2.4.3](https://github.com/moodyjmz/mcp-memory/compare/v2.4.2...v2.4.3) (2026-06-25)


### Bug Fixes

* **deps-dev:** Bump @release-it/conventional-changelog ([3295ed1](https://github.com/moodyjmz/mcp-memory/commit/3295ed1cbd6af55a6f26fae20c7495e541445b09))
* **deps:** Bump tar from 7.5.13 to 7.5.16 ([#75](https://github.com/moodyjmz/mcp-memory/issues/75)) ([7aff793](https://github.com/moodyjmz/mcp-memory/commit/7aff793af9fdab57c0fc2f9a95234cf4c45ef89d))

## [2.4.2](https://github.com/moodyjmz/mcp-memory/compare/v2.4.1...v2.4.2) (2026-05-28)


### Bug Fixes

* **deps:** Bump better-sqlite3 from 12.8.0 to 12.10.0 ([b7e26c4](https://github.com/moodyjmz/mcp-memory/commit/b7e26c45281aca17dae61838dffea588a74e1d11))

## [2.4.1](https://github.com/moodyjmz/mcp-memory/compare/v2.4.0...v2.4.1) (2026-05-28)


### Bug Fixes

* **deps:** Bump onnxruntime-node from 1.25.1 to 1.26.0 ([dc7d049](https://github.com/moodyjmz/mcp-memory/commit/dc7d049d4d6029da6ee74e3b9edcca1e4f1c81a7))

# [2.4.0](https://github.com/moodyjmz/mcp-memory/compare/v2.3.16...v2.4.0) (2026-05-28)


### Features

* auto-scan .claude/, git-aware project_summary, and memory_store_file ([e3bf39c](https://github.com/moodyjmz/mcp-memory/commit/e3bf39c374e034e7c55552a1517660a87aa12704))

## [2.3.16](https://github.com/moodyjmz/mcp-memory/compare/v2.3.15...v2.3.16) (2026-05-27)


### Bug Fixes

* **deps-dev:** Bump @vitest/coverage-v8 from 4.1.5 to 4.1.7 ([426472e](https://github.com/moodyjmz/mcp-memory/commit/426472ef803b39e6efe9f5989abdd98e33fbd139))

## [2.3.15](https://github.com/moodyjmz/mcp-memory/compare/v2.3.14...v2.3.15) (2026-05-27)


### Bug Fixes

* **deps-dev:** Bump @types/node from 25.6.0 to 25.9.1 ([f03f838](https://github.com/moodyjmz/mcp-memory/commit/f03f838f4365d6ad8f151f474ce6a8211e868a46))

## [2.3.14](https://github.com/moodyjmz/mcp-memory/compare/v2.3.13...v2.3.14) (2026-05-27)


### Bug Fixes

* add [skip ci] to release commit to prevent workflow loop ([51f88fe](https://github.com/moodyjmz/mcp-memory/commit/51f88feb384b895d22510ade0a63b47af8554cbe))
* **deps:** Bump vectra from 0.12.3 to 0.15.0 ([13333d5](https://github.com/moodyjmz/mcp-memory/commit/13333d5f33993affd64d7463cd38f87dd1f673ab))

## [2.3.13](https://github.com/moodyjmz/mcp-memory/compare/v2.3.12...v2.3.13) (2026-05-27)

## [2.3.12](https://github.com/moodyjmz/mcp-memory/compare/v2.3.11...v2.3.12) (2026-05-27)

## [2.3.11](https://github.com/moodyjmz/mcp-memory/compare/v2.3.10...v2.3.11) (2026-05-27)

## [2.3.10](https://github.com/moodyjmz/mcp-memory/compare/v2.3.9...v2.3.10) (2026-05-27)

## [2.3.9](https://github.com/moodyjmz/mcp-memory/compare/v2.3.8...v2.3.9) (2026-05-27)

## [2.3.8](https://github.com/moodyjmz/mcp-memory/compare/v2.3.7...v2.3.8) (2026-05-27)

## [2.3.7](https://github.com/moodyjmz/mcp-memory/compare/v2.3.6...v2.3.7) (2026-05-27)

## [2.3.6](https://github.com/moodyjmz/mcp-memory/compare/v2.3.5...v2.3.6) (2026-05-27)

## [2.3.5](https://github.com/moodyjmz/mcp-memory/compare/v2.3.4...v2.3.5) (2026-05-27)

## [2.3.4](https://github.com/moodyjmz/mcp-memory/compare/v2.3.3...v2.3.4) (2026-05-27)

## [2.3.3](https://github.com/moodyjmz/mcp-memory/compare/v2.3.2...v2.3.3) (2026-05-27)

## [2.3.2](https://github.com/moodyjmz/mcp-memory/compare/v2.3.1...v2.3.2) (2026-05-27)

## [2.3.1](https://github.com/moodyjmz/mcp-memory/compare/v2.3.0...v2.3.1) (2026-05-27)


### Bug Fixes

* add missing @emnapi/core and @emnapi/runtime lockfile entries for Linux CI ([f102cd4](https://github.com/moodyjmz/mcp-memory/commit/f102cd4364ce7100f924cd8fa89d9e2a029399cb))
* resolve all Dependabot security alerts via lockfile update ([75fb48b](https://github.com/moodyjmz/mcp-memory/commit/75fb48bb3f1cd339291162546a5b1c920f0dea11))

# [2.3.0](https://github.com/moodyjmz/mcp-memory/compare/v2.2.9...v2.3.0) (2026-05-25)


### Bug Fixes

* address advisor review — atomicity, delete order, and double-query in ephemeral ops ([3ab4f2a](https://github.com/moodyjmz/mcp-memory/commit/3ab4f2a279141771c42909a2cceeef652f23775a))


### Features

* add ephemeral flag to memories for session-scoped state ([1ac4f17](https://github.com/moodyjmz/mcp-memory/commit/1ac4f17bc330a98ad0b41ca9fb2562b97ee49d9d))
* expose ephemeral flag in server tools and session_state in summary ([75a1a1d](https://github.com/moodyjmz/mcp-memory/commit/75a1a1d9b0ed77944c256bf5c63d34558d1c39d7))
* improve hooks and docs for ephemeral session state ([2a091a8](https://github.com/moodyjmz/mcp-memory/commit/2a091a881a27ccd9cbb98f54208e1e4714d8fc54))

## [2.2.9](https://github.com/moodyjmz/mcp-memory/compare/v2.2.8...v2.2.9) (2026-05-07)

## [2.2.8](https://github.com/moodyjmz/mcp-memory/compare/v2.2.7...v2.2.8) (2026-05-07)

## [2.2.7](https://github.com/moodyjmz/mcp-memory/compare/v2.2.6...v2.2.7) (2026-05-07)

## [2.2.6](https://github.com/moodyjmz/mcp-memory/compare/v2.2.5...v2.2.6) (2026-05-07)

## [2.2.5](https://github.com/moodyjmz/mcp-memory/compare/v2.2.4...v2.2.5) (2026-05-07)


### Bug Fixes

* :green_heart: explicit coverage dir, auto-detect lcov, fail loudly on upload error ([e619983](https://github.com/moodyjmz/mcp-memory/commit/e619983987c67f8d78c63812876f8d9d8b3d26d2))

## [2.2.4](https://github.com/moodyjmz/mcp-memory/compare/v2.2.3...v2.2.4) (2026-05-07)


### Bug Fixes

* **deps-dev:** Bump @types/node from 22.19.15 to 25.6.0 ([bd349d4](https://github.com/moodyjmz/mcp-memory/commit/bd349d4df3202ae6285bae9efcc5fadfaa913dc9))
* **deps-dev:** Bump typescript from 5.9.3 to 6.0.3 ([7214eae](https://github.com/moodyjmz/mcp-memory/commit/7214eaed68fdf2480bcc20a5a1b407ef1cf05687))
* **deps:** Bump axios from 1.15.0 to 1.16.0 ([12823e8](https://github.com/moodyjmz/mcp-memory/commit/12823e84e4a0f27ccf7281016abde6179f43ddad))
* **deps:** Bump onnxruntime-node from 1.24.3 to 1.25.1 ([749821e](https://github.com/moodyjmz/mcp-memory/commit/749821e92b944beadc30c2e37fc40abc5f8859f8))

## [2.2.3](https://github.com/moodyjmz/mcp-memory/compare/v2.2.2...v2.2.3) (2026-05-07)


### Bug Fixes

* **deps:** Bump hono from 4.12.14 to 4.12.18 ([77663bb](https://github.com/moodyjmz/mcp-memory/commit/77663bb282043606e8230e5a945564ac8093a9a7))

## [2.2.2](https://github.com/moodyjmz/mcp-memory/compare/v2.2.1...v2.2.2) (2026-05-07)


### Bug Fixes

* **deps:** Bump ip-address and express-rate-limit ([acfe24c](https://github.com/moodyjmz/mcp-memory/commit/acfe24cb7b2bf6eaf09dbd209a28468ecdb3579a))

## [2.2.1](https://github.com/moodyjmz/mcp-memory/compare/v2.2.0...v2.2.1) (2026-05-06)


### Bug Fixes

* :green_heart: bump codecov-action to v5 and use token: parameter ([17c3182](https://github.com/moodyjmz/mcp-memory/commit/17c31822492490a8cda008e751d9990525ef3324))

# [2.2.0](https://github.com/moodyjmz/mcp-memory/compare/v2.1.3...v2.2.0) (2026-05-06)


### Bug Fixes

* **deps:** Bump @modelcontextprotocol/sdk from 1.27.1 to 1.29.0 ([149bae2](https://github.com/moodyjmz/mcp-memory/commit/149bae2519ba6341909f6400d402e4562fdf2d0f))
* resolve relative file paths from git root in staleness check ([49dd790](https://github.com/moodyjmz/mcp-memory/commit/49dd7903fef9cbe55151a41a9fe62b96861c3c0c))


### Features

* add coverage reporting and CI/Codecov badges ([8ddb549](https://github.com/moodyjmz/mcp-memory/commit/8ddb5495c1d78014a0a55db9985d6d0b3c1dbe48))
* inline memory updates with task-completion retro as backstop ([ba0d73d](https://github.com/moodyjmz/mcp-memory/commit/ba0d73d11d6b4ede84487c20c5e16940ec6c7ebc))
* split recent_memories into recently_useful and recently_added ([925cc6a](https://github.com/moodyjmz/mcp-memory/commit/925cc6a0de6424ae85aa20b9b800023218166462))

## [2.1.3](https://github.com/moodyjmz/mcp-memory/compare/v2.1.2...v2.1.3) (2026-04-30)

## [2.1.2](https://github.com/moodyjmz/mcp-memory/compare/v2.1.1...v2.1.2) (2026-04-30)

## [2.1.1](https://github.com/moodyjmz/mcp-memory/compare/v2.1.0...v2.1.1) (2026-04-30)

# [2.1.0](https://github.com/moodyjmz/mcp-memory/compare/v2.0.0...v2.1.0) (2026-04-29)


### Features

* add GitHub Actions release workflow ([99961a2](https://github.com/moodyjmz/mcp-memory/commit/99961a284699f2ae87cf1bf4a3a586fe554ac037))
* add release-it with conventional-changelog for automated versioning ([3c314e2](https://github.com/moodyjmz/mcp-memory/commit/3c314e29b02dbde108e87608c8173977571fc987))
* UX improvements from self-review ([e6d8cb5](https://github.com/moodyjmz/mcp-memory/commit/e6d8cb53daa7636d01b5d8ae1ed55cca88ed1519))
