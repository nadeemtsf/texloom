# Source-native intent planning: first ARCH-04 slice

13 November continuation: the native source-draft transport now has a separate
[contract](SOURCE-INTENT-TRANSPORT.md) for session/revision-bound source handles,
strict Replace/Delete requests, recovery protection and operation lookup. The
dated sections below retain their earlier scope. No new PDF-selection or
rendered-approval command is implied; general visual integration remains open.

10 November 2026. `document::intent` prepares read-only candidates for literal paragraph replacement and paragraph-content deletion. This is a contract/domain slice, not a completed native command, visual editing feature or publication path.

`Session::plan_source_intent` accepts a typed `SourceIntent` containing a private entity reference. It resolves session/revision ownership, rederives the recognized paragraph range from canonical source and creates one exact replacement in one existing file. It accepts no frontend-supplied raw offset or arbitrary supporting-file write. Repeated text retains its particular occurrence. Foreign/stale references refuse, including after Undo restores equal bytes.

Replacement means plain literal text, escaped using standard LaTeX spellings. Raw source commands in the input become literal text. Empty/whitespace-only input uses a distinct Delete intention; controls, paragraph breaks (including U+2028/U+2029) and literal payloads over 256,000 UTF-8 bytes refuse. Split/join, tabs and structural/raw-LaTeX input need separate future contracts. Existing candidate file/project limits still apply.

Delete removes the selected paragraph's content range and preserves surrounding whitespace. It neither removes positioning nor deletes an asset. No Texloom command, support package or project file is added. Existing unrelated source bytes and the build profile remain unchanged.

The source projection additionally recognizes the exact `\textbackslash{}`, `\textasciitilde{}` and `\textasciicircum{}` spellings produced by escaping. An initial regression showed that without this support a generated candidate could become entirely opaque on the next projection. The failing run is retained. Recognition requires the exact empty terminator; arbitrary arguments or missing/malformed terminators remain unsupported. These are lexical candidates, not proof of package/engine semantics or visual eligibility.

## Verification and commit boundary

`IntentPlan` exposes candidate sources, the exact source patch, base revision, operation kind, a required proof and an explicit document-reflow effect. Its prepared object is private. There is no visual-acceptance/commit method or fake passed-verification flag. Constructing `RequiredProof` records an obligation; it does not discharge it.

An eventual native executor must recheck current source and user/target identity, compile, inspect and verify the intended rendered replacement/deletion and unrelated content under a reviewed reflow policy. A readable PDF or success exit alone is insufficient. The current UI and native verification service have not been connected to these plans.

The existing source-edit lane can explicitly apply the same exact patch as a draft, with normal guarded history/recovery. That is source editing, not geometric acceptance. Operation IDs, acknowledgement resolution, idempotency, transport schema, structured targets and the final verifier integration remain open ARCH-04/05/09/10 work. Coordinate maps do not authorize reusing stale rendered geometry.

## Add Paragraph

The existing PDF toolbar dialog plans `AppendLiteralParagraph` for the active
main document. Core derives a zero-width insertion at the main document's
existing end boundary, escapes the literal input and supplies the inserted
content range for the rendered check. The plan preserves original bytes,
the file's newline convention and the build profile.

Visual preparation rederives the plan against the live native session after
checking the source revision and baseline build. It compares the proposed
source bytes with the plan and carries its exact patch into the existing
verified visual transaction and shared history. The dialog does not use the
protected source-draft IPC. Compile and rendered approval still precede
publication, and writing the original file requires Save.

## Paragraph reorder

PDF paragraph reorder carries the core planner's exact patch into the
verified visual transaction. The planner changes individual paragraph slots
and preserves the separators between them. Keeping the individual edits in
history lets existing source-coordinate mapping retain a caret in an unchanged
separator. The operation still has its own rendered paragraph-order check.

## Verified exact PDF range edits

The desktop sends a typed approval operation for exact replacement, deletion and
paragraph split. It carries the file, editor range, expected selected bytes,
intended visible text and PDF origin. The native planner reconstructs the edit
from the current session sources and checks the selected bytes, visible result
and operation-specific rendered proof before accepting it into shared history.
Only deletion may identify a second consecutive page. Draft preparation still
uses the same read-only text planner to show the proposed change.

## Development experiments

`source_intent_candidate` is a read-only fixture CLI using the actual core planner. `research/tools/source_intent_portability.py` creates only a new directory below repository `artifacts/`, generates synthetic replacement/deletion source through that CLI, disables shell escape/automatic package installation, bounds subprocess time and preserves logs/PDFs/extracted text. It never opens Texloom or commits/saves a project.

On the recorded 10 November version, all nine English compile/text checks passed: baseline, replacement and deletion under pdfLaTeX, XeLaTeX and LuaLaTeX. Extraction was checked against independently declared full-document text, including the requested ampersand and percent. The original fixture remained byte-identical. This reuses one development document across engines and checks no glyph geometry, RTL rendering, app mapping/acceptance, native input, latency or held-out accuracy. Exact versions/hashes and earlier snapshot limits are retained in the engineering receipt.


## 12 November: explicit typed source-draft application

`Session::apply_source_intent_draft` consumes the privately constructed `IntentPlan` and commits through the existing guarded `Origin::Source` shared-history lane. The typed `DraftIntentReceipt` binds the operation, previous/current revision, change status and still-required render proof. It is not a compiler result, native visual approval or editable PDF identity. This core API has no new IPC/UI handler and is not in r10's already frozen source.

This is the source-editor lifecycle: callers must journal the exact plan patch first, invalidate rendered editing capabilities, retain the last good PDF, and schedule a fresh compile. It does not expose a route around the separate verified visual transaction. Nothing is automatically saved. Foreign/stale/no-op provenance guards remain enforced; a restored session cannot adopt old plans. Replacements/deletions are separate shared-history steps, survive checkpoint/redo, preserve unrelated source/profile, and invalidate changed selections. No-op operations preserve the redo branch and selection; revision exhaustion changes nothing.

The additional checks exercise actual shared-history and checkpoint behavior, including repeated text/BOM/CRLF/Hebrew, stale plans after Undo, foreign restored sessions, no-op redo and maximum revision. The first test compile found an incorrect `Option<Selection>` fixture argument; the original compiler error is retained. Final counts and source identity are recorded in the dated receipt; none establishes native input or source-native visual Delete acceptance.


## Narrow preamble coverage from the occurrence diagnostic

The first 12 November source/reference pilot refused every actual plan, including the English `setlength` fixture and the Unicode font/language setups. That failed run is retained; controls alone are not planned-edit passes. The partial projection now consumes checked **preamble-only** forms: `setmainfont` with a plain ASCII font name, `setdefaultlanguage` for English/Arabic/Hebrew, `newfontfamily` for exactly `arabicfont[Script=Arabic]` or `hebrewfont[Script=Hebrew]`, and `setlength` for `parindent`/`parskip` with a nonnegative literal pt/bp/mm/cm dimension. Bytes remain opaque outside the body and unchanged in saved candidates.

This is lexical source-model coverage, not evaluation of package behavior or a font/render proof. Before/after font options, computed/nested arguments, other languages/font switches/registers, dynamic definitions and body context changes still refuse. No generalized font or language editor was added. Preamble recognition cannot give a paragraph visual permission. Actual engine/font health and target/render identity remain separate obligations. See the amended, pre-execution corrective protocol in `research/SOURCE-INTENT-REFERENCE-PLAN.md`; the unavailable Hebrew/LuaTeX fixture package remains an observed setup limitation, not a pass or automatic installation.

Primary syntax references: [fontspec maintained user-command documentation](https://latex3.github.io/fontspec/user.html) and [Polyglossia manual source](https://github.com/reutenauer/polyglossia/blob/master/doc/polyglossia.tex). The implemented subset is deliberately narrower than either package's full grammar.

## Source context in a literal input

The source planner can project paragraphs from a uniquely referenced project file with a standalone, blank-line-bounded `\input{path.tex}`. An included paragraph retains its file, byte range and project revision. Its context also carries the location of the input directive in the main file. Edits to either file invalidate the old handle.

Only ordinary prose and explicit paragraph separators have this included-file context. A computed path, nested input, repeated inclusion or unresolved surrounding TeX leaves the fragment opaque. Replace and Delete operate on a literal paragraph range in its own file. Reordering still requires a separate context check for included files. The source projection preserves UTF-8 BOMs, line endings and surrounding trivia.

Inside a recognized formatting group, the projection can also report the original byte ranges of literal runs and their inherited styles. The complete formatted paragraph has separate capabilities from a plain paragraph. Its braces and commands stay in the original file, and whole-paragraph Replace, Delete and Reorder do not use those runs as source targets.
