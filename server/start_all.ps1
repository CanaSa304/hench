param(
  # 可选：手动指定要写入小程序配置的主机 IP；留空则自动探测本机局域网 IP
  [string]$ServerHost = ''
)

$root = Split-Path -Parent $MyInvocation.MyCommand.Definition

# 启动前自动探测本机局域网 IP 并同步写入小程序配置（config.js / config.json）
$syncScript = Join-Path $root 'sync_host.ps1'
if (Test-Path $syncScript) {
  & $syncScript -ServerHost $ServerHost | Out-Null
} else {
  Write-Host ('WARN: sync_host.ps1 not found at ' + $syncScript)
}

# 服务清单 / 端口全部读取 miniapp/config.json，新增微服务后只需改配置即可
$cfgPath = Join-Path $root '../miniapp/config.json'
$cfg = Get-Content $cfgPath -Encoding UTF8 -Raw | ConvertFrom-Json
$routes = $cfg.backend.routes
$ports = $cfg.backend.ports
# 微服务只监听本机回环，对外统一走网关（5000）/ 运营后台（6013），避免直连内部端口
$internalBind = if ($cfg.backend.internalBindHost) { [string]$cfg.backend.internalBindHost } else { '127.0.0.1' }

# 路由键 -> 服务目录名（历史目录名与路由前缀不一致的两个）
$dirMap = @{ cart = 'shopping cart'; auth = 'authentication' }

$started = 0
foreach ($prop in $routes.PSObject.Properties) {
  $key = $prop.Name
  $dirName = if ($dirMap.ContainsKey($key)) { $dirMap[$key] } else { $key }
  $dir = Join-Path $root $dirName
  if (-not (Test-Path (Join-Path $dir 'app.py'))) {
    Write-Host ("WARN: " + $dirName + " app.py not found, skipped")
    continue
  }
  $port = $ports.$key
  if (-not $port) {
    Write-Host ("WARN: no port configured for " + $key + ", skipped")
    continue
  }
  Start-Process -FilePath python `
    -ArgumentList @("app.py", "--host", $internalBind, "--port", [string]$port) `
    -WorkingDirectory $dir `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $dir 'run.out.log') `
    -RedirectStandardError (Join-Path $dir 'run.err.log')
  Write-Host ("started " + $dirName + " on " + $port)
  $started++
}

# 启动统一网关（按 config.json 的 routes 前缀把请求转发到各微服务）
$gwPort = [int]$cfg.backend.gatewayPort
$gwdir = Join-Path $root 'gateway'
Start-Process -FilePath python `
  -ArgumentList @("app.py", "--host", "0.0.0.0", "--port", [string]$gwPort) `
  -WorkingDirectory $gwdir `
  -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $root 'gateway/run.out.log') `
  -RedirectStandardError (Join-Path $root 'gateway/run.err.log')
Write-Host ("started gateway on " + $gwPort)

# 启动网页运营后台（托管后台单页 + 反向代理 API + 实时 SSE 推送）
$wvPort = [int]$ports.webadmin
$wvdir = Join-Path $root 'webadmin'

# 确保防火墙放行所有对外端口：网关（小程序 + 远程 UUID 查询）、运营后台。
# 网关监听 0.0.0.0，但 Windows 防火墙默认拦截外部入站，远程 PowerShell 请求需要这条规则（幂等）。
foreach ($entry in @(@{ Port = $gwPort; Tag = 'gateway' }, @{ Port = $wvPort; Tag = 'webadmin' })) {
  $openPort = [int]$entry.Port
  $fwName = "HENCH $($entry.Tag) TCP $openPort"
  if (-not (Get-NetFirewallRule -DisplayName $fwName -ErrorAction SilentlyContinue)) {
    try {
      New-NetFirewallRule -DisplayName $fwName -Direction Inbound -Action Allow `
        -Protocol TCP -LocalPort $openPort -Profile Any -ErrorAction Stop | Out-Null
      Write-Host ("opened firewall for TCP " + $openPort)
    } catch {
      Write-Host ("WARN: 未能自动放行 TCP " + $openPort + "（需以管理员身份运行）: " + $_.Exception.Message)
    }
  }
}
Start-Process -FilePath python `
  -ArgumentList @("app.py", "--host", "0.0.0.0", "--port", [string]$wvPort) `
  -WorkingDirectory $wvdir `
  -WindowStyle Hidden `
  -RedirectStandardOutput (Join-Path $root 'webadmin/run.out.log') `
  -RedirectStandardError (Join-Path $root 'webadmin/run.err.log')
Write-Host ("started webadmin on " + $wvPort)

Write-Host ("done: " + $started + " services + gateway + webadmin")
