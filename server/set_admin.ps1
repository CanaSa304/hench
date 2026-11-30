$uuid = '11e581dc-1140-4ec7-a808-b1975a6b6cee'
$body = @{ uuid = $uuid } | ConvertTo-Json -Compress

# 集中配置：读取 miniapp/config.json（前后端共享，IP / 端口改这里即可）
$cfgPath = Join-Path $PSScriptRoot '..' 'miniapp' 'config.json'
$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
$hostIp = $cfg.backend.internalHost
$port = $cfg.backend.gatewayPort
$prefix = 'manager'
$base = "http://${hostIp}:${port}/${prefix}"

try {
  $r = Invoke-RestMethod -Uri ($base + '/api/admins') -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 5
  Write-Host ("RESULT " + ($r | ConvertTo-Json -Compress))

  # 校验是否已生效
  $c = Invoke-RestMethod -Uri ($base + '/api/admins/check?uuid=' + $uuid) -TimeoutSec 5
  Write-Host ("CHECK " + ($c | ConvertTo-Json -Compress))
} catch {
  Write-Host ("FAIL " + $_.Exception.Message)
}
