$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$localDir = Join-Path $root '.local'
New-Item -ItemType Directory -Path $localDir -Force | Out-Null

$username = Read-Host '复旦学工号'
$password = Read-Host '密码（输入时不会显示）' -AsSecureString

@{ username = $username } |
  ConvertTo-Json |
  Set-Content -LiteralPath (Join-Path $localDir 'credentials.json') -Encoding UTF8
$password |
  ConvertFrom-SecureString |
  Set-Content -LiteralPath (Join-Path $localDir 'password.dpapi') -Encoding UTF8

Write-Host '密码已使用 Windows DPAPI 加密；学工号以明文保存在本机。请勿分享 .local 文件夹。'
