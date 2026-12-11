param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$Directory
)
$ErrorActionPreference = 'Stop'

# Both Windows build scripts write UTF-8 without a BOM and one CRLF.
function Get-ChecksumBytes($name, $hash) {
    return ,([Text.Encoding]::UTF8.GetBytes("$hash  $name`r`n"))
}
function Get-BytesDigest([byte[]]$bytes) {
    $hash = [Security.Cryptography.SHA256]::HashData($bytes)
    return 'sha256:' + [Convert]::ToHexString($hash).ToLowerInvariant()
}

$packages = [ordered]@{}
$names = foreach ($name in 'Zhiyue-Setup-Windows-x64.exe', 'Zhiyue-Portable-Windows-x64.zip') {
    $file = Get-Item -LiteralPath (Join-Path $Directory $name)
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $sidecar = (Get-FileHash -LiteralPath ($file.FullName + '.sha256') -Algorithm SHA256).Hash
    if (!$file.Length -or (Get-BytesDigest (Get-ChecksumBytes $name $hash)) -ine "sha256:$sidecar") {
        throw "Checksum or filename mismatch for $name"
    }
    $packages[$name] = @{ Path = $file.FullName; Hash = $hash }
    $name
    "$name.sha256"
}

$api = "repos/$env:GITHUB_REPOSITORY"
$remoteTag = gh api "$api/git/ref/tags/$Tag" --jq '.object.sha'
if ($LASTEXITCODE -ne 0) { throw "Cannot verify remote tag $Tag" }
$localTag = git rev-parse "refs/tags/$Tag"
if ($LASTEXITCODE -ne 0 -or $localTag -ne $remoteTag) { throw "Remote tag $Tag moved after checkout." }

# Listing releases also finds unpublished drafts for the workflow token.
$releases = gh api --paginate "$api/releases?per_page=100" --jq '.[] | {id, tag_name, draft}'
if ($LASTEXITCODE -ne 0) { throw 'Cannot read releases.' }
$existing = @($releases | ConvertFrom-Json | Where-Object tag_name -ceq $Tag)
if ($existing.Count -gt 1) { throw "Multiple releases already exist for $Tag." }
if ($existing.Count -eq 0) {
    gh release create $Tag --draft --verify-tag --title "知页 $Tag" --notes-from-tag
    if ($LASTEXITCODE -ne 0) { throw 'Draft creation failed.' }
    $id = gh release view $Tag --json databaseId --jq '.databaseId'
    if ($LASTEXITCODE -ne 0) { throw 'Cannot locate new draft.' }
} else {
    if (!$existing[0].draft) { throw "Release $Tag is already published." }
    $id = $existing[0].id
}
if ("$id" -notmatch '^[1-9][0-9]*$') { throw 'Missing release ID.' }

# Each POST adds one missing asset by release ID. GitHub rejects duplicate names.
$uploaded = @{}
while ($true) {
    $result = gh api "$api/releases/$id"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot read draft.' }
    $draft = $result | ConvertFrom-Json
    if (!$draft.draft -or $draft.id -ne $id -or $draft.tag_name -cne $Tag) { throw "Expected draft $id for $Tag." }
    $assets = @{}
    foreach ($asset in $draft.assets) {
        if ($asset.name -cnotin $names -or $assets.ContainsKey($asset.name) -or $asset.size -le 0 -or
            $asset.state -cne 'uploaded' -or $asset.digest -cnotmatch '^sha256:[0-9a-f]{64}$') {
            throw "Unexpected or incomplete existing asset: $($asset.name). Inspect the draft."
        }
        $assets[$asset.name] = $asset.digest
    }
    foreach ($name in $uploaded.Keys) {
        if ($assets[$name] -cne $uploaded[$name]) { throw "Uploaded asset changed or disappeared: $name" }
    }

    # A rebuilt ZIP or EXE may differ byte-for-byte. Pair existing packages with their own digests.
    $missing = foreach ($name in $packages.Keys) {
        $hash = $packages[$name].Hash
        if ($assets.ContainsKey($name)) {
            $hash = $assets[$name].Substring(7)
        } else {
            @{ Name = $name; Digest = "sha256:$hash"; Data = @{ InFile = $packages[$name].Path } }
        }
        $bytes = Get-ChecksumBytes $name $hash
        $digest = Get-BytesDigest $bytes
        if (!$assets.ContainsKey("$name.sha256")) {
            @{ Name = "$name.sha256"; Digest = $digest; Data = @{ Body = $bytes } }
        } elseif ($assets["$name.sha256"] -cne $digest) {
            throw "Existing $name.sha256 does not match the available package. Inspect the draft."
        }
    }
    $next = @($missing)[0]
    if (!$next) { break }
    $data = $next.Data
    $uploadUrl = "https://uploads.github.com/$api/releases/$id/assets?name=$($next.Name)"
    $asset = Invoke-RestMethod -Method Post -Uri $uploadUrl -Headers @{ Authorization = "Bearer $env:GH_TOKEN" } `
        -ContentType 'application/octet-stream' @data
    if ($asset.name -cne $next.Name -or $asset.digest -cne $next.Digest -or $asset.state -cne 'uploaded') {
        throw "GitHub did not confirm the expected bytes for $($next.Name). Inspect the draft."
    }
    $uploaded[$next.Name] = $next.Digest
}
Write-Host "Verified all four assets on draft $Tag."
