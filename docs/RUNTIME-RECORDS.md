# Portable runtime records

Texloom can keep a local record of the files and environment used for a
successful PDF build. Recording is off by default. Use it only in a dedicated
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

## Check a record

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

Missing records, partial JSON and `runtime_record_unavailable` give no
usable observation. Cancellation, unavailable resources, changed inputs
and storage limits can leave a gap. Recording failures do not invalidate
a normal compile. Archive any required private manifests before cache
cleanup. A record grants no layout approval, source edit or release status.
