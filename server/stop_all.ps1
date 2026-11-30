# 停止所有微服务 / 网关 / 网页后台。
# 端口清单直接读取 miniapp/config.json，新增服务后无需再手改本脚本。
$root = Split-Path -Parent $MyInvocation.MyCommand.Definition
$cfgPath = Join-Path $root '../miniapp/config.json'

$ports = @()
if (Test-Path $cfgPath) {
  $cfg = Get-Content $cfgPath -Encoding UTF8 -Raw | ConvertFrom-Json
  $ports += [int]$cfg.backend.gatewayPort
  $cfg.backend.ports.PSObject.Properties | ForEach-Object { $ports += [int]$_.Value }
} else {
  Write-Host 'WARN: miniapp/config.json not found, fallback to default ports'
  $ports = @(5000, 5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008, 5009, 5010, 5011, 5012, 5014, 5015, 5016, 5017, 5018, 5019, 5020, 5021, 6013)
}
$ports = $ports | Sort-Object -Unique

$conns = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $ports -contains $_.LocalPort }
$pids = @($conns | ForEach-Object { $_.OwningProcess } | Sort-Object -Unique)
if ($pids.Count -gt 0) {
  $pids | ForEach-Object {
    Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
    Write-Host ("killed pid " + $_)
  }
} else {
  Write-Host "no running service found on configured ports"
}
