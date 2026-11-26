$ErrorActionPreference = 'Stop'
$taskRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$verification = Join-Path $taskRoot '.local\verified-v2.json'
if (-not (Test-Path -LiteralPath $verification)) {
    throw '尚未完成新版实站核验。请先运行“首次登录.cmd”和“检查预约.cmd”，核对目标房间后再安装任务。'
}
$proof = Get-Content -Raw -LiteralPath $verification -Encoding UTF8 | ConvertFrom-Json
if ($proof.version -ne 2 -or $proof.scope -ne '理科馆|二层|研习空间(203)|039|037|038|040' -or $proof.binding.area -notmatch '^\d+$') {
    throw '房间核验记录不匹配，请重新运行“检查预约.cmd”。'
}
if ([System.TimeZoneInfo]::Local.BaseUtcOffset.TotalHours -ne 8) {
    throw 'Windows 当前时区不是 UTC+8；请先核对系统时区，防止任务在错误时间启动。'
}
$nodePath = (Get-Command node -ErrorAction Stop).Source
$bookScript = Join-Path $taskRoot 'src\book.mjs'
$action = New-ScheduledTaskAction -Execute $nodePath -Argument ('"{0}" --submit' -f $bookScript) -WorkingDirectory $taskRoot
$trigger = New-ScheduledTaskTrigger -Weekly -WeeksInterval 1 -DaysOfWeek Monday -At '07:55'
# No StartWhenAvailable: missed tasks must not turn into surprise bookings later.
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 10) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName '复旦图书馆座位预约' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host '任务已创建：每周一07:55提前登录并进入203，08:00刷新后按039、037、038、040选座并至多提交一次。'
Write-Host '电脑必须开机、联网、用户已登录且不能休眠。验证码/登录失效仍可能需要你现场处理。'
Write-Host '任务创建不等于预约成功，实际结果见 logs/latest-v2.json。'
