param([switch]$Silent)
$ErrorActionPreference = 'Stop'

function Get-ZhiyueWebViewVersion([string[]]$Values) {
    $highest = [Version]'0.0.0.0'
    foreach ($value in $Values) {
        $parsed = $null
        if ([Version]::TryParse($value, [ref]$parsed) -and $parsed -gt $highest) { $highest = $parsed }
    }
    return $highest.ToString()
}

function Get-ZhiyuePrerequisiteState {
    $release = 0
    $webVersions = @()
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry32, [Microsoft.Win32.RegistryView]::Registry64)) {
        foreach ($hive in @([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryHive]::CurrentUser)) {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
            try {
                if ($hive -eq [Microsoft.Win32.RegistryHive]::LocalMachine) {
                    $key = $base.OpenSubKey('SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full')
                    if ($key) {
                        try { $release = [Math]::Max($release, [int]$key.GetValue('Release', 0)) }
                        finally { $key.Dispose() }
                    }
                }
                $key = $base.OpenSubKey('SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}')
                if ($key) {
                    try {
                        $webVersions += [string]$key.GetValue('pv', '')
                    } finally { $key.Dispose() }
                }
            } finally { $base.Dispose() }
        }
    }
    [PSCustomObject]@{ NetRelease = $release; WebViewVersion = (Get-ZhiyueWebViewVersion $webVersions) }
}

function Get-ZhiyueDependencyPlan($State) {
    if ($State.NetRelease -lt 528040) {
        [PSCustomObject]@{
            Id = 'DotNet'; Name = '.NET Framework 4.8'; Elevate = $true
            Url = 'https://go.microsoft.com/fwlink/?linkid=2085155'
            Arguments = '/passive /norestart /ChainingPackage Zhiyue'
        }
    }
    $parsed = $null
    if (-not [Version]::TryParse([string]$State.WebViewVersion, [ref]$parsed) -or $parsed -lt [Version]'114.0.0.0') {
        [PSCustomObject]@{
            Id = 'WebView2'; Name = 'Microsoft Edge WebView2 Runtime (114+)'; Elevate = $false
            Url = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703'
            Arguments = '/silent /install'
        }
    }
}

function Confirm-ZhiyueDependencies($Plan) {
    Add-Type -AssemblyName System.Windows.Forms
    $names = ($Plan | ForEach-Object { '• ' + $_.Name }) -join "`r`n"
    $message = "只需安装以下缺少或版本不足的依赖：`r`n`r`n$names`r`n`r`n将从微软官网下载，可能需要联网、管理员许可或重启。已有且满足要求的依赖会跳过。`r`n.NET 4.8 会升级较旧的 .NET 4.x；WebView2 低于 114 时需升级以支持编辑器。是否继续？"
    return [System.Windows.Forms.MessageBox]::Show($message, '知页 · 运行环境', 'YesNo', 'Question', 'Button2') -eq 'Yes'
}

function Assert-ZhiyueDependencySignature([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or -not $signature.SignerCertificate -or
        $signature.SignerCertificate.Subject -notmatch '(?:^|,\s*)O=Microsoft Corporation(?:,|$)') {
        throw 'Microsoft signature verification failed.'
    }
}

function Save-ZhiyueDependency($Dependency, [string]$Directory = $PSScriptRoot) {
    $path = Join-Path $Directory ($Dependency.Id + '-setup.exe')
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Write-Host ('Downloading from Microsoft: ' + $Dependency.Name)
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    if (-not [Environment]::Is64BitProcess -and [Environment]::Is64BitOperatingSystem) {
        $curl = Join-Path $env:SystemRoot 'Sysnative\curl.exe'
    }
    if (Test-Path -LiteralPath $curl) {
        & $curl --silent --show-error --fail --location --proto '=https' --proto-redir '=https' --max-time 180 --output $path $Dependency.Url
        if ($LASTEXITCODE -ne 0) { throw ('Microsoft download failed: ' + $LASTEXITCODE) }
    } else {
        Invoke-WebRequest -UseBasicParsing -Uri $Dependency.Url -OutFile $path -TimeoutSec 180
    }
    Assert-ZhiyueDependencySignature $path
    return $path
}

function Start-ZhiyueDependency($Dependency, $Path) {
    $file = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
        Assert-ZhiyueDependencySignature $Path
        $arguments = @{ FilePath = $Path; ArgumentList = $Dependency.Arguments; Wait = $true; PassThru = $true }
        if ($Dependency.Elevate) { $arguments.Verb = 'RunAs' }
        else { $arguments.WindowStyle = 'Hidden' }
        $process = Start-Process @arguments
        return $process.ExitCode
    } finally { $file.Dispose() }
}

function Invoke-ZhiyuePrerequisites {
    param(
        [switch]$Silent,
        [scriptblock]$ReadState = { Get-ZhiyuePrerequisiteState },
        [scriptblock]$Confirm = { param($plan) Confirm-ZhiyueDependencies $plan },
        [scriptblock]$Download = { param($dependency) Save-ZhiyueDependency $dependency },
        [scriptblock]$RunInstaller = { param($dependency, $path) Start-ZhiyueDependency $dependency $path }
    )
    try {
        $plan = @(Get-ZhiyueDependencyPlan (& $ReadState))
        if ($plan.Count -eq 0) { Write-Host 'Runtime prerequisites already installed; skipping downloads and installers.'; return 0 }
        if ($Silent -or -not (& $Confirm $plan)) { return 1602 }
        foreach ($dependency in $plan) {
            $remaining = @(Get-ZhiyueDependencyPlan (& $ReadState) | Where-Object { $_.Id -eq $dependency.Id })
            if ($remaining.Count -eq 0) { continue }
            $file = & $Download $dependency
            $remaining = @(Get-ZhiyueDependencyPlan (& $ReadState) | Where-Object { $_.Id -eq $dependency.Id })
            if ($remaining.Count -eq 0) { continue }
            $code = & $RunInstaller $dependency $file
            if ($code -isnot [int]) { throw 'Runtime installer did not return a valid exit code.' }
            if ($code -eq 3010 -or $code -eq 1641) { return 3010 }
            if ($code -ne 0) { Write-Host ('Runtime installer returned: ' + $code); return $code }
            $remaining = @(Get-ZhiyueDependencyPlan (& $ReadState) | Where-Object { $_.Id -eq $dependency.Id })
            if ($remaining.Count -ne 0) { throw ('Runtime is still unavailable: ' + $dependency.Name) }
        }
        return 0
    } catch {
        $cause = $_.Exception.GetBaseException()
        if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) { return 1602 }
        Write-Host ('Runtime preparation failed: ' + $_.Exception.Message)
        return 1
    }
}

if ($MyInvocation.InvocationName -ne '.') { exit (Invoke-ZhiyuePrerequisites -Silent:$Silent) }
