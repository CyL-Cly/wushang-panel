param(
    [Parameter(Mandatory = $true)][string]$PanelUrl,
    [Parameter(Mandatory = $true)][string]$PairingCode
)

$ErrorActionPreference = 'Stop'
Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process -Force
Add-Type -AssemblyName System.Numerics

# --- Ed25519 verification (self-contained, no external tools required) ---
# .NET exposes no Ed25519 primitive, and an unverified executable must never be
# used to verify itself, so the check is implemented here with BigInteger math.
$script:EdP = [Numerics.BigInteger]::Pow(2, 255) - 19
$script:EdL = [Numerics.BigInteger]::Pow(2, 252) + [Numerics.BigInteger]::Parse('27742317777372353535851937790883648493')
$script:EdD = $null

function Get-EdMod([Numerics.BigInteger]$v) {
    $r = $v % $script:EdP
    if ($r.Sign -lt 0) { $r += $script:EdP }
    return $r
}
function Get-EdMul([Numerics.BigInteger]$a, [Numerics.BigInteger]$b) { return (Get-EdMod ($a * $b)) }
function Get-EdInv([Numerics.BigInteger]$a) {
    return [Numerics.BigInteger]::ModPow((Get-EdMod $a), ($script:EdP - 2), $script:EdP)
}
function Get-EdD {
    if ($null -eq $script:EdD) { $script:EdD = Get-EdMod (-121665 * (Get-EdInv 121666)) }
    return $script:EdD
}
function ConvertFrom-EdBytes([byte[]]$bytes) {
    # BigInteger consumes little-endian two's complement; the extra zero byte
    # keeps the value positive.
    $little = [byte[]]::new($bytes.Length + 1)
    [Array]::Copy($bytes, $little, $bytes.Length)
    $little[$bytes.Length] = 0
    return [Numerics.BigInteger]::new($little)
}
function ConvertTo-EdBytes([Numerics.BigInteger]$value, [int]$length) {
    $out = [byte[]]::new($length)
    $x = $value
    for ($i = 0; $i -lt $length; $i++) {
        $out[$i] = [byte]($x -band 255)
        $x = $x -shr 8
    }
    return $out
}
# Extended twisted Edwards coordinates (X, Y, Z, T) with x = X/Z, y = Y/Z, T = X*Y/Z.
function Get-EdPointAdd($p, $q) {
    $A = Get-EdMul (Get-EdMod ($p[1] - $p[0])) (Get-EdMod ($q[1] - $q[0]))
    $B = Get-EdMul (Get-EdMod ($p[1] + $p[0])) (Get-EdMod ($q[1] + $q[0]))
    $C = Get-EdMul (Get-EdMul $p[3] (2 * (Get-EdD))) $q[3]
    $D = Get-EdMul (2 * $p[2]) $q[2]
    $E = Get-EdMod ($B - $A)
    $F = Get-EdMod ($D - $C)
    $G = Get-EdMod ($D + $C)
    $H = Get-EdMod ($B + $A)
    return @((Get-EdMul $E $F), (Get-EdMul $G $H), (Get-EdMul $F $G), (Get-EdMul $E $H))
}
function Get-EdPointDouble($p) {
    $A = Get-EdMul $p[0] $p[0]
    $B = Get-EdMul $p[1] $p[1]
    $C = Get-EdMul (2 * $p[2]) $p[2]
    $H = Get-EdMod ($A + $B)
    $s = Get-EdMod ($p[0] + $p[1])
    $E = Get-EdMod ($H - (Get-EdMul $s $s))
    $G = Get-EdMod ($A - $B)
    $F = Get-EdMod ($C + $G)
    return @((Get-EdMul $E $F), (Get-EdMul $G $H), (Get-EdMul $F $G), (Get-EdMul $E $H))
}
function Get-EdScalarMult($p, [Numerics.BigInteger]$k) {
    $r = @([Numerics.BigInteger]::Zero, [Numerics.BigInteger]::One, [Numerics.BigInteger]::One, [Numerics.BigInteger]::Zero)
    for ($i = 254; $i -ge 0; $i--) {
        $r = Get-EdPointDouble $r
        if (((($k -shr $i) -band 1) -eq 1)) { $r = Get-EdPointAdd $r $p }
    }
    return $r
}
function Get-EdDecompress([byte[]]$encoded) {
    if ($encoded.Length -ne 32) { return $null }
    $sign = ($encoded[31] -shr 7) -band 1
    $yBytes = [byte[]]::new(32)
    [Array]::Copy($encoded, $yBytes, 32)
    $yBytes[31] = $yBytes[31] -band 0x7F
    $y = ConvertFrom-EdBytes $yBytes
    if ($y -ge $script:EdP) { return $null }
    $y2 = Get-EdMul $y $y
    $u = Get-EdMod ($y2 - 1)
    $v = Get-EdMod ((Get-EdMul (Get-EdD) $y2) + 1)
    $x2 = Get-EdMul $u (Get-EdInv $v)
    $x = [Numerics.BigInteger]::ModPow($x2, (($script:EdP + 3) / 8), $script:EdP)
    if ((Get-EdMul $x $x) -ne $x2) {
        $x = Get-EdMul $x ([Numerics.BigInteger]::ModPow(2, (($script:EdP - 1) / 4), $script:EdP))
    }
    if ((Get-EdMul $x $x) -ne $x2) { return $null }
    if (($x -band 1) -ne $sign) { $x = Get-EdMod ($script:EdP - $x) }
    return @($x, $y, [Numerics.BigInteger]::One, (Get-EdMul $x $y))
}
function Get-EdEncode($p) {
    $zi = Get-EdInv $p[2]
    $x = Get-EdMul $p[0] $zi
    $y = Get-EdMul $p[1] $zi
    $out = ConvertTo-EdBytes $y 32
    if (($x -band 1) -eq 1) { $out[31] = $out[31] -bor 0x80 }
    return $out
}
function Test-Ed25519Signature([byte[]]$PublicKey, [byte[]]$Message, [byte[]]$Signature) {
    if ($PublicKey.Length -ne 32 -or $Signature.Length -ne 64) { return $false }
    $rBytes = [byte[]]::new(32)
    $sBytes = [byte[]]::new(32)
    [Array]::Copy($Signature, 0, $rBytes, 0, 32)
    [Array]::Copy($Signature, 32, $sBytes, 0, 32)
    $s = ConvertFrom-EdBytes $sBytes
    if ($s -ge $script:EdL) { return $false }
    $pointA = Get-EdDecompress $PublicKey
    $pointR = Get-EdDecompress $rBytes
    if ($null -eq $pointA -or $null -eq $pointR) { return $false }
    $buffer = [byte[]]::new(64 + $Message.Length)
    [Array]::Copy($rBytes, 0, $buffer, 0, 32)
    [Array]::Copy($PublicKey, 0, $buffer, 32, 32)
    [Array]::Copy($Message, 0, $buffer, 64, $Message.Length)
    $sha = [Security.Cryptography.SHA512]::Create()
    try { $hash = $sha.ComputeHash($buffer) } finally { $sha.Dispose() }
    $k = (ConvertFrom-EdBytes $hash) % $script:EdL
    $baseBytes = [byte[]]::new(32)
    $baseBytes[0] = 0x58
    for ($i = 1; $i -lt 32; $i++) { $baseBytes[$i] = 0x66 }
    $base = Get-EdDecompress $baseBytes
    $left = Get-EdScalarMult $base $s
    # [S]B must equal R + [k]A.
    $right = Get-EdPointAdd $pointR (Get-EdScalarMult $pointA $k)
    $leftBytes = Get-EdEncode $left
    $rightBytes = Get-EdEncode $right
    for ($i = 0; $i -lt 32; $i++) {
        if ($leftBytes[$i] -ne $rightBytes[$i]) { return $false }
    }
    return $true
}
function Get-Ed25519PublicKey([string]$Pem) {
    $body = ($Pem -split "`n" | Where-Object { $_ -notmatch '-----' }) -join ''
    $der = [Convert]::FromBase64String($body.Trim())
    if ($der.Length -ne 44) { throw '发布公钥格式无效' }
    $key = [byte[]]::new(32)
    [Array]::Copy($der, 12, $key, 0, 32)
    return $key
}
# --- end Ed25519 verification ---

# Reject previously signed, now vulnerable releases before extraction or execution.
function Test-SecurityVersion([string]$Candidate, [string]$Floor) {
    if ($Candidate -cnotmatch '^(0|[1-9][0-9]{0,9})\.(0|[1-9][0-9]{0,9})\.(0|[1-9][0-9]{0,9})$') { return $false }
    $parts = $Candidate.Split('.')
    $minimum = $Floor.Split('.')
    $values = [uint32[]]::new(3)
    for ($i = 0; $i -lt 3; $i++) {
        $n = [uint32]0
        if (-not [uint32]::TryParse($parts[$i], [ref]$n)) { return $false }
        $values[$i] = $n
    }
    for ($i = 0; $i -lt 3; $i++) {
        if ($values[$i] -gt [uint32]$minimum[$i]) { return $true }
        if ($values[$i] -lt [uint32]$minimum[$i]) { return $false }
    }
    return $true
}


$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw '请在管理员 PowerShell 中运行'
}
$uri = $null
if (-not [Uri]::TryCreate($PanelUrl, [UriKind]::Absolute, [ref]$uri)) {
    throw '面板地址无效'
}
if ($uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
    throw '面板地址必须使用有效的 HTTPS URL'
}
if ($PairingCode -notmatch '^[0-9a-f]{64}$') {
    throw '配对码格式无效'
}
$panelHost = $uri.Host -replace '^\[|\]$', ''
$panelPort = $uri.Port

# Release signing key (Ed25519). Must stay identical to src/app/update.cpp.
$releasePublicKeyPem = @'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAq5BQEbUjGyZ+h2XFjAE969nTQhdW7aWZ/HoE9CnTZJg=
-----END PUBLIC KEY-----
'@
$github = "https://github.com/CyL-Cly/wushang-agent/releases"
$defaultRegion='auto'
$region = if ($env:WUSHANG_UPDATE_REGION) { $env:WUSHANG_UPDATE_REGION } else { $defaultRegion }
$primary = $github
$fallback = "https://gh-proxy.com/$github"
if ($region -eq 'cn' -or ($region -eq 'auto' -and [TimeZoneInfo]::Local.Id -eq 'China Standard Time')) {
    $primary, $fallback = $fallback, $primary
}
function Get-ReleaseFile([string]$Path, [string]$Destination) {
    try {
        Invoke-WebRequest -UseBasicParsing -MaximumRedirection 5 -Uri "$primary/$Path" -OutFile $Destination
    } catch {
        Invoke-WebRequest -UseBasicParsing -MaximumRedirection 5 -Uri "$fallback/$Path" -OutFile $Destination
    }
}
$releasePlatform = 'windows-amd64'
$minimumAgentVersion = '2.2.12'
$assetName = 'wushang-agent-windows-amd64.zip'
$manifestName = 'wushang-agent-windows-amd64.archive.manifest'

$work = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $archive = Join-Path $work $assetName
    $manifestPath = Join-Path $work $manifestName
    Get-ReleaseFile "latest/download/$manifestName" $manifestPath

    # Authenticate the archive with the pinned release key *before* anything is
    # unpacked or executed. The manifest is 64 raw signature bytes followed by
    # "wushang-archive-v1 <platform> <version> <size> <sha256>".
    $manifestBytes = [IO.File]::ReadAllBytes($manifestPath)
    if ($manifestBytes.Length -le 64 -or $manifestBytes.Length -gt 512) {
        throw '发布签名清单无效'
    }
    $signature = [byte[]]::new(64)
    [Array]::Copy($manifestBytes, 0, $signature, 0, 64)
    $metadata = [byte[]]::new($manifestBytes.Length - 64)
    [Array]::Copy($manifestBytes, 64, $metadata, 0, $metadata.Length)
    $publicKey = Get-Ed25519PublicKey $releasePublicKeyPem
    if (-not (Test-Ed25519Signature -PublicKey $publicKey -Message $metadata -Signature $signature)) {
        throw '发布签名校验失败，拒绝安装'
    }
    $fields = ([Text.Encoding]::ASCII.GetString($metadata)).TrimEnd("`r", "`n") -split '\s+'
    if ($fields.Count -ne 5) { throw '发布签名清单格式错误' }
    if ($fields[0] -ne 'wushang-archive-v1') { throw '发布签名清单类型不符' }
    if ($fields[1] -ne $releasePlatform) { throw '发布签名清单属于其它平台' }
    if (-not (Test-SecurityVersion $fields[2] $minimumAgentVersion)) {
        throw "Agent security update required: signed release below $minimumAgentVersion"
    }
    if ($fields[3] -notmatch '^\d+$') { throw '安装包大小格式错误' }
    if ($fields[4] -notmatch '^[0-9a-f]{64}$') { throw '安装包校验值格式错误' }
    Get-ReleaseFile "download/windows-v$($fields[2])/$assetName" $archive
    if ((Get-Item -LiteralPath $archive).Length -ne [int64]$fields[3]) {
        throw '安装包大小与签名清单不一致'
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $fields[4]) {
        throw '安装包校验值与签名清单不一致'
    }

    # Reject archives that could write outside the extraction directory or exceed
    # the unpacked size budget, before a single entry is extracted.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $total = [int64]0
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            if ($name.StartsWith('/') -or $name.Contains('\') -or $name.Contains(':') -or
                $name -match '(^|/)\.\.(/|$)' -or $name -match '[\x00-\x1f]') {
                throw "安装包包含不安全路径：$name"
            }
            if ($name.Contains('/') -and -not $name.EndsWith('/')) {
                throw "安装包包含嵌套路径：$name"
            }
            $total += $entry.Length
            if ($total -gt 536870912) { throw '安装包解压后过大' }
        }
    } finally {
        $zip.Dispose()
    }

    $packageDir = Join-Path $work 'package'
    Expand-Archive -LiteralPath $archive -DestinationPath $packageDir
    $packageExe = Join-Path $packageDir 'wushang-agent.exe'
    $sumLine = Get-Content (Join-Path $packageDir 'SHA256SUMS') |
        Where-Object { $_ -match 'wushang-agent\.exe$' } |
        Select-Object -First 1
    if (-not $sumLine -or ($sumLine -split '\s+')[0] -ne (Get-FileHash $packageExe -Algorithm SHA256).Hash) {
        throw '安装包校验失败'
    }
    $root = Join-Path $env:ProgramFiles 'WushangAgent'
    if (Get-Service 'WushangAgent' -ErrorAction SilentlyContinue) {
        throw '请先卸载旧版服务'
    }
    if (-not (Test-Path $root)) {
        New-Item -ItemType Directory -Path $root | Out-Null
    }
    if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw '安装目录无效'
    }
    icacls.exe $root /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE) {
        throw '无法限制安装目录权限'
    }
    $config = Join-Path $root 'config.toml'
    if (-not (Test-Path $config)) {
        [IO.File]::WriteAllLines($config, [string[]]@(
            "host = '$panelHost'",
            "port = $panelPort",
            'management = false',
            'processes = []',
            'services = []',
            'interfaces = []',
            'disks = []',
            'private_targets = []'
        ), [Text.Encoding]::ASCII)
    }
    $token = Join-Path $root 'device.token'
    if (-not (Test-Path $token)) {
        # A PowerShell profile may add a BOM or UTF-16 NULs to native stdin.
        $OutputEncoding = [Text.Encoding]::ASCII
        $PairingCode | & $packageExe pair $config
        if ($LASTEXITCODE) {
            throw '配对失败'
        }
    }
    & (Join-Path $packageDir 'install.ps1')
    Write-Host "Wushang Agent installed and paired with $PanelUrl"
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
