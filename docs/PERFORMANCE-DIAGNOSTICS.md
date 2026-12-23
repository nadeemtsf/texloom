# Optional local timing diagnostics

## Native compile baseline by page count

The `compile_profile` example measures the production build service on disposable 1-, 20- and 100-page projects. Each page has one numbered sentence. Each trial starts with a fresh TeX snapshot. The two conditions alternate order and differ in whether they reuse the compiler identification probe. The initial pair warms the profile and is excluded from the results.

On Windows 11 Pro (build 26300) with an Intel i7-11370H and MiKTeX pdfTeX 4.23, five measured pairs per size gave these medians in seconds.

| Pages | Fresh identification | Reused identification | TeX processes with reuse | Build input checks with reuse |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 1.514 | 1.275 | 1.167 | 0.067 |
| 20 | 1.756 | 1.155 | 1.065 | 0.058 |
| 100 | 1.756 | 1.444 | 1.342 | 0.068 |

All 15 measured pairs agreed on page count, extracted text, 36 dpi page rasters and the compared build-manifest fields. The build service also checked the recorded dependency receipts and original source. These sparse fixtures measure ordinary compilation through its native return. Package-heavy documents, PDF transport and painting, and independent PDF verification during visual edits need separate measurements. See [timing issue #32](https://github.com/nadeemtsf/texloom/issues/32).

Run from the repository root on Windows with pdfLaTeX and Poppler tools available. The output directory must be new. The comparison expects five measured pairs per size.

```powershell
$output = New-Item -ItemType Directory artifacts/page-count-baseline
$compiler = (Get-Command pdflatex.exe).Source
cargo run --locked --release -p texloom-build --example compile_profile -- (Join-Path $output.FullName 'paired-pdflatex') $compiler 5 --pages > (Join-Path $output.FullName 'paired-pdflatex.jsonl')
python research/tools/compare_compile_profiles.py $output.FullName (Join-Path $output.FullName 'summary.json') --pages
```

## Starting typed edits from settled files

A typed text edit starts its builds from the accepted build's auxiliary files.
[The engine recipe](BUILD-SERVICE.md#engine-recipe) lists what a single pass has
to prove before it counts as final.

A release build of the Rust service timed two edits in each of three one-page
documents, from the visual compile request to its approval. Three rounds
alternated the arms on Windows 11 Pro (build 26300) with an Intel i7-11370H.
Both arms ran TeX one process at a time.

| Document | Empty auxiliary state, median (s) | Settled files, median (s) |
| --- | ---: | ---: |
| pdfLaTeX résumé | 8.57 | 4.83 |
| pdfLaTeX letter | 7.28 | 4.07 |
| XeLaTeX letter | 11.71 | 6.42 |

Every candidate settled in one pass instead of two. Edits that change a heading,
reference or page break still need more. The timings exclude typing, PDF.js
preparation and display.

## Compiling an edit and its proofs side by side

A typed text edit with pdfLaTeX or XeLaTeX compiles its candidate and marked
proof PDFs at the same time. The same runs as
[above](#starting-typed-edits-from-settled-files) included a third arm that
added this to the settled files.

| Document | One process at a time, median (s) | Side by side, median (s) |
| --- | ---: | ---: |
| pdfLaTeX résumé | 4.83 | 2.70 |
| pdfLaTeX letter | 4.07 | 2.30 |
| XeLaTeX letter | 6.42 | 3.30 |

Together with the settled files, approval took between 28% and 32% of its
earlier time. Every arm approved every edit. Peak memory was not measured. Up to
three TeX processes now run at once, each under the existing 2 GiB limit.

## Reusing the verified proof for the same passage

After Texloom commits an inline edit, the accepted build retains its tagged
probe in the private build cache. A later edit can reuse that probe as its
before build when the source fingerprints, revision and compile recipe match
and the probe receipt still verifies. Texloom checks the new click and
compares the full PDFs again. A different passage or a damaged receipt
triggers a fresh before build.

The Windows backend replay edited the same passage on page two of the
47-page report twice, without a separate compile between edits. One warm-up
pair preceded three measured pairs in alternating order. For the first edit,
both arms built two probes. For the second edit, reuse reduced the probe
count from two to one and the median native approval time from 25.048 to
19.298 seconds. The individual second-edit savings were 5.398 to 6.002
seconds. The median first-edit times were 25.172 and 25.402 seconds.

All runs committed the expected source twice, produced matching extracted
text for each edit, preserved the disk copy and restored the original
source after two Undo steps. The benchmark covers native compile and approval
for one repeated passage.

## Overlapping inline proof work

For a nonempty inline edit, Texloom builds a tagged version of the original
paragraph and another of the edited paragraph. It checks the first tagged PDF
against the original while TeX builds the second tagged PDF in a private
snapshot. The jobs share cancellation. Failure to verify the original cancels
any pending probe work and retains the original refusal reason. Approval waits
for both jobs, checks the second tagged PDF against the edited PDF, and
rechecks the receipts. A complete passage deletion has only a before probe.

An instrumented Windows backend replay used the same source edit on page two
of the 47-page report in both arms with the same packaged PDFium worker.
After one warm-up pair, three measured pairs alternated arm order. Median
native compile and approval time was 32.049 seconds with serial proof and
26.748 seconds with overlap. Individual paired savings ranged from 4.615 to
5.518 seconds. Each run checked the complete PDFs, committed the expected
source edit, kept the original files intact and restored the source on Undo.
These timings cover the Rust service through approval.

One separate run per arm sampled the replay process and its descendants about
every 100 ms. Peak sampled private memory was 237 MiB with serial proof and
302 MiB with overlap. Both arms showed at most one TeX or bibliography
process and one verifier at a time. The two were active together in 43
samples of the overlap run. These are sampled peaks for this report on one
Windows machine.

## Temporary raster storage on Windows

The verification worker closes its page rasters before the host reads them.
It marks them as temporary to let Windows keep short-lived data in its file
cache. The host checks the raster dimensions, byte counts and SHA-256
digests as before, compares the pixels and removes the inspection workspace.
The worker still synchronizes its JSON receipt. See [Windows file attributes](https://learn.microsoft.com/en-us/windows/win32/fileio/file-attribute-constants#file_attribute_temporary).

The inspection profile compared release builds of the original and revised
worker on the same 47-page report PDF and PDFium pin used below. A warm-up
pair preceded five measured pairs in alternating worker order. Each worker
ran the four-page and eight-page variants in that order. Windows 11 Pro
(build 26300) ran on an Intel i7-11370H.

| Pages per request | Original median (s) | Temporary files median (s) | Paired median saving (s) | Faster pairs |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 3.285 | 2.679 | 0.606 | 5 of 5 |
| 8 | 2.513 | 2.289 | 0.318 | 4 of 5 |

Every run agreed on page order and geometry, links, glyphs, graphics and the
exact returned rasters. At the production window size of four pages,
individual savings ranged from 0.281 to 0.859 seconds. In the eight-page arm
one run added 1.180 seconds. The timings cover one unmarked PDF through host
receipt verification, before the benchmark's evidence digest. A full inline
edit has separate TeX, tagging and comparison costs.

In a separate ordinary-compile control, three warmed builds of a disposable
copy of the canonical report took a median of 7.09 seconds in the native
build library. Median TeX execution across its three passes was 5.59
seconds, and median bibliography work was 1.18 seconds. The warm-up and all
three measured runs produced 47 pages and identical extracted text. Each
build receipt passed verification and the report source files matched their
original bytes. This endpoint ends before WebView preparation or edit approval.

## Inline proof raster transport

The pinned PDFium worker sends SHA-256 digests of visible raster rows for
inline text proofs. The host compares the digests, raster formats, links,
glyphs, graphics and page geometry between each tagged PDF and its unmarked
version. The digest covers the same visible bytes as the previous comparison,
excluding stride padding. Displacement proofs still transfer the pixel buffers
they use to reconstruct the expected image.

A paired check used both transport modes in the same release worker on one
48-page report, with four pages per request. After a warm-up pair, the modes
alternated order across four pairs on Windows 11 Pro build 26300 and an Intel
i7-11370H. All page geometry, links, glyphs, graphics and visible-raster digests
matched. The measured interval covers the worker call and host receipt checks.

| Transport | Median (s) | Raster bytes received per 48-page scan |
| --- | ---: | ---: |
| Temporary raster files | 2.581 | 289,055,232 |
| Visible-raster digests | 2.126 | 0 |

All four digest runs were faster, with a median paired saving of 0.494 seconds.
The test used PDF SHA-256 `1eb944822b35c085e85735426cb5dcb71d8c60a33ccd765faf864e6cf3c7cc19`
and worker SHA-256 `75d111c8f20e361d285b3fbaf312718dab25efefc563b10b77efa81e956c8720`.
Compilation, proof comparison and WebView presentation were outside this
measurement.

## Independent PDF inspection by window size

The `inspection_profile` example measures the packaged PDFium worker and host receipt checks against a fixed PDF. It alternates four- and eight-page requests and compares page geometry, links, text, graphics and raster bytes in physical page order. It rejects changes in page coverage or evidence. The separately recorded total includes the benchmark's comparison digest.

Three paired runs on the 47-page technical report used packaged PDFium 159.0.8138.0. The PDF SHA-256 was `3cc99ec79b9af64fa97091c6502317e39001c108ce6080ef837c49c96fa209c8`. All six runs returned equivalent checked evidence. The earlier three-pair run had worker medians of 4.84 and 3.69 seconds, respectively.

| Pages per request | Requests | Median worker and host checks (s) | Median including benchmark digest (s) | Largest returned raster payload (MiB) |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 12 | 4.08 | 4.66 | 22.97 |
| 8 | 6 | 3.59 | 4.17 | 45.94 |

This measures one unmarked PDF. A normal nonempty visual edit can inspect the original and candidate PDFs plus their two tagged probes. The benchmark excludes the TeX builds, comparison between tagged and unmarked PDFs, PDF.js and presentation. Production retains the four-page window. A larger window uses more memory and needs coverage on denser pages and larger media before adoption.

Use the verification directory from a trusted packaged Windows build. Run from the repository root and give the benchmark a new scratch directory. The example writes one JSON record per run.

```powershell
cargo run --locked --release -p texloom-build --example inspection_profile -- $pdf $verificationDirectory artifacts/inspection-profile 3
```

### Packaged report edit trace

The Windows diagnostic build for runtime source `0ae10ae` (executable SHA-256 `e3e27823a3d557e916d29d399412626035b6a567abf84817d8dd9fd2a03472cf`) ran the native WebView2 regression on a disposable copy of the full report. Both edits saved in their included file, matched a clean compile, and restored the original source on Undo.

| Edited page | Input to verified text hit (s) | Native build and approval reply (s) | PDF.js preparation (s) |
| ---: | ---: | ---: | ---: |
| 2 | 46.00 | 43.97 | 0.87 |
| 21 | 46.55 | 44.31 | 1.04 |

The native interval runs from `native-prepared` to `build-returned` and combines TeX, independent inspection and the reply. PDF.js preparation runs from `build-returned` to `pdf-prepared`. The snapshots include these milestones and publication while the traces are still active. The input-to-hit time includes the harness polling interval and measures WebView text availability. Two samples do not establish a latency distribution or physical display timing.

## Desktop tracing

Implemented 4 November 2026; native measurements and overhead evaluation are pending. Ordinary builds disable tracing. A separate build with `VITE_TEXLOOM_PERFORMANCE=1` opts in and exposes `window.texloomPerformance.snapshot()`, `.stop()` and `.clear()` for a controlled evaluation harness. Record that build's flag, complete source identity and executable hash. Do not describe it as byte-identical to the ordinary build.

5 November source-only continuation adds `committed-ui-failed` and `commit-unknown` outcomes. A later UI error does not erase a native commit or an already recorded publication milestone; an unusable commit response is not proof of refusal. These new categories and their handling are **untested** because the owner paused every test run. Earlier diagnostic build/check receipts apply to the preceding implementation, not these additions. See COMMIT-PRESENTATION.md.

Later source changes add automatic source highlighting/file activation before the controller's `selection-ready` boundary. Its cost is therefore inside future selection traces on that source version; it was absent from earlier build receipts. Reset position uses the `text-move` category and must be identified by the declared workload condition, not inferred from an unlabelled timing record. No latency or overhead measurement accompanies either change.

The next source-only revision changes exports to **schema 2**: a per-launch local random collector identity, clear epochs, issued-ID boundaries, explicit discard/invalid-start counters and cumulative erased-row counts. Disabled ordinary builds do not request an identity. Missing randomness leaves identity null rather than fabricating one. The unexecuted batch-analysis draft separates endpoints/outcomes and withholds distributions for incomplete current epochs. These additions are **unbuilt and untested**; old schema-1 receipts remain unchanged.

The collector records static event categories, sequence numbers and `performance.now()` offsets. It does not record source text, document names, paths, selection content, error messages or identifiers from projects. No trace is automatically saved or transmitted. A snapshot is a detached copy; the evaluator must export it and record its hash before resetting the collector.

## Measurement boundaries

| Category | Start | Operation boundary | Frame proxy |
| --- | --- | --- | --- |
| `source-feedback` | Monaco content-change callback after the editor has changed | App source-change feedback updated and native edit queued | Two animation callbacks, if the same client/revision remains current |
| `source-selection` | Eligible `selectHits` call | Mapping/probe completes and the selection frame is attached | Two callbacks while that selection remains current |
| `object-selection` | Eligible existing-object selection call | Frame attached and focus restored | Same selection freshness check |
| `drag-preview` | First meaningful pointer-move callback in a drag | Outline translation updated | Same gesture still active; one sample per drag |
| `text-move` | Pointer-release handler, or keyboard/inspector move entry | Native commit, source/PDF publication and reselection | Same accepted view/revision remains current |
| `text-edit` | Text operation entry | Same transaction/publication path | Same accepted view/revision remains current |
| `compile-manual` / `compile-auto` | An active compile call, before native source synchronization | Prepared PDF published | Same current, non-lazy view |

Starts are JavaScript handler/method entry, **not physical input arrival**. `source-feedback` excludes OS dispatch and Monaco work before its content-change notification. Compile traces exclude the preceding automatic-compile debounce and time queued behind another active job. Long-document lazy views receive no publication-to-frame latency because publication alone does not establish that the visible page finished painting.

Milestones include native source preparation, build return, PDF.js preparation, frontend geometry validation, build receipt recheck, native commit and publication. A visual `compile_document` reply already includes native independent layout approval; therefore `build-returned` includes the recipe, IPC and native verification work. `build-rechecked` is `verify_build`'s receipt/dependency recheck, **not a separate PDF comparison**. These coarse offsets do not isolate TeX from worker costs. Repeated mapping attempts may repeat milestones.

The endpoint is deliberately named `frame_proxy_ms`: two animation callbacks after DOM publication, with a visible document and an unchanged operation identity. Browser rendering/presentation can differ; occlusion, scanout and the user's perception are not measured. `operation_ms` and `frame_proxy_ms` must be reported separately. Do not call either hardware input-to-display latency. One outline sample per drag does not prove a sustained 60 Hz frame rate.

## Failure accounting and limits

Keep every record, including refusal, compilation failure, stale, cancelled and failed work. These are execution outcomes, not independent correctness labels. `hidden`, `superseded`, `timeout`, `unavailable`, `invalid-clock`, `stopped` and `not-requested` frame states have no observed frame latency. A 2-second presentation timeout does not cancel compilation; it only withholds a frame estimate. An interrupted trace remains incomplete on `.stop()`.

Storage holds 256 completed records, at most 16 active operations, and 64 milestones per operation. Evictions, dropped starts, explicit discards, invalid-clock starts and truncated milestones are counted. Export small batches; a final timing study must reject or explicitly account for nonzero losses/pending records. The collector does not infer missing events as successes. `.clear()` clears current pending/completed diagnostics and epoch loss counters, increments the epoch and retains cumulative erased-row counts; use it only between recorded batches.

## Required evaluation before performance claims

1. Build and hash ordinary and diagnostic variants from the same recorded source/dependency state. Keep the same release optimizations and machine configuration.
2. Check trace boundaries against actual Windows actions and external observation after the owner returns. Confirm publication, selection and cancellation on the exact diagnostic executable.
3. Seal a timing workload and an external measurement method. Randomize paired ordinary/diagnostic order, including warmups, to estimate tracing overhead. The ordinary build cannot supply its own trace-based overhead measurement.
4. Collect declared warm/cold, failed/censored and successful samples. Record the machine, WebView2, engine, font, dependency and display configuration. Report distributions by category and condition, with counts and losses.
5. Compare with the predeclared targets only for the boundaries actually measured. Leave physical presentation, sustained gesture-frame timing and usability claims pending unless separately measured.

Previously recorded headless tests cover the earlier collector's bounded storage, milestone plumbing, failure/pending handling and absence of an API/clock sampling in disabled mode. They do not validate the subsequent schema-2 revision or establish real app latency, acceptable overhead or native usability. No Texloom window was opened for those tests. All new diagnostics and app measurements remain paused.

Primary API basis: [W3C High Resolution Time](https://www.w3.org/TR/hr-time-3/) defines the monotonic clock (published working draft checked 4 November 2026); [WHATWG animation frames](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#animation-frames) defines animation callbacks. Neither specification turns two callbacks into proof of physical display presentation.
