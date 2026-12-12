# Almanac for Kotlin

Native Kotlin/JVM implementation of the [Almanac contract](../docs/CONTRACT.md): every astronomy function and angle conversion, the same immutable result fields, and the shared JPL Horizons, USNO, NASA/Espenak, and cross-port parity fixtures.

The library uses `java.time.Instant`, Kotlin 2.5.0, a JDK 17 compilation toolchain, and JVM 8 bytecode. Android consumers need minSdk 26. Runtime dependencies are the Kotlin standard library and platform APIs; there are no runtime data files, network calls, or JavaScript engine. Android device validation is pending.

## Consume from source

Check out the repository at a reviewed commit SHA under your project's `vendor/almanac` directory, retaining `typescript/package.json`, `LICENSE`, and `NOTICE`. The manifest supplies the library version. A Git submodule can pin that SHA; Maven publication is deferred.

In the consumer's `settings.gradle.kts`:

```kotlin
includeBuild("vendor/almanac/kotlin") {
    dependencySubstitution {
        substitute(module("io.openwaters:almanac")).using(project(":"))
    }
}
```

In `build.gradle.kts`, use the version from the pinned checkout's `typescript/package.json`:

```kotlin
dependencies {
    implementation("io.openwaters:almanac:0.15.0")
}
```

The independent [`smoke`](smoke) composite build demonstrates source consumption without accessing internal helpers.

For the examples below, pin a commit that includes both `planetHeliocentricAlignment` and `planetParades`. The `v0.15.0` tag predates both functions.

```kotlin
import io.openwaters.almanac.*
import java.time.Instant

val observer = Observer(48.4284, -123.3656, elevationM = 2.0)
val start = Instant.parse("2026-03-20T00:00:00Z")
val end = start.plusSeconds(86400)
val sun = sunAltAz(start, observer)
val sunAltitudeRad = degreesToRadians(sun.altDeg)
val angleDeg = radiansToDegrees(kotlin.math.PI)
val events = sunEvents(start, end, observer, heightAboveGroundM = 2.0)
val golden = sunAltitudeEvents(start, end, observer, altitudeDeg = 6.0)
val moon = moonIllumination(start)
val venus = planetPosition(Planet.VENUS, start)
val arc = planetHeliocentricAlignment(listOf(Planet.VENUS, Planet.EARTH, Planet.MARS), start)
val withinQuadrant = arc.spreadDeg <= 90.0
val parades = planetParades(start, end, observer, minimumPlanets = 3, heightAboveGroundM = 2.0)
val eclipse = nextGlobalSolarEclipse(start)
val line = solarEclipseCentralLine(eclipse.peak, stepSeconds = 60)
val eotMinutes = equationOfTime(start)
```

Functions keep the TypeScript names and parameter order. Result fields have the same names; kinds are uppercase enum members such as `SunEventKind.RISE`, and `toString()` gives the shared contract string (`rise`). Optional contacts and ground points are nullable.

Inputs and outputs truncate to integer epoch milliseconds toward zero. Ordinary instants must be in `[1950-01-01T00:00Z, 2101-01-01T00:00Z)`; a window end may equal the upper bound. The lower bound for `moonTransits` is 1949-12-29T00:00Z. Windows are half-open and validated before empty results. Next/previous eclipse searches skip peaks within 100 ms of their anchor.

Invalid arguments throw `IllegalArgumentException`; unsupported instants or an eclipse search reaching the supported boundary throw `AlmanacOutOfRangeException`, its subtype. Internal non-convergence throws `IllegalStateException`.

`planetParades` finds [continuous viewing windows](../docs/CONTRACT.md#planet-parades) with the Sun below `sunAltitudeDeg` (−6° by default). Each window lists the planets above the horizon at `representativeTime`, with their altitude, solar elongation and approximate magnitude.

`tidalAstronomy(time)` returns [tidal arguments and rates](../docs/CONTRACT.md#tidal-astronomy) for harmonic predictions.

## Verify

From `kotlin/`, install JDK 17 for the compilation toolchain. Gradle can run on JDK 17 or JDK 25; CI uses JDK 25 and also checks the source consumer on JDK 17. If Gradle cannot discover JDK 17, set `org.gradle.java.installations.paths` to its installation directory in `~/.gradle/gradle.properties`:

```bash
./gradlew test jacocoTestReport jacocoTestCoverageVerification
./gradlew -p smoke run
./gradlew jar
```

JaCoCo requires 100% handwritten LINE coverage. Only coefficient declarations in `MoonTables.kt` and `PlanetModels.kt` are excluded; integrity tests compare every copied value to TypeScript by IEEE-754 bits and source order. Parity recomputes all 13 corpus families, writes and reads temporary JSON, and compares exact structures with at most five scaled units or one 100 ms quantum. External fixtures retain their existing physical tolerances.

The JAR includes MIT `LICENSE` and upstream `NOTICE`. The [shared benchmark harness](../CONTRIBUTING.md#performance) measures Kotlin/JVM on JDK 17.
