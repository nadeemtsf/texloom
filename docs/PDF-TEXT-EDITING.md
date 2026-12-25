# PDF text editing in Texloom

## Reading and finding text in the PDF

Choose **Read text**, then **Copy page text** to copy the visible page's
extractable text. Click the page count or press Ctrl+G from the PDF preview to
jump to a page. Ctrl+F opens Find from the preview. Use Enter or Shift+Enter
to move between results, and Escape to leave Find. Searching or copying does
not change the LaTeX files.

## How Word’s editing behavior translates

Word’s documented file structure stores main-story paragraphs and text runs. Its desktop shortcuts describe moving and extending a selection by character, word, line, and paragraph. Together these support an interaction model with a logical position in the text and a visual position on the current page. The public specification describes the document structure and observable behavior. Word’s private implementation is outside this comparison. [WordprocessingML structure](https://learn.microsoft.com/en-us/office/open-xml/word/structure-of-a-wordprocessingml-document) · [Word keyboard shortcuts](https://support.microsoft.com/en-us/accessibility/word/keyboard-shortcuts-in-word)

| Interaction | Implication for Texloom |
| --- | --- |
| Click between letters | Project the caret into a known range of the current LaTeX source from the PDF already on screen. |
| Double-click a word | Select the word under the pointer in a mapped passage. Typing replaces the selection. A double-click on punctuation or whitespace leaves a caret. |
| Arrow and Shift-arrow movement | Keep one text selection across consecutive paragraphs. Wrapped rows share offsets in the paragraph text. |
| Shift+Home and Shift+End | Extend the selection to the start or end of the rendered row inside the active passage. |
| Backspace at a paragraph start | Delete the paragraph separator and reflow the joined text. At a soft wrap, Backspace removes the preceding logical character. |
| Tab and spaces | Keep focus inside the document and preserve the spacing in the LaTeX source. Word uses configurable paragraph tab stops. This Texloom implementation inserts a fixed four-space tab using standard LaTeX spacing commands. |
| Continue typing during layout | Keep the draft and its caret while Texloom verifies a compiled update. A result for an older draft must preserve newer keystrokes. |
| Undo | Record an accepted text change in the same history as source edits. |

[Word tab stops](https://support.microsoft.com/en-us/word/clear-or-remove-tab-stops-in-word)

## Cursor placement and compilation

While preparing a PDF, Texloom projects supported source passages into visible text, maps them to rendered rows, and prepares caret stops. Clicking a mapped passage draws the caret at that position over the compiled page. The browser editing surface spans its paragraphs and forced line breaks, and shows its draft when the text changes. Clicking another mapped passage transfers focus immediately while an older edit is being checked. The background transaction verifies the source occurrence and typeset result before updating shared history.

The bundled signature contains a minipage, optional break lengths and a bold local name macro. Editing that name changes its use site and preserves the original definition. Backspace can remove the break before the department line.

Type in PDF supports long projects and uniquely mapped prose in literal project-local inputs. The app tracks the file with each editable range and mounts caret controls for painted pages. The native verifier compares tagged and ordinary builds in windows of four pages, including the raster, text geometry and supported hyperlinks. Save writes the affected source file. A passage being edited in the PDF must fit on one page, and a verified edit can move that passage to a later page. Object movement keeps its separate 20-page limit. Reused inputs with multiple rendered occurrences and unsupported source structures stay available in the source editor. [Responsive editing roadmap](architecture/RESPONSIVE-EDITING.md)

A uniquely matched ordinary paragraph can also be selected and copied across a natural page break. Its highlighted rows follow the pages as they are drawn, and its copied text follows LaTeX source order. Use the source editor to edit a paragraph that spans pages.

For a mapped line that mixes right-to-left and left-to-right text, Texloom checks the browser's visual grapheme order against glyph positions from the compiled PDF. If XeTeX renders a number after a Latin word as a separate run, Texloom can mirror that order in the draft when the native glyphs and positions match. Copy and Save keep the authored order. The same source offset can have two visual caret positions at a direction change. Use the source editor for mixed passages with unsupported formatting or ambiguous positions. Zoom preserves the source positions, and recompiling identical source restores a selection when the same occurrence can be verified again.

For an underlined right-to-left word, Texloom matches the rule to the visual positions of its base glyphs and their marks. The verifier also checks the page with that rule removed before accepting the edit.

An input method can show provisional letters while you type or select a candidate. Texloom waits for the final text before proposing the LaTeX edit. A verified replacement becomes one Undo step. If verification fails, the draft stays available on the page. With Auto compile off, use Compile or Save to apply the draft.

Backspace and Delete can join mapped plain paragraphs or remove a selected range while preserving the LaTeX outside it. This includes two adjacent ordinary paragraphs on consecutive pages when the joined paragraph fits on one of those pages. If Auto compile is off, use Compile or Save to apply the pending deletion. Undo restores the source selection and returns it to the PDF when the restored document compiles and its text maps again. Use Layout controls to remove a supported image reference while keeping the caption and the image file.

While an input method is composing in the source editor, Texloom keeps the last
PDF visible. A visual edit still being verified gives way to the source editor.
Choose Compile during composition to build the settled source when composition
finishes. Cancel compile withdraws the queued request and keeps the draft.

If a PDF edit reaches source history but its preview fails, choose Compile to
refresh the display. Texloom reconnects pending plain-text drafts when it can
verify their refreshed passages. With Auto compile off, choose Compile again
to apply the pending text. If a passage cannot be verified, its draft remains
available to copy. If Texloom cannot confirm whether the edit reached source
history, it pauses writes and keeps the draft available.

Character edits that fit on a mapped line display a draft at the compiled baseline and leave the neighboring PDF lines in place. Edits that change line breaks or need more room use the multiline draft before TeX publishes the verified layout.

Supported text can contain LaTeX nonbreaking spaces such as `256~MiB`, explicit punctuation commands, and ordinary TeX shorthand for dashes and paired quotation marks. Texloom matches the punctuation printed by the project's font. Editing a nearby word preserves the original TeX spelling.

### Text inside commands, tables and links

Résumé and letterhead templates often pass their text to custom commands such as `\resumeItem{...}`. Texloom reads the command definitions in the project's `.tex`, `.sty` and `.cls` files and offers each argument that the command prints. Table cells, link labels, title fields, centered lines and text beside math use the same path. Click one of these pieces to type in it. Several pieces can share one PDF line, and each keeps its own source range.

An edit replaces only the selected argument. Texloom compiles a private copy with that argument marked, checks that it is the text under the caret, and publishes the change when the surrounding text, graphics and links are unchanged. These pieces stay on one source line, so Enter is unavailable in them. Use the source editor to add an entry or a line. Math, generated text such as page numbers, and arguments that a command prints more than once remain read-only in the PDF.

In **Type in PDF**, Ctrl-click rendered text to open its source location without changing the document. A uniquely mapped literal caret opens at its source column. For a supported local macro expansion, Texloom can open the command that produced it when SyncTeX confirms the source line for the displayed build. Repeated or unprojectable text such as cross-references uses the compiler-reported source line. If the lookup is ambiguous or resolves outside the opened project, the app leaves the editor where it was.

Run the packaged Windows pointer, typing, join, Undo and Save regression with Node from the repository root. Supply the path to the executable in a complete portable build. Test documents and results go under `artifacts/native-pdf-typing/`.

```powershell
node scripts/check-native-pdf-typing.mjs "C:\path\to\Texloom.exe"
node scripts/check-native-pdf-typing.mjs "C:\path\to\Texloom.exe" --long-project
node scripts/check-native-pdf-typing.mjs "C:\path\to\Texloom.exe" --command-text
```

The long-project test uses a generated LaTeX project with included files. To replay the same checks on a local copy of the Texloom report, pass `--full-report` followed by its private `main.tex` path.

The editor updates the affected draft on screen and batches edits before verification. A verification build still typesets the complete project. Page breaks, labels, generated lists, counters, and package code can affect later output after a local edit. A fragment compile would need evidence that the downstream output stays valid. Texloom’s existing repeated-build work reuses compiler identification and narrows dependency-check costs while preserving full build verification.

A future incremental experiment should compare full and incremental PDFs and SyncTeX mappings on the same inputs. Include paragraph reflow, page breaks, tables, floats, cross-references, and bibliography changes. Measure click-to-caret, keystroke-to-visible-text, and time to verified publication separately. An unchanged command and dependency inventory can identify some safe reuse opportunities. It cannot establish that two different TeX documents produce equivalent later pages.

## Editing structure

- Inside ordinary prose, Enter replaces the selected text or splits at the caret. Texloom writes a blank LaTeX line and keeps the caret with the second paragraph, even when it flows onto the next PDF page.
- At the end of ordinary prose or a supported heading, Enter opens a draft for the following paragraph. The source update keeps any heading short title and attached labels. The draft needs text to become a saved paragraph.
- In an ordinary bullet, Enter splits the item or opens a new one at the end. Backspace at the start of an item and Delete at the end join ordinary neighboring bullets. Standard nested bullets can be edited within their own list. A reference label on the second item blocks a join. Enter at the end of the last plain numbered item adds the next number.
- Ctrl+B, Ctrl+I and Ctrl+U apply supported character formatting. The source editor handles custom item labels, numbered-list renumbering, table structure and math. Published structural edits share the app's Undo history.

With Auto compile off, use Compile or Save to apply the structural draft. An unsuccessful verification leaves the draft on the page and preserves the last verified PDF and source.

## Paragraph spacing

Use **Layout controls** to change an existing first-line indentation or paragraph gap assignment, a vertical gap, or the extra space at a supported explicit line break. Ctrl-click in the PDF to locate the LaTeX command in an included file. A parameter on the source cursor's line is selected when it is the only option on that line. When several commands share a line or the selection spans a mixed range, choose the exact parameter. Indentation and paragraph-gap assignments affect their existing TeX scope.

Explicit line breaks keep their existing unit. A plain break without a length, an inherited default, a computed length or a table-row break requires source editing. Texloom compiles the change before adding one Undo step. Close the window to cancel a change that is still compiling. If protected rendered content changes or the new value has no visible effect, the controls stay open so you can try another value.

## Undo and Redo

Verified PDF edits and source typing share one history. A PDF edit records the selection from before the edit and the resulting caret when those positions can be projected to LaTeX. Undo and Redo restore the recorded source positions and return to the PDF when a fresh build confirms the mapping. Unmapped positions fall back to the source view or clear the selection. A source-editor IME composition is grouped as one edit, including provisional changes separated by pauses.

## Clipboard

Copy uses the text's reading order. Cut copies first, then checks that the source and selection are still current. A cut across adjacent ordinary paragraphs uses the same checked deletion as Backspace and Delete. If verification refuses a cut, the copied text is still on the clipboard.

Paste reads plain text. In supported prose it replaces the exact selected LaTeX range, escapes characters such as percent signs and ampersands, and can insert an ordinary paragraph break. A selection spanning separately mapped passages can be copied or cut when the range qualifies. Paste into one editable passage or make the replacement in the source editor. Apply a pending clipboard edit with Compile or Save when Auto compile is off.

## Keyboard navigation and document order

Press **F6** to move between the source editor and the PDF preview. In the preview, **Enter** starts at a visible mapped passage in Type in PDF mode. **Shift+Tab** returns from the passage to the preview. In Select objects mode, press **Enter** in the preview, move between selectable lines with **Up** or **Down**, and activate a line to map its source. **Escape** clears the selection.

To move a paragraph or list item, put the caret inside it and press **Alt+Page Up** or **Alt+Page Down**. The source editor also offers these actions in its context menu. A selection must stay within one supported body. Texloom exchanges neighboring plain paragraphs or simple sibling items within a list. A heading, a custom item label or an ambiguous boundary can prevent the move. The source editor remains available for those cases.

## Images and tables

Select a PNG or JPEG on a freshly compiled page in an editing mode. Click the picture, right-click it, or tab to it and press **Enter** or **Shift+F10**. The picture panel identifies the source line. Only the selected occurrence has handles.

Drag a corner to resize. **Lock proportions** starts on. Clear it to set width and height separately. Alternatively, enter dimensions in cm, mm, inches or PDF points (bp), or set a percentage of the size on the compiled page. **Original proportions** uses the image's aspect ratio after cropping.

With the picture focused, use **+** or **−** to resize, **R** to rotate left, **C** to edit crop margins or **P** to replace this occurrence. The panel also offers quarter turns, crop reset and alignment. Crop margins are measured in PDF points from the original, unrotated edges. A replacement uses the same project image storage as **Import image**. Other references retain their original paths. The preview shows the adjustment while TeX determines exact alignment, line wrapping and float placement on **Apply**.

**Escape** or **Cancel** discards pending adjustments. **Apply** typesets and checks the edit before recording one Undo step. Save to publish any required replacement file. The original image stays intact.

Use literal, project-relative image paths on their own lines in the main file. The supported layouts are standalone pictures and simple figures with one picture and an optional plain caption and label. Alignment requires a separate paragraph or a simple figure. When a macro, unsupported option, overlapping image or uncertain page match prevents verification, use the source editor.

**Import image** stages a copy for the current project. The inserted path identifies its contents. Save writes the required image before the source that refers to it. An unsaved project copy or ZIP can include the referenced staged bytes. Undo and **Remove image reference** retain the image file because other documents or macros may still use it. Restore a changed or missing published image before saving again.

Use **Layout controls** to edit a supported caption or move a simple figure next to a compatible figure. A caption can turn a standalone image or table into a float. LaTeX determines where floats appear.

For a supported `tabular` grid of up to eight rows and eight columns, choose **Edit table** in Layout controls. Select a cell with the pointer or navigate using **Alt** and the arrow keys. Apply or reset pending cell or caption text before changing rows or columns. Insertions go after the selected row or column. Use the source editor for merged cells, custom commands and complex math.

## Compositor as a direct comparison

Compositor advertises direct editing of typeset LaTeX, a source editor, standard LaTeX files, local operation, and visual equation editing on macOS and Windows. Its author describes a source-backed editing model and a typeset view handling keyboard input in a 2018 article. The 2026 release notes document incremental typesetting work, including avoidance of a full pass in one scrolling workflow. Those notes establish that Compositor does incremental work without specifying the coverage of every edit in the current product. [Compositor](https://compositorapp.com/) · [Author’s engineering article](https://compositorapp.com/blog/2018-09-29/Testing/) · [Incremental typesetting release notes](https://compositorapp.com/blog/2026-10-12/Compositor-Windows-092/)

Texloom’s comparison should focus on preserving existing project files, using the project’s chosen local compiler, and verifying the source changes made by a visual edit. Compositor’s published limitations list file flattening and a TeX Live 2018 package base. Test those differences with actual project fixtures before making compatibility or performance claims. A related-work comparison should include editing latency, source and project fidelity, and the scope of visual operations each product accepts. [Compositor limitations](https://compositorapp.com/#current-limitations)

## Editing shortcuts

In **Type in PDF**, click **Edit** below the preview, right-click the preview or press Shift+F10. The menu shows each shortcut. Use the arrow keys, Home or End to move between available actions. Enter or Space runs the selected action. Escape dismisses the menu and keeps your selection. To select text without dragging, choose **Select range** and click both ends.

Use Ctrl+C, Ctrl+X, Ctrl+V or Delete for selections and Ctrl+B, Ctrl+I or Ctrl+U for formatting. Enter starts a paragraph or item, Shift+Enter inserts a line break and Tab inserts a tab where supported. At a paragraph boundary, Backspace joins with the previous paragraph and Delete joins with the next one. Ctrl+Shift+Enter opens the dialog to append a paragraph at the end of the document.

Ctrl+T or the + button after the last tab opens a new tab with the project launcher while keeping unsaved work in its original tab. Choose a project or create one. Ctrl+W dismisses the empty tab and returns to the previous project. On a project tab, Ctrl+W follows the usual close and save prompts. Ctrl+PageUp and Ctrl+PageDown switch open projects.
