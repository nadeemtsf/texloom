# Portable runtime records

Texloom can keep local records of native compile and commit attempts and
the environment used for PDF builds. Recording is off by default. Use a dedicated
portable session with disposable projects. Hashing the executable, verifier
files, dependencies and fonts adds work to each build. Measure ordinary
interaction timings with recording disabled.

## Capture a session

Set `TEXLOOM_RECORD_RUNTIME=1` in the environment of the portable process
before it starts. Close it before inspecting the records. Leave the variable
unset for other launches. The editor exposes no command for enabling recording
or choosing the output path.

Each launch with recording enabled uses a new
`runtime-records-<session id>` folder under the app's data directory.
On Windows this is normally `%APPDATA%\dev.texloom.desktop`. Each
`<build id>.json` uses the native build identifier. Keep these files private.
The app never replaces an existing record. Each launch has a 16 MiB budget
with a minimum charge of 4 KiB per file. Old sessions stay in place when
the build cache is pruned.

## Trace a request

Each native document compile or visual commit can write a schema 1
`native_attempt` file named `attempt-0000000000000001.json` and so on.
Numbers give start order within a launch. Requests may finish out of order.
Pair records within that session using `build_id` and check the startup
receipt and executable fingerprints. Missing startup fingerprints mean the
package could not be identified. All files share the same storage budget.

* For a compile, check the request sequence, base revision and validated
  purpose (`preview`, `export` or `visual`). The stage tracks the last point
  reached, from `request` through `queue`, `resolve_source`, `compiler`,
  optional `layout_review`, `recheck_session` and `returned`. A returned
  result can have `compiler_ok` set to false. Null compiler fields mean no
  result was observed. Counts summarize the returned diagnostics, without
  copying their text. A truncated log can hide more diagnostics.
* `review_requested` marks an attempted layout check. `approval_stored`
  means the service saved an approval for a pending edit. A separate commit
  starts at `commit_request`, records a build ID at `commit_bound` only after
  checking the native approval, and records the new revision at `committed`.
  Check the source and rendered result separately to assess correctness.
* `cancellation_observed` samples an acquired job's cancellation flag on
  exit. A false value cannot rule out cancellation before acquisition.
  A stage alone cannot distinguish all causes of an early return.

To reproduce `source_set_sha256`, start SHA-256 with the ASCII bytes of
`texloom/source-set/1` and one zero byte. Append the main filename, then
each filename and its content in ascending UTF-8 filename order from the
resolved request. Encode every field as an unsigned 64-bit little-endian
byte length followed by the UTF-8 bytes. This digest covers the requested
source map. Check the manifest separately for assets and implicit inputs.

## Check a build

A schema 1 `portable_runtime_failure` identifies a failed engine outcome
with `eligible` false and `pdf` null, even if a pass left a partial PDF on
disk. The failed workspace is discarded. A failure record can survive
cleanup, but its manifest fingerprint cannot reconstruct the files.
Failures before the engine returns an outcome may leave only an attempt.

Use a complete schema 1 `portable_runtime_record` only with the matching
build and package. Verify the following details before comparing runs.

* Compare the executable, `BUILD-RECEIPT.json` and four verifier resources
  with the extracted archive. The recorder checks the embedded worker and
  PDFium pins and compares the pairing at startup and again during capture.
  A receipt's `source_head_claim` is unsigned and can be null for a staged
  build. Match its archive and executable to the exact tested tree separately.
* Match `build_manifest` to the private `texloom-build-manifest.json` and
  `pdf` to the delivered PDF. A fingerprint contains a byte count and
  SHA-256. `inputs` and `compiler_environment` each fingerprint the compact
  UTF-8 JSON encoding of the corresponding ordered manifest map (`inputs`
  and `environment`). The environment includes build-specific paths, so its
  digest can vary across otherwise similar runs. The app stores none of
  those paths in the runtime record.
* Check `support.fingerprint` for the effective `texloom-objects.sty`.
  `in_sources` distinguishes a file in the requested source map from the
  built-in fallback. `recorded_as_used` reports whether TeX listed that
  input. Check saved files separately to establish any migration.
* Check OS, architecture, Windows version, installed WebView version when
  available, compiler fingerprint and engine. `engine_banner` fingerprints
  the manifest's UTF-8 version string. `version_numbers` contains up to
  eight numeric versions from its first line.
* Fonts are limited to recognized files in the recorded project and
  toolchain inputs. OpenType name ID 5 can supply a numeric version for
  each face in collection order. A missing, ambiguous or unreadable version
  stays null. Version parsing is bounded to 32 MiB per font, 128 MiB of
  font bytes and 131,072 name records per build. The inventory cannot
  establish which glyphs used a font or recover unreported system lookups.

Missing records, partial JSON and `runtime_record_unavailable` cannot
establish a build outcome. Cancellation, process interruption, unavailable
resources, changed inputs and storage limits can leave a gap.
Recording failures do not invalidate a normal compile. Archive any required
private manifests before cache cleanup. A record grants no layout approval,
source edit or release status.
