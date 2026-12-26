# Contributing

Almanac is a three-port library with one behavior implemented by hand in TypeScript, Swift, and Kotlin. The [public contract](docs/CONTRACT.md) defines that behavior, and the fixture corpus is the authority all three ports answer to. Read the contract before changing public behavior.

Every change follows the org-wide [rigor rules](https://github.com/openwatersio/.github/blob/main/docs/agents/rigor.md). The first of them: when something fails or looks wrong, find the cause and fix it there instead of working around it.

## Repository status

Almanac follows the Open Waters Tier 3 repository baseline for a maintained public utility. Pull requests require the `typescript`, `swift`, `kotlin`, `fixtures`, and `Verify Actions lockfile` status checks, with no approving review required. Almanac is listed in the organization profile because external Swift and npm consumers use it; that profile listing is a visibility exception rather than a recorded tier promotion. Promotion to another tier requires an explicit organization decision.

The shared organization guidance is in the [repository standards](https://github.com/openwatersio/.github/blob/main/REPOSITORY_STANDARDS.md), [agent instructions](https://github.com/openwatersio/.github/blob/main/docs/agents/agent-instructions.md), [npm release conventions](https://github.com/openwatersio/.github/blob/main/docs/agents/npm-releases.md), and [writing conventions](https://github.com/openwatersio/.github/blob/main/docs/agents/writing-style.md).

## Layout

- `typescript/` contains the npm package and the leading implementation.
- `swift/` contains the SwiftPM package and mirrors the TypeScript implementation.
- `kotlin/` contains the Kotlin/JVM library and independent Gradle source consumer.
- `fixtures/` contains raw upstream evidence, derived fixtures, and the parity corpus used by all three ports.
- `benchmarks/` contains the shared correctness-preserving performance harness.
- `docs/` contains the public contract and scope.
- `Package.swift` is the root manifest used by Git URL SwiftPM consumers.
- `.github/workflows/ci.yml` runs pull request and main-branch checks.
- `.github/workflows/release.yml` tests, smoke-tests, and publishes tagged releases.
- `.github/workflows/actions.lock` locks Actions dependencies; `verify-actions-lock.yml` checks it. Run `gh actions-lock` after adding, removing, or renaming a workflow or changing an action reference, and commit the generated lockfile with the workflow changes. Install it with `gh extension install github/gh-actions-lock`; Dependabot updates entries for action version bumps in onboarded workflows.

## Documentation

Keep lasting documentation in the repository: the public contract, supported scope, usage, and contributor guidance. Proposed work belongs in GitHub issues or pull requests. Plans, specs, task briefs, and spike output are temporary working documents; keep them in ignored `.superpowers/`. Before a release, remove any committed planning documents and promote decisions that describe shipped behavior into the relevant living document. A merged plan or spec is not evidence that behavior ships.

## Public update checklist

Review these locations in every change series that affects supported languages, public APIs, installation, releases, or performance. Update each affected location and link any companion pull request before merging.

- **Implementations and checks:** cover TypeScript, Swift, and Kotlin/JVM. Update the public exports and API tests, Kotlin Gradle smoke consumer, and shared fixtures as applicable. For performance changes, check the shared workload definitions, each runner, and CI routing and reports.
- **Repository docs:** update the root README, the [Kotlin installation guide](kotlin/README.md), and any affected contract, scope, comparison, migration, or recipe pages in [docs](docs/). Check package and version examples for each language.
- **Website:** review the [Sky landing page source](https://github.com/openwatersio/openwaters.io/blob/main/website/src/pages/sky/index.astro) for the headline, feature and benchmark copy, usage and installation examples, page description, and structured language metadata. Update any affected Sky demo pages and verify the [published page](https://openwaters.io/sky/) after deployment.
- **GitHub:** keep the repository About description and language topics current when port support changes. For releases, check the release notes and the installation references readers use to get that version.

## Cross-port contract

- Every behavior change lands in all three ports in the same change series. TypeScript leads, and Swift and Kotlin follow function by function with the same structure and operation order. The parity corpus compares the implementations near exactly at about `1e-5°`.
- Astronomy algorithms are translated from Astronomy Engine at pinned commit `865d3da7d8112bbc7911238052c6af4aaf877181`. Copy coefficient tables from that source and cite the upstream function above each translation.
- The public API is the table in [the contract](docs/CONTRACT.md#public-api). TypeScript exports only through the curated allow-list in `typescript/src/index.ts`. Kotlin explicit API mode keeps helpers internal; `kotlin/smoke` exercises the public surface through a composite build. Swift access control is the export gate, and `PublicSurfaceTests.swift` must construct or call every public symbol using plain `import Almanac`. A public-surface change updates the contract table, all three ports, that test, and usually the parity corpus.
- Test tolerances are normative. Do not loosen a tolerance to make a test pass. A resistant fixture means the implementations differ in operation order, a constant, or TT/UT handling, or that the fixture design needs a spec decision.
- Regenerate parity data with `fixtures/generate/parity.mjs`. The Swift and Kotlin reproduction tests must still pass. Comparisons decode values with a tolerance of 5 scaled units or 1 time quantum to accommodate cross-platform `libm` ULP noise; they do not compare serialized bytes.

## Astronomy constraints

- Coarse position fixtures carry TT values. Delta-T projections differ between Espenak–Meeus and the frozen Horizons values by about 5.9 seconds today and 134 seconds at 2100. Roughly 6 seconds in a current UT event comparison is the Delta-T model floor. USNO grid rows after 2050 assert scatter about a per-date mean for the same reason.
- `typescript/test/planets.test.ts` checks [heliocentric alignment](docs/CONTRACT.md#heliocentric-planetary-alignment) against JPL Horizons at TT. Keep its spherical conversion and exhaustive choice of starting longitude independent of the library's vector rotation and gap search.
- USNO's solar eclipse local-circumstances endpoint only answers for eclipses between 2001 and 2026, despite advertising 1800 to 2050. Outside that range it returns a 500, and inside it a 400 when the eclipse is not visible from the requested place — so a 400 is an answer, not a malformed request. Pick fixture dates inside the window.
- An apsis is where a distance curve is flat, so its time is far more sensitive to small series terms than a position is. Check apsis times against Horizons range-rate zeros, not only against the pinned upstream functions: upstream's own test allows 0.1° of orbit, 2.4 hours for the Earth. `refresh-earth-apsides.mjs` takes the path to pinned `astronomy.ts`, replaces its Earth radius table with every radius term of `fixtures/raw/vsop87/VSOP87B.ear`, and compiles it with the repository's TypeScript compiler. The TypeScript and Swift tests compare the `earthRadius` tables with that file term by term, and Kotlin's integrity test compares its table with TypeScript's.
- A season is a longitude crossing, and the Sun moves an arcsecond in 24 seconds, so season times need more longitude terms than positions do. Check them against the Horizons longitude crossings in `fixtures/seasons/horizons-seasons.json`, in TT. The `earthLongitude` tables are a source-order prefix of the longitude variable in `fixtures/raw/vsop87/VSOP87B.ear`, tested the same way as the radius tables.
- `moonPhaseDeg` takes TT days. Passing UT compiles and shifts the result by about 35 arcseconds.
- `FLAT_CYCLE_LATITUDE_DEG = 85` prevents rise and set events from disappearing when the altitude cycle flattens. Keep the brute-force flattening-band oracle test in all three ports.
- `SAME_ECLIPSE_MS = 100` makes next and previous eclipse searches strict around the anchor. Range searches use exact half-open bounds. Keep the fixed full-moon seed so adjacent ranges agree on the peak.
- Every public entry point applies TimeClip truncation toward zero to integer milliseconds. Swift and Kotlin must not use floor.
- Swift tests run in release mode because debug builds exceed the performance smoke limits. The tests do not use `assert()` or `precondition()`, so release builds retain their test semantics.

## Development checks

The Swift package and its tests use Swift 6 language mode and require a Swift 6 or newer toolchain.

CI defines the toolchain: `actions/setup-node` reads Node 22 from `mise.toml` for tests, and `ubuntu-latest` supplies Swift. Check the job’s runner image and compiler metadata for the version used. The npm packaging, publishing, and lockfile jobs read Node 24 from `.github/mise.toml` for trusted publishing and lockfile generation. Compatibility smoke tests keep their explicit Node versions. A `watchos` job on `macos-latest` compiles the Swift library for Apple Watch hardware and the watch simulator, because Slackwater's watch app depends on it; watch hardware is `arm64_32`, where Swift's `Int` is 32 bits, so keep epoch milliseconds and other large counts in `Double` or `Int64`.

`mise.toml` pins Swift 6.4.0 for local development on macOS and Linux and requires mise 2026.9.11 or newer. The Linux pin matches the validated Ubuntu 26.04 image; a job assigned an older `ubuntu-latest` image can use an older compiler. Follow the shared [Swift toolchain guidance](https://github.com/openwatersio/.github/blob/main/docs/agents/swift.md) for Xcode SDK compatibility, native Linux archive selection, fresh-install validation and recovery from an incompatible installed archive.

```bash
mise install
```

Run the correctness, dependency, and package checks from the repository root:

```bash
(
  cd typescript
  mise exec -- npm ci
  mise exec -- npm run build
  mise exec -- npm test
  mise exec -- npm audit
  mise exec -- npm pack --dry-run
)
mise exec -- swift test -c release
mise exec -- node --test fixtures/generate/event-grid.test.mjs fixtures/generate/parity.test.mjs
mise exec -- node fixtures/generate/derive.mjs --check
mise exec -- node fixtures/generate/parity.mjs --check HEAD HEAD
mise exec -- node --test benchmarks/compare.test.mjs
mise exec -- node --test .github/ci-routes.test.mjs
(cd kotlin && mise exec -- ./gradlew test jacocoTestReport jacocoTestCoverageVerification && mise exec -- ./gradlew -p smoke run)
```

The TypeScript suite includes the full-range performance smokes. `npm pack --dry-run` runs `prepack`, which stages `README.md`, `LICENSE`, and `NOTICE` inside `typescript/`; these generated copies are not repository files and must not be committed.

Fixture refresh scripts named `refresh-*.mjs` are the only fixture scripts that use the network. Run them manually, commit raw responses, derived fixtures, and metadata together, and record request URLs in the metadata files. `refresh-horizons.mjs` and `refresh-usno.mjs` take names, or name prefixes for USNO such as `seasons-`, to fetch a subset; `retrieved.json` is merged, so the other raw files and their derived fixtures stand.

Kotlin CI runs Gradle on Temurin JDK 25 with a JDK 17 compilation toolchain and also checks the source consumer with Gradle on JDK 17. See the [Kotlin build](kotlin/build.gradle.kts) and the [checksum-pinned Gradle wrapper](kotlin/gradle/wrapper/gradle-wrapper.properties) for the tool versions. Handwritten Kotlin code requires 100% JaCoCo LINE coverage. Only `MoonTables.kt`, `PlanetModels.kt`, and `EarthRadius.kt` coefficient declarations are excluded, and integrity tests compare every coefficient to TypeScript in source order by IEEE-754 bits. The smoke build calls all public APIs using only the public package. Android runtime testing remains separate from JVM verification.

CI routes Kotlin-only changes to Kotlin, Swift-only changes to Swift and watch compilation, and TypeScript tests to TypeScript. Shared TypeScript source, fixtures, manifest/toolchain/packaged documents, and workflow changes run all ports. Main pushes run all ports; fixture derivation runs unconditionally. Performance jobs cover TypeScript, Swift, and Kotlin/JVM.

## Performance

Install the pinned tools and TypeScript dependencies, then run the shared benchmark from the repository root:

```bash
mise install
mise exec -- npm ci --prefix typescript
mise exec -- node benchmarks/run.mjs --base origin/main
```

The command benchmarks the current working tree, including uncommitted edits, against the selected Git revision. Omit `--base` to compare against `HEAD`. Use `--port typescript`, `--port swift`, or `--port kotlin` to run one port. The default, `--port both`, runs TypeScript and Swift. Use `--port all` to include Kotlin. Swift builds in release mode. Kotlin requires JDK 17 and uses the current Gradle wrapper to build each revision as a Gradle dependency with that revision’s library build settings. Both revisions use the same benchmark code. Land a new Kotlin API before adding a benchmark that calls it, so the baseline can compile the harness. The historical API skip instructions below apply to TypeScript and Swift.

Both revisions use the current harness, inputs, and machine. The baseline is exported to a temporary directory, so it can predate the harness and the command never switches your checkout. Builds, fixture loading, date parsing, and process startup are outside the measurements. Each workload gets seven pairs of base and candidate processes, alternating which revision runs first. Every process warms up for 300 milliseconds; the first pair calibrates batch sizes to at least 100 milliseconds and later pairs reuse them.

The table reports median latency and percentage change for every workload. A median slowdown above 20 percent fails the command and CI job; use `--threshold 10` to test another limit locally. Small changes can be timing noise, so keep the machine idle and repeat a suspicious run. The threshold is a policy limit, while correctness and parity tests remain the accuracy gates.

The shared inputs in [`benchmarks/cases.json`](benchmarks/cases.json) cover positions, a 228-hour sky track, short, year, and polar event windows, full-range phases, and lunar eclipses. Eclipse workloads measure next and previous search, occupied and empty 228-hour windows, and the full 1950 through 2100 range. The TypeScript and Swift runners use native backward and range APIs when available. For older revisions they fall back to forward loops with a 400-day lookback so the workloads remain comparable. Swift detects API availability from the public declaration in `Eclipse.swift`; keep that detection current if the declaration moves or changes format. Solar eclipse workloads measure the same searches for the fixed observer plus `solarObscuration` over a 228-hour track. They have no fallback on revisions before 0.4.0, so pass `--skip '^solar/'` (a regular expression matched against workload names) when the base predates it; Swift detects the solar API from the presence of `Solar.swift`. Global solar eclipse workloads measure next, previous, an empty 228-hour window, and the full-range search with no observer, plus the 2024-04-08 central line at its default step. They have no fallback on revisions before 0.5.0, so pass `--skip '^global/'` when the base predates it; Swift detects the global API from the presence of `GlobalSolar.swift`.

Raw samples, iteration counts, output checksums, Git revisions, harness hash, and machine and toolchain metadata are saved under `.benchmarks/<timestamp>/` with `summary.md`. Set `--output directory` for a predictable location. Compare saved reports from the same environment and harness with:

```bash
mise exec -- node benchmarks/compare.mjs base-typescript.json candidate-typescript.json 20
mise exec -- node --test benchmarks/compare.test.mjs
```

CI compares a pull request merge result with its target branch base SHA, or a main push with the previous main SHA. Each port builds both revisions and interleaves their measurements in one job. CI publishes a timing table in the Actions summary and retains JSON and Markdown artifacts for 30 days, including on regressions. Missing workloads, invalid timings, changed outputs, and incompatible reports fail the comparison. The Swift performance job starts after the TypeScript performance job passes. The Kotlin job runs independently so Kotlin results are available even if a different port regresses.

Planetary workloads cover a five-planet 228-hour sky track, a 228-hour rise/set window, and a polar month. Pass `--skip '^planets/'` when the base lacks the planetary APIs. The Swift harness detects `planetEvents` in `Events.swift`; CI uses the same declaration to omit these workloads only when its base predates them. Compare new planetary workloads against the first revision with all planetary APIs, and existing workloads against the target branch.

Each port's tests time a year of four-planet parade searches at Victoria with a ten-second limit. The offline fixture generator intersects the [Victoria Horizons grids](fixtures/planets/meta.json) for all seven planets and the Sun. Run `mise exec -- node fixtures/generate/derive.mjs --check` to verify the reference windows, then run the three language suites to compare the searches against them.

SunCalc-parity workloads cover a year of `+6°` Sun altitude crossings, a year each of Sun and Moon transits, and Moon orientation over a 228-hour track. Pass `--skip '^suncalc/'` when the base lacks those APIs; the Swift harness detects `sunTransits` in `Events.swift`, and CI uses the same declaration.

Season, apsis, and equation of time workloads cover every equinox and solstice and every lunar apsis from 1950 through 2100, and the equation of time at every hour of 2026. Pass `--skip '^cycles/'` when the base lacks those APIs; the Swift harness and CI detect them from the presence of `Seasons.swift`.

The Earth apsis workload finds every perihelion and aphelion from 1950 through 2100. Since `EarthRadius.swift` the search reads the complete 978-term radius series where it read 17 terms before, so older revisions are not comparable. Pass `--skip '^earth/'` when the base predates it. Each harness refuses the workload on such a base, from the presence of that revision's `EarthRadius.swift`, `earthRadius.ts`, or `EarthRadius.kt`, and CI detects it from `EarthRadius.swift`.

Star workloads cover the two ways callers use stars: 1,024 stars spread over the sky at one instant, like a sky dome, and one star at each of 1,024 hours, like a sight-reduction run. Both call `starAltAz`. Since 0.12.0 a star applies annual aberration, which costs about what the Sun does, so older revisions are not comparable. Pass `--skip '^stars/'` when the base predates 0.12.0; the Swift harness and CI detect it from `public func starPosition(` in `Positions.swift`.

## Releasing

One version number spans all three ports. Kotlin reads `typescript/package.json` at build configuration time. Every release is a Git tag and a GitHub release for that tag: the tag starts the publishing workflow, and the GitHub release carries the notes.

1. Remove any committed plans and specs, and verify that the living documentation describes shipped behavior. Bump `version` in `typescript/package.json`. The release fails if the tag and manifest versions differ. Land the cleanup and bump through a pull request because `main` is protected and its required checks must pass.
2. Create and push the version tag:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

3. [The release workflow](.github/workflows/release.yml) runs the full three-port test matrix, including Kotlin coverage and source consumption, builds a clean SwiftPM consumer for the tag, packs and smoke-tests the npm tarball, and publishes that same tarball with provenance. After publishing, it creates a GitHub release with generated notes only if the tag has none.
4. Write the GitHub release while the workflow runs:

   ```bash
   gh release create vX.Y.Z --verify-tag --title "<headline>" --latest --notes-file notes.md
   ```

   Follow the [release notes guidance](https://github.com/openwatersio/.github/blob/main/docs/agents/releases.md#release-notes). The title is a short, sentence-case headline of what changed for users, with no version and no closing period, such as "Earth perihelion and aphelion" or "Requires Swift 6". The notes open with what is new and for whom (developers using the TypeScript, Swift, and Kotlin ports), put breaking changes and upgrade steps first, and list the user-visible changes as bullets that link their pull requests. Leave out chores, CI, and bot dependency bumps unless a runtime dependency change matters to users. Add measured evidence where accuracy or performance changed and install snippets for npm and SwiftPM.

   The workflow creates a release titled with the bare tag and generated notes if none exists yet. If it published first, replace the title and notes with `gh release edit vX.Y.Z --repo openwatersio/almanac --title "<headline>" --notes-file notes.md`.

A release is finished when npm lists the version and `gh release view vX.Y.Z` shows the headline title and written notes.

npm publishing uses a trusted publisher bound to `openwatersio/almanac` and the workflow filename `release.yml`. Renaming that file breaks the binding. The repository contains no npm publishing token. Swift consumers pin the `vX.Y.Z` tag, and npm consumers install `@openwaters/almanac` from the registry.

Release tags matching `v*` reject updates and deletion. Repository administrators can bypass that rule for recovery. Do not move or recreate a published version tag during a normal release.

## Refreshing fixtures

`fixtures/raw/` holds verbatim responses from JPL Horizons, USNO, and NASA/Espenak. Derived JSON is regenerated offline from those responses. Run the relevant `fixtures/generate/refresh-*.mjs` script, then `node fixtures/generate/derive.mjs`, and commit the raw responses, derived data, and metadata together. Widening the supported interval from 1950 through 2100 requires boundary fixtures first because the interval is defined by the available evidence.
