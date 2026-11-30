<#
远程查询当前账号的 UUID（在用户设备的 PowerShell 中运行，无需安装任何依赖）。

用法（把 192.168.10.85 换成服务器 IP，默认端口 5000）：
  # 账号 + 密码（省略 -Password 时会安全地交互式输入，密码不留在命令行历史里）
  .\get_uuid.ps1 -ServerHost 192.168.10.85 -Username 我的账号
  # 用小程序登录后保存的 token
  .\get_uuid.ps1 -ServerHost 192.168.10.85 -Token tk_xxxxxxxx
  # 直接把 UUID 复制进剪贴板
  .\get_uuid.ps1 -ServerHost 192.168.10.85 -Token tk_xxxxxxxx | clip
  # 查看完整 JSON 响应
  .\get_uuid.ps1 -ServerHost 192.168.10.85 -Token tk_xxxxxxxx -Json

服务器地址优先级：-ServerHost/-Port 参数 > 环境变量 HENCH_SERVER_HOST /
HENCH_SERVER_PORT > 同仓库 miniapp/config.json > 默认端口 5000。
单独拷贝本脚本到用户设备时必须传 -ServerHost（或设置环境变量）。

等价的一行命令（无需拷贝脚本，直接在用户设备的 PowerShell 粘贴执行）：
  (irm 'http://192.168.10.85:5000/uuid' -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes('{"username":"账号","password":"密码"}'))).data.uuid
  irm 'http://192.168.10.85:5000/uuid?token=tk_xxxxxxxx&format=text'

注意：UUID 只是账号标识，不是登录凭证；本脚本不会签发或轮换 token。
#>
param(
  [string]$ServerHost = '',
  [int]$Port = 0,
  [string]$Username = '',
  [string]$Password = '',
  [string]$Token = '',
  [switch]$Json
)

$ErrorActionPreference = 'Stop'

function Write-Fail([string]$Message) {
  [Console]::Error.WriteLine('FAIL: ' + $Message)
  exit 1
}

# ---------- 解析服务器地址 ----------
# Windows PowerShell 5.1 的 Join-Path 不接受多段子路径，用 Path.Combine 保证兼容
$cfgPath = [IO.Path]::Combine($PSScriptRoot, '..', 'miniapp', 'config.json')
$cfg = $null
if (Test-Path $cfgPath) {
  $cfg = Get-Content $cfgPath -Encoding UTF8 -Raw | ConvertFrom-Json
}
if (-not $ServerHost) { $ServerHost = $env:HENCH_SERVER_HOST }
if (-not $ServerHost -and $cfg) { $ServerHost = [string]$cfg.frontend.serverHost }
if (-not $ServerHost) {
  Write-Fail '请指定服务器地址：-ServerHost 192.168.x.x（或设置环境变量 HENCH_SERVER_HOST）'
}
$ServerHost = $ServerHost.Trim() -replace '^https?://', ''
$ServerHost = $ServerHost.TrimEnd('/')
if ($ServerHost -match '^(.+?):(\d+)$') {
  $parsedPort = [int]$Matches[2]
  $ServerHost = $Matches[1]
  if (-not $Port) { $Port = $parsedPort }
}
if ($env:HENCH_SERVER_PORT -and -not $Port) { $Port = [int]$env:HENCH_SERVER_PORT }
if (-not $Port -and $cfg) { $Port = [int]$cfg.backend.gatewayPort }
if (-not $Port) { $Port = 5000 }

$baseUri = "http://${ServerHost}:${Port}/uuid"

# ---------- 组装请求 ----------
$method = 'Get'
$uri = $baseUri
$bodyBytes = $null

if ($Token) {
  $uri = $baseUri + '?token=' + [uri]::EscapeDataString($Token)
  if (-not $Json) { $uri += '&format=text' }
} else {
  if (-not $Username) { Write-Fail '请提供 -Token，或 -Username 加 -Password（账号密码）' }
  if (-not $Password) {
    $secure = Read-Host '请输入账号密码' -AsSecureString
    $Password = (New-Object System.Net.NetworkCredential('', $secure)).Password
  }
  if (-not $Password) { Write-Fail '密码不能为空' }
  $method = 'Post'
  if (-not $Json) { $uri += '?format=text' }
  # 显式按 UTF-8 编码，避免 Windows PowerShell 5.1 用系统 ANSI 编码导致中文账号乱码
  $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes(
    (@{ username = $Username; password = $Password } | ConvertTo-Json -Compress)
  )
}

# ---------- 发起远程请求 ----------
try {
  $params = @{ Uri = $uri; Method = $method; TimeoutSec = 10 }
  if ($bodyBytes) {
    $params.ContentType = 'application/json; charset=utf-8'
    $params.Body = $bodyBytes
  }
  $result = Invoke-RestMethod @params
} catch {
  $detail = ''
  try {
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
      $parsed = $_.ErrorDetails.Message | ConvertFrom-Json
      if ($parsed.message) { $detail = [string]$parsed.message }
    }
  } catch { }
  if (-not $detail) { $detail = $_.Exception.Message }
  Write-Fail ('请求 ' + $baseUri + ' 失败：' + $detail)
}

# ---------- 输出结果：默认只输出 UUID 纯文本，便于 | clip 或脚本取值 ----------
if ($Json) {
  if ($null -eq $result) { Write-Fail '服务器未返回数据' }
  if ($result.PSObject.Properties.Name -contains 'code' -and $result.code -ne 0) {
    Write-Fail ('获取 UUID 失败：' + $result.message)
  }
  $result | ConvertTo-Json -Depth 6
} else {
  $uuid = ([string]$result).Trim()
  if (-not $uuid) { Write-Fail '服务器未返回 UUID' }
  $uuid
}
