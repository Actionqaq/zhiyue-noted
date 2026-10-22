$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\installer\prerequisites.ps1')
$script:checks = 0
function Assert($condition, $message) {
    if (-not $condition) { throw $message }
    $script:checks++
}
function Scenario($net, $web, $accept = $true, $exitCode = 0, $changesState = $true) {
    $fixture = @{ NetRelease = $net; WebViewVersion = $web; Downloads = @(); Runs = @(); Prompts = 0 }
    $read = { [PSCustomObject]@{ NetRelease = $fixture.NetRelease; WebViewVersion = $fixture.WebViewVersion } }.GetNewClosure()
    $confirm = { param($plan) $fixture.Prompts++; return $accept }.GetNewClosure()
    $download = { param($dependency) $fixture.Downloads += $dependency.Id; return ('test-' + $dependency.Id + '.exe') }.GetNewClosure()
    $run = {
        param($dependency, $file)
        $fixture.Runs += $dependency.Id
        if ($changesState) {
            if ($dependency.Id -eq 'DotNet') { $fixture.NetRelease = 528040 }
            else { $fixture.WebViewVersion = '141.0.3537.71' }
        }
        return $exitCode
    }.GetNewClosure()
    $result = Invoke-ZhiyuePrerequisites -ReadState $read -Confirm $confirm -Download $download -RunInstaller $run
    return @{ Code = $result; State = $fixture }
}

$case = Scenario 528040 '141.0.0.0'
Assert ($case.Code -eq 0) 'Ready dependencies must pass.'
Assert ($case.State.Downloads.Count -eq 0 -and $case.State.Runs.Count -eq 0 -and $case.State.Prompts -eq 0) 'Installed dependencies must not be touched.'
$case = Scenario 533325 '142.0.0.0'
Assert ($case.State.Runs.Count -eq 0) '.NET 4.8.1 must not be downgraded.'
$case = Scenario 461808 '141.0.0.0'
Assert ($case.Code -eq 0 -and ($case.State.Runs -join ',') -eq 'DotNet') 'Only the missing .NET version should be installed.'
$case = Scenario 528049 ''
Assert ($case.Code -eq 0 -and ($case.State.Runs -join ',') -eq 'WebView2') 'Only missing WebView2 should be installed.'
$case = Scenario 528040 '113.0.1774.50' $false
Assert ($case.Code -eq 1602 -and $case.State.Runs.Count -eq 0 -and $case.State.Prompts -eq 1) 'An old WebView requires explicit upgrade consent.'
$case = Scenario 528040 '114.0.0.0'
Assert ($case.Code -eq 0 -and $case.State.Runs.Count -eq 0) 'A supported WebView must be skipped.'
Assert ((Get-ZhiyueWebViewVersion @('155.0.0.0', '113.0.0.0')) -eq '155.0.0.0') 'An old per-user entry must not hide a supported machine runtime.'
Assert ((Get-ZhiyueWebViewVersion @('', 'bad', '0.0.0.0', '114.0.0.0')) -eq '114.0.0.0') 'Ignore stale/invalid registry versions.'
$case = Scenario 0 ''
Assert ($case.Code -eq 0 -and ($case.State.Runs -join ',') -eq 'DotNet,WebView2') 'Both missing dependencies should be installed in order.'
$case = Scenario 0 '' $false
Assert ($case.Code -eq 1602 -and $case.State.Downloads.Count -eq 0) 'Cancel must download and install nothing.'
$case = Scenario 0 '' $true 3010
Assert ($case.Code -eq 3010 -and $case.State.Runs.Count -eq 1) 'Reboot request must stop further installation.'
$case = Scenario 0 '' $true 1641
Assert ($case.Code -eq 3010) '1641 must be treated as reboot required.'
$case = Scenario 0 '' $true 1603
Assert ($case.Code -eq 1603 -and $case.State.Runs.Count -eq 1) 'Dependency failure must stop installation.'
$case = Scenario 0 '' $true 0 $false
Assert ($case.Code -eq 1) 'Success code without an installed runtime must fail.'
$case = Invoke-ZhiyuePrerequisites -Silent -ReadState { [PSCustomObject]@{ NetRelease = 0; WebViewVersion = '' } } -Download { throw 'Silent install must not download.' }
Assert ($case -eq 1602) 'Silent mode must refuse missing dependencies without consent.'
$case = Invoke-ZhiyuePrerequisites -ReadState { [PSCustomObject]@{ NetRelease = 528040; WebViewVersion = '' } } -Confirm { $true } -Download { throw 'Simulated download failure.' }
Assert ($case -eq 1) 'Download failure must return a failure code.'
$case = Invoke-ZhiyuePrerequisites -ReadState { [PSCustomObject]@{ NetRelease = 528040; WebViewVersion = '' } } -Confirm { $true } -Download { 'fake.exe' } -RunInstaller { $null }
Assert ($case -eq 1) 'Missing installer exit code must fail, not exit successfully.'
$case = Invoke-ZhiyuePrerequisites -ReadState { [PSCustomObject]@{ NetRelease = 0; WebViewVersion = '155.0.0.0' } } -Confirm { $true } -Download { 'fake.exe' } -RunInstaller { throw [ComponentModel.Win32Exception]::new(1223) }
Assert ($case -eq 1602) 'Declining UAC must be treated as cancellation.'
foreach ($invalid in @('', '0.0.0.0', 'garbage', '0')) {
    $plan = @(Get-ZhiyueDependencyPlan ([PSCustomObject]@{ NetRelease = 528040; WebViewVersion = $invalid }))
    Assert ($plan.Count -eq 1 -and $plan[0].Id -eq 'WebView2') "Invalid WebView version: $invalid"
}
$script:reads = 0
$case = Invoke-ZhiyuePrerequisites -ReadState {
    $script:reads++
    [PSCustomObject]@{ NetRelease = 528040; WebViewVersion = $(if ($script:reads -gt 1) { '141.0.0.0' } else { '' }) }
} -Confirm { $true } -Download { throw 'A concurrently installed dependency must be skipped.' }
Assert ($case -eq 0) 'Recheck immediately before downloading a dependency.'
$downloadRace = @{ Version = '' }
$case = Invoke-ZhiyuePrerequisites -ReadState {
    [PSCustomObject]@{ NetRelease = 528040; WebViewVersion = $downloadRace.Version }
} -Confirm { $true } -Download { $downloadRace.Version = '155.0.0.0'; return 'fake.exe' } -RunInstaller { throw 'Dependency was installed during download; do not execute its installer.' }
Assert ($case -eq 0) 'Recheck after downloading and immediately before executing a dependency installer.'
Write-Host "Installer prerequisite checks passed: $script:checks"
