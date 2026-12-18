#requires -Version 7.0
param([Parameter(Mandatory)][string]$Installer)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
    throw 'Run the installation check in a disposable GitHub-hosted Windows VM.'
}

function Invoke-SetupProcess([string]$Program, [string[]]$Arguments, [int]$Expected = 0) {
    $process = Start-Process -FilePath $Program -ArgumentList $Arguments -WindowStyle Hidden -PassThru
    try {
        if (!$process.WaitForExit(180000)) { throw "$(Split-Path -Leaf $Program) did not finish." }
        if ($process.ExitCode -ne $Expected) {
            throw "$(Split-Path -Leaf $Program) exited with $($process.ExitCode), expected $Expected."
        }
    } finally {
        $process.Dispose()
    }
}

$installer = (Resolve-Path -LiteralPath $Installer).Path
$run = Join-Path $env:RUNNER_TEMP ('texloom-install-'+[Guid]::NewGuid().ToString('N'))
$app = Join-Path $run 'app'
$binary = Join-Path $app 'texloom-desktop.exe'
$uninstaller = Join-Path $app 'uninstall.exe'
$profile = Join-Path $env:APPDATA 'dev.texloom.desktop'
if ((Test-Path -LiteralPath $profile) -or (Get-Command pdflatex,xelatex,lualatex -ErrorAction SilentlyContinue)) {
    throw 'The Windows VM already has Texloom profile data or an accessible TeX compiler.'
}

$null = New-Item -ItemType Directory -Path $run,$profile
$project = Join-Path $run 'main.tex'
$profileMarker = Join-Path $profile 'installer-preservation.txt'
[IO.File]::WriteAllText($project, "\documentclass{article}`n\begin{document}`nSynthetic document.`n\end{document}`n")
[IO.File]::WriteAllText($profileMarker, 'Synthetic Texloom data directory marker')
$expected = @{}
foreach ($file in $project,$profileMarker) { $expected[$file] = (Get-FileHash -LiteralPath $file).Hash }

function Confirm-PreservedFiles {
    foreach ($file in $expected.Keys) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file).Hash -cne $expected[$file]) {
            throw 'An install or uninstall changed project or profile bytes.'
        }
    }
}

# NSIS consumes the directory after /D= as the final, unquoted argument.
$flags = @('/S', "/D=$app")
Invoke-SetupProcess $installer $flags
if (!(Test-Path -LiteralPath $binary -PathType Leaf) -or !(Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
    throw 'Silent setup did not install the application and uninstaller.'
}
Invoke-SetupProcess $binary @('--check-latex-for-setup') -Expected 10
Confirm-PreservedFiles
# Without _?=, NSIS starts a temporary copy and the first process can exit early.
# Run a copy outside the app directory so it can also remove the installed uninstaller.
$uninstallCopy = Join-Path $run 'uninstall.exe'
Copy-Item -LiteralPath $uninstaller -Destination $uninstallCopy
Invoke-SetupProcess $uninstallCopy @('/S', "_?=$app")
if ((Test-Path -LiteralPath $binary) -or (Test-Path -LiteralPath $uninstaller)) {
    throw 'Silent uninstall left the application executable or uninstaller behind.'
}
Confirm-PreservedFiles
Invoke-SetupProcess $installer $flags
Invoke-SetupProcess $binary @('--check-latex-for-setup') -Expected 10
Confirm-PreservedFiles

$digest = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Output "Silent setup, uninstall and reinstall passed for installer SHA-256 $digest. The project and application-data marker retained exact bytes. The setup probe reported missing TeX."
