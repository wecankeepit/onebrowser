# Looks at the accounts on this Windows computer and says of each one only what kind it is.
# It prints no names. It changes nothing, writes no file and sends nothing. No administrator is needed.
#
# In a Windows PowerShell window, in the folder this file is in:   .\windows-accounts-look.ps1

$ErrorActionPreference = 'Stop'
$watch = [Diagnostics.Stopwatch]::StartNew()

# --- Part 1: the count, in the words onebrowser itself uses (src/host/windows-accounts.ts)
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$all = @(Get-CimInstance Win32_UserAccount -Filter 'LocalAccount=True')
$mine = @($all | Where-Object { $_.SID -eq $me }).Count
$others = @($all | Where-Object { $_.SID -ne $me -and -not $_.Disabled }).Count
$domain = [bool](Get-CimInstance Win32_ComputerSystem).PartOfDomain
$cloud = Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\CloudDomainJoin\JoinInfo\*'
"accounts: $($all.Count); this one found: $mine; others switched on: $others; in a domain: $domain; in an organisation: $cloud"
"the count took $($watch.ElapsedMilliseconds) ms, without the start of PowerShell"

# --- Part 2: what kind each account that is switched on is
$windows = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'

# Names that programs give the accounts they make. Only the program is printed, on the right.
$programs = @{ 'CodexSandbox*' = 'Codex'; 'postgres' = 'PostgreSQL'; '__vmware*' = 'VMware'; 'ASPNET' = '.NET'; 'SQL*' = 'SQL Server'; 'defaultuser*' = 'Windows setup' }

$n = 0
foreach ($account in (Get-LocalUser | Where-Object { $_.Enabled })) {
  $n++
  $sid = $account.SID.Value

  $kind = 'not known'
  if ([int64]($sid -split '-')[-1] -lt 1000) { $kind = 'built into Windows' }
  foreach ($pattern in $programs.Keys) { if ($account.Name -like $pattern) { $kind = "made by a program: $($programs[$pattern])" } }
  if ("$($account.PrincipalSource)" -eq 'MicrosoftAccount') { $kind = 'signs in with a Microsoft account' }
  if ($sid -eq $me) { $kind = "the one you are using ($kind)" }

  $folder = Test-Path "$windows\ProfileList\$sid"

  # 0 in this list keeps an account off the sign-in screen, as programs do with theirs.
  $list = "$windows\Winlogon\SpecialAccounts\UserList"
  $hidden = (Test-Path $list) -and ((Get-Item $list).GetValue($account.Name) -eq 0)

  # Not to be relied on: a program starting something under an account counts as a sign-in here, and an account in use may read "longer ago".
  $last = 'never'
  if ($account.LastLogon) { if ($account.LastLogon -gt (Get-Date).AddDays(-30)) { $last = 'in the last 30 days' } else { $last = 'longer ago' } }

  "account ${n}: $kind; user folder: $folder; hidden at sign-in: $hidden; last sign-in Windows noted: $last"
}
