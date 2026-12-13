param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectId,

  [string]$Region = "asia-southeast1",
  [string]$ServiceName = "dealradar-backend",
  [string]$CronSecret = "",
  [string]$DefaultAlertEmail = "",
  [string]$BackupUrl = "",
  [switch]$SkipDeploy
)

$ErrorActionPreference = "Stop"

function Test-SchedulerJobExists {
  param([string]$JobName, [string]$Location)
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    & gcloud scheduler jobs describe $JobName --location $Location --quiet 2>$null | Out-Null
    return ($LASTEXITCODE -eq 0)
  } finally {
    $ErrorActionPreference = $prevPref
  }
}

if (-not (Get-Command gcloud -ErrorAction SilentlyContinue)) {
  Write-Host "Chưa cài Google Cloud CLI (gcloud). Chạy 2 lệnh sau trong PowerShell rồi chạy lại script này:" -ForegroundColor Yellow
  Write-Host "  winget install Google.CloudSDK" -ForegroundColor White
  Write-Host "  gcloud auth login" -ForegroundColor White
  exit 1
}

$EnvFile = Join-Path (Join-Path $PSScriptRoot "..\backend") ".env"
if ([string]::IsNullOrWhiteSpace($CronSecret) -and (Test-Path $EnvFile)) {
  $line = Get-Content $EnvFile | Where-Object { $_ -match '^CRON_SECRET=(.+)$' } | Select-Object -First 1
  if ($line -and $line -match '^CRON_SECRET=(.+)$') {
    $CronSecret = $Matches[1].Trim()
  }
}

if ([string]::IsNullOrWhiteSpace($CronSecret)) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $CronSecret = [Convert]::ToBase64String($bytes) -replace '[^a-zA-Z0-9]', ''
  Write-Host "[DealRadar] Đã tạo CRON_SECRET mới." -ForegroundColor Yellow
}

$BackendDir = Resolve-Path (Join-Path $PSScriptRoot "..\backend")
Write-Host "[1/5] Chọn project $ProjectId và bật Cloud Run / Cloud Build / Cloud Scheduler..." -ForegroundColor Cyan
gcloud config set project $ProjectId
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

gcloud services enable run.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$EnvVars = "TIMEZONE=Asia/Ho_Chi_Minh,NODE_ROLE=primary,ENABLE_DEMO_SOURCE=true,DISABLE_INTERNAL_CRON=true,AUTO_SAVE_ENABLED=true,AUTO_SAVE_MIN_SCORE=70,CRON_SECRET=$CronSecret"
if (-not [string]::IsNullOrWhiteSpace($DefaultAlertEmail)) {
  $EnvVars = "$EnvVars,DEFAULT_ALERT_EMAIL=$DefaultAlertEmail"
}
if (-not [string]::IsNullOrWhiteSpace($BackupUrl)) {
  $CleanBackup = $BackupUrl.Trim().TrimEnd('/')
  $EnvVars = "$EnvVars,BACKUP_CLOUD_URL=$CleanBackup"
}

if (-not $SkipDeploy) {
  Write-Host "[2/5] Deploy Cloud #1 (Primary) lên Google Cloud Run ($Region - Singapore)..." -ForegroundColor Cyan
  gcloud run deploy $ServiceName `
    --source "$BackendDir" `
    --region $Region `
    --platform managed `
    --allow-unauthenticated `
    --memory 512Mi `
    --cpu 1 `
    --min-instances 0 `
    --max-instances 2 `
    --set-env-vars "$EnvVars"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host "[2/5] Bỏ qua bước build/deploy Cloud Run (-SkipDeploy)." -ForegroundColor Gray
}

$PrimaryUrl = (gcloud run services describe $ServiceName --region $Region --format "value(status.url)").Trim()
Write-Host "[3/5] Cloud #1 URL cố định: $PrimaryUrl" -ForegroundColor Green

Write-Host "[4/5] Cấu hình Google Cloud Scheduler 24/7..." -ForegroundColor Cyan
$ScanUrl = "$PrimaryUrl/api/cron/scan"

$RegularJob = "$ServiceName-regular-10m"
if (Test-SchedulerJobExists -JobName $RegularJob -Location $Region) {
  gcloud scheduler jobs update http $RegularJob `
    --location $Region `
    --schedule "*/10 * * * *" `
    --time-zone "Asia/Ho_Chi_Minh" `
    --uri $ScanUrl `
    --http-method POST `
    --update-headers "x-cron-secret=$CronSecret"
} else {
  gcloud scheduler jobs create http $RegularJob `
    --location $Region `
    --schedule "*/10 * * * *" `
    --time-zone "Asia/Ho_Chi_Minh" `
    --uri $ScanUrl `
    --http-method POST `
    --headers "x-cron-secret=$CronSecret"
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$FlashJob = "$ServiceName-flash-hours"
if (Test-SchedulerJobExists -JobName $FlashJob -Location $Region) {
  gcloud scheduler jobs update http $FlashJob `
    --location $Region `
    --schedule "55,58 8,11,14,17,19,20,21,23 * * *" `
    --time-zone "Asia/Ho_Chi_Minh" `
    --uri $ScanUrl `
    --http-method POST `
    --update-headers "x-cron-secret=$CronSecret"
} else {
  gcloud scheduler jobs create http $FlashJob `
    --location $Region `
    --schedule "55,58 8,11,14,17,19,20,21,23 * * *" `
    --time-zone "Asia/Ho_Chi_Minh" `
    --uri $ScanUrl `
    --http-method POST `
    --headers "x-cron-secret=$CronSecret"
}
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not [string]::IsNullOrWhiteSpace($BackupUrl)) {
  $CleanBackup = $BackupUrl.Trim().TrimEnd('/')
  Write-Host "[5/5] Kiểm tra Cloud #2 (Backup) và đồng bộ cài đặt Primary -> Backup..." -ForegroundColor Cyan
  try {
    $ping = Invoke-RestMethod -Uri "$CleanBackup/api/ping" -Method Get -TimeoutSec 20
    Write-Host "  Backup Ping OK (role=$($ping.nodeRole))" -ForegroundColor Green
    $syncBody = @{ targetUrl = $CleanBackup } | ConvertTo-Json
    $syncRes = Invoke-RestMethod -Uri "$PrimaryUrl/api/backup/sync-to" -Method Post `
      -Headers @{ "x-cron-secret" = $CronSecret; "Content-Type" = "application/json" } `
      -Body $syncBody -TimeoutSec 20
    Write-Host "  Đồng bộ xong ($($syncRes.syncedFeeds) feeds)." -ForegroundColor Green
  } catch {
    Write-Warning "Chưa đồng bộ được tới Backup ($CleanBackup): $_"
  }
} else {
  Write-Host "[5/5] Bỏ qua đồng bộ Backup vì chưa truyền -BackupUrl (có thể đồng bộ sau qua GitHub Actions)." -ForegroundColor Gray
}

Write-Host ""
Write-Host "=== HOÀN TẤT CẤU HÌNH CLOUD #1 + DỰ PHÒNG #2 ===" -ForegroundColor Green
Write-Host "1) Trong App điện thoại (Tab Cài Đặt):" -ForegroundColor Cyan
Write-Host "   - Cloud #1 (Chính):     $PrimaryUrl"
if (-not [string]::IsNullOrWhiteSpace($BackupUrl)) {
  Write-Host "   - Cloud #2 (Dự phòng):  $($BackupUrl.Trim().TrimEnd('/'))"
}
Write-Host "2) Trong GitHub Repo -> Settings -> Secrets -> Actions (để bật Failover tự động):" -ForegroundColor Cyan
Write-Host "   - DEALRADAR_PRIMARY_URL = $PrimaryUrl"
Write-Host "   - DEALRADAR_BACKUP_URL  = <URL Render của bạn>"
Write-Host "   - DEALRADAR_CRON_SECRET = <giá trị CRON_SECRET bạn đã dùng>"
