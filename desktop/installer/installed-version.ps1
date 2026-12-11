param(
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][version]$Target
)
$ErrorActionPreference = 'Stop'
try {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($Executable)
    if ($info.OriginalFilename -ine 'StudyReview.exe') { exit 12 }
    if ($info.ProductName -ceq '知页' -and $info.ProductVersion -match '^\d+\.\d+\.\d+$') {
        $current = [version]$info.ProductVersion
        if ($info.FileVersion -ne "$current.0") { exit 12 }
    } elseif ($info.ProductName -ceq 'StudyReview' -and $info.FileVersion -eq '1.0.0.0') {
        # Both published legacy packages reported 1.0.0.0. Identify their actual
        # executables, including portable copies without an uninstall registration.
        $stream = [IO.File]::OpenRead($Executable)
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose(); $sha.Dispose() }
        switch ($hash) {
            '014C0089280E8154B5DB6C780429E3129B731FAFE1A3E82BFF7E0E30906D61F1' {
                $current = [version]'0.1.1'
            }
            'D73731810980E9E029EE318DA5463753DDF23BE56B24827E45D63C9F69480756' {
                [Console]::Write('20261022-095356')
                exit 0
            }
            default { exit 12 }
        }
    } else { exit 12 }
    [Console]::Write($current.ToString())
    if ($current -gt $Target) { exit 11 }
    if ($current -eq $Target) { exit 10 }
    exit 0
} catch {
    # Unreadable and unrecognized executables both require another destination.
}
exit 12
