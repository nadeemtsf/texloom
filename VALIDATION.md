# Texloom validation

The [Windows workflow](.github/workflows/ci.yml) runs the Rust and frontend suites, checks independent PDF inspection, and builds the unsigned portable application. The [visual proof workflow](.github/workflows/proof.yml) checks source transformations and rendered output.

Run the full gate with local LaTeX engines using the [local CI guide](docs/LOCAL-CI.md). The [PDF text editing guide](docs/PDF-TEXT-EDITING.md) describes the Windows interaction replay. The [implementation status](docs/IMPLEMENTATION-STATUS.md) covers the supported workflows.

Check results for the specific pull request or commit under [Actions](https://github.com/nadeemtsf/texloom/actions).
