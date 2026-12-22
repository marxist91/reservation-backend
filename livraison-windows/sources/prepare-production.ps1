# A lancer sur le poste de preparation, depuis les sources.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$CacheNpm
)
$ErrorActionPreference = 'Stop'
$cache = (Resolve-Path -LiteralPath $CacheNpm).Path
Push-Location $PSScriptRoot
try {
    & node.exe scripts/prepare-production.cjs $cache
    if ($LASTEXITCODE -ne 0) { throw "Preparation interrompue, code $LASTEXITCODE." }
} finally {
    Pop-Location
}
