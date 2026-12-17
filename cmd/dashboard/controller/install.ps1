param(
    [Parameter(Mandatory = $true)][string]$PanelUrl,
    [Parameter(Mandatory = $true)][string]$PairingCode
)

$ErrorActionPreference = 'Stop'
Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process -Force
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
$asset = 'https://cnb.cool/runner_action/wushang-agent/-/releases/latest/download/wushang-agent-windows-amd64.zip'
$work = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $archive = Join-Path $work 'agent.zip'
    Invoke-WebRequest -UseBasicParsing -Uri $asset -OutFile $archive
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
