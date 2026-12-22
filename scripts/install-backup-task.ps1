#Requires -Version 5.1
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [Parameter(Mandatory = $true)]
    [ValidateNotNullOrEmpty()]
    [string]$Account,
    [string]$TaskName = 'PAL-Reservation-Sauvegarde'
)

$ErrorActionPreference = 'Stop'
$Backend = Split-Path -Path $PSScriptRoot -Parent
$Node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$Runner = Join-Path $Backend 'tools\backup.cjs'
$Config = Join-Path $Backend '.env'
if (-not (Test-Path -LiteralPath $Runner -PathType Leaf) -or -not (Test-Path -LiteralPath $Config -PathType Leaf)) {
    throw 'Fichiers du backend incomplets.'
}
if (-not (Select-String -LiteralPath $Config -Pattern '^\s*NODE_ENV\s*=\s*production\s*$' -Quiet)) {
    throw 'Verifier NODE_ENV=production dans le fichier .env du serveur Windows.'
}
if (Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue) {
    throw 'Cette tache existe deja. Examiner sa configuration avant modification.'
}

# Le compte utilise des ressources locales et aucun mot de passe ne figure dans la commande.
$Principal = New-ScheduledTaskPrincipal -UserId $Account -LogonType S4U -RunLevel Limited
$Action = New-ScheduledTaskAction -Execute $Node -Argument 'tools\backup.cjs due' -WorkingDirectory $Backend
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15)
$Settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3)
if ($PSCmdlet.ShouldProcess($TaskName, "Planifier la sauvegarde de $Backend avec $Account")) {
    Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Principal $Principal -Action $Action -Trigger $Trigger -Settings $Settings -Description 'Sauvegarde PAL avec essai temporaire de restauration et conservation controlee'
    Get-ScheduledTaskInfo -TaskName $TaskName -TaskPath '\'
}
