# Cookbook

## Planet parades

Use a source revision that includes `planetParades`. Version 0.15.0 predates this API in all three languages.

To find six planets above the horizon on the evening of February 28, 2026 in Victoria, use the local evening's start and end as instants. The local evening falls on March 1 in UTC. For a whole local day, pass consecutive local midnights even if they are 23 or 25 hours apart.

```ts
import { planetParades } from '@openwaters/almanac';

const site = { latitudeDeg: 48.4284, longitudeDeg: -123.3656 };
const start = new Date('2026-03-01T01:00:00Z');
const end = new Date('2026-03-01T06:00:00Z');
const windows = planetParades(start, end, site, 6);
```

```swift
import Almanac
import Foundation

let site = try Observer(latitudeDeg: 48.4284, longitudeDeg: -123.3656)
let iso = ISO8601DateFormatter()
let start = iso.date(from: "2026-03-01T01:00:00Z")!
let end = iso.date(from: "2026-03-01T06:00:00Z")!
let windows = try planetParades(from: start, to: end, observer: site, minimumPlanets: 6)
```

```kotlin
import io.openwaters.almanac.*
import java.time.Instant

val site = Observer(48.4284, -123.3656)
val start = Instant.parse("2026-03-01T01:00:00Z")
val end = Instant.parse("2026-03-01T06:00:00Z")
val windows = planetParades(start, end, site, minimumPlanets = 6)
```

With the default Sun altitude of −6°, the six planets share the sky from about 02:28 to 03:01 UTC. Set `sunAltitudeDeg` to −12° and the list is empty because Venus sets before nautical dusk. The [window's planets](CONTRACT.md#planet-parades) describe one instant. To check another time within the window, call `planetAltAz` and `planetIllumination` at that time.

## Day and night for a display

`sunIsUp` answers whether any part of the Sun clears the modeled, unobstructed horizon at an instant. It uses the same changing solar radius, standard refraction convention, topocentric position, and optional horizon dip as `sunEvents` sunrise and sunset. It works during midnight sun and polar night without searching for events or choosing a calendar day.

TypeScript:

```ts
import { sunIsUp } from '@openwaters/almanac';

const observer = { latitudeDeg: 70.5, longitudeDeg: 0 };
const mode = sunIsUp(new Date(), observer) ? 'day' : 'night';
```

Swift:

```swift
import Almanac
import Foundation

let observer = try Observer(latitudeDeg: 70.5, longitudeDeg: 0)
let mode = try sunIsUp(Date(), observer: observer) ? "day" : "night"
```

Kotlin:

```kotlin
import io.openwaters.almanac.*
import java.time.Instant

val observer = Observer(70.5, 0.0)
val mode = if (sunIsUp(Instant.now(), observer)) "day" else "night"
```

Eye height is separate from elevation. For a viewer two meters above sea level, set `observer.elevationM` to `2` and pass `heightAboveGroundM = 2`; omitting the height uses the horizontal plane at the observer. The function validates the same eye-height and ground-elevation limits as `horizonDip`.

The result describes the astronomical horizon; terrain, clouds, and eclipses do not change it. A fixed threshold on `sunAltAz().altDeg` is an approximation because that altitude includes position refraction and the Sun's radius changes with distance. `sunIsUp` instead compares unrefracted geometry with the event solver's upper-limb target.

An application chooses whether sunrise/set is the right display policy. Civil twilight can be useful when a screen should stay bright after sunset; `sunEvents` provides its dawn and dusk crossings. The application also chooses refresh timing and how to handle missing positions or errors. Invalid inputs and dates outside 1950–2100 throw the normal validation or out-of-range errors.
