param(
  # 可选：手动指定要写入小程序配置的主机 IP；留空则自动探测本机局域网 IP
  [string]$ServerHost = ''
)

$serverRoot = Split-Path -Parent $MyInvocation.MyCommand.Definition
$projRoot = Split-Path -Parent $serverRoot

# 自动探测本机局域网 IPv4（优先默认路由所在网卡，跳过回环 / 169.254 链路本地地址）
function Get-LanIPv4 {
  $candidates = @()
  try {
    $routes = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue |
      Sort-Object RouteMetric, InterfaceMetric
    foreach ($r in $routes) {
      $ips = Get-NetIPAddress -InterfaceIndex $r.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }
      foreach ($ip in $ips) { $candidates += $ip.IPAddress }
    }
  } catch {}
  if (-not $candidates) {
    $candidates = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
      ForEach-Object { $_.IPAddress })
  }
  return ($candidates | Select-Object -First 1)
}

# 把主机 IP 写入小程序配置（config.js / config.json），保持两处同步
function Sync-ServerHost([string]$ip) {
  if (-not $ip) { Write-Host 'WARN: no LAN IPv4 detected, skip syncing'; return }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)

  $jsPath = Join-Path $projRoot 'miniapp/config.js'
  if (Test-Path $jsPath) {
    $js = [System.IO.File]::ReadAllText($jsPath, $utf8NoBom)
    $js = [regex]::Replace($js, "serverHost:\s*'[^']*'", "serverHost: '$ip'")
    [System.IO.File]::WriteAllText($jsPath, $js, $utf8NoBom)
  }

  $jsonPath = Join-Path $projRoot 'miniapp/config.json'
  if (Test-Path $jsonPath) {
    $json = [System.IO.File]::ReadAllText($jsonPath, $utf8NoBom)
    $json = [regex]::Replace($json, '"serverHost"\s*:\s*"[^"]*"', "`"serverHost`": `"$ip`"")
    [System.IO.File]::WriteAllText($jsonPath, $json, $utf8NoBom)
  }
  Write-Host ("synced serverHost -> " + $ip)
}

$ip = if ($ServerHost) { $ServerHost } else { Get-LanIPv4 }
Sync-ServerHost $ip
# 仅输出 IP，便于调用方捕获
Write-Output $ip
