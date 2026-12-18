# Windows preview installer checks

Use the exact unsigned Windows x64 `Setup.exe` being considered for release.
Record its source commit and SHA-256, the Windows version, and the outcome for
each route you tested. Use a disposable Windows instance and a synthetic
project for installation, removal and recovery checks.

## With MiKTeX or TeX Live already installed

1. Run Texloom setup and expand its details. Confirm it reports a successful
   Article template compile and leaves the existing LaTeX installation in place.
2. Open Texloom, choose the Article template in Projects, and compile it.
   Verify that the PDF opens and a time appears beside Auto Compile. Make a
   small source change and check the time after the next completed preview.

## With no LaTeX distribution installed

1. Start setup on Windows 11 x64. Confirm it offers MiKTeX after installing
   Texloom. Choose Yes and follow the official MiKTeX wizard. Leave **Check
   for updates now** selected, then close the wizard. Confirm that setup
   waits through any temporary package database lock and compiles the Article.
2. Open Texloom, create an Article, and confirm it displays the compiled PDF
   without manual package installation. Record language-specific checks in
   [#205](https://github.com/nadeemtsf/texloom/issues/205).
3. On a separate clean test run, skip or cancel MiKTeX. Verify that Texloom
   opens and shows setup guidance when you try to compile.
4. In a snapshot with WebView2 missing, confirm that setup provisions the
   runtime and Texloom opens.

## Installation modes and data preservation

1. Run silent, passive and update setup in separate disposable snapshots.
   Record whether each completes without launching the MiKTeX wizard.
2. Save a synthetic project and confirm its recovery draft can be reopened
   before uninstalling. Uninstall Texloom and check that the LaTeX installation,
   project files and recovery data remain available. Reinstall Texloom and
   reopen the project and its recovery draft.

Projects that use additional fonts or LaTeX packages can still require those
dependencies. Record results and untested routes in the [Windows setup issue](https://github.com/nadeemtsf/texloom/issues/34).
