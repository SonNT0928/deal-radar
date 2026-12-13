param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectId,

  [string]$Region = "asia-southeast1",
  [string]$ServiceName = "dealradar-backend",
  [string]$CronSecret = "",
  [string]$DefaultAlertEmail = ""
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
  Write-Error "Chưa cài Google Cloud CLI (gcloud). Tải tại: https://cloud.google.com/sdk/docs/install"
  exit 1
}

if ([string]::IsNullOrWhiteSpace($CronSecret)) {
  $bytes = New-Object byte[] 24
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $CronSecret = [Convert]::ToBase64String($bytes) -replace '[^a-zA-Z0-9]', ''
  Write-Host "[DealRadar] Đã tạo CRON_SECRET ngẫu nhiên (lưu lại để dùng nếu cần): $CronSecret" -ForegroundColor Yellow
}

$BackendDir = Resolve-Path (Join-Path $PSScriptRoot "..\backend")
Write-Host "[1/4] Chọn project $ProjectId và bật API cần thiết..." -ForegroundColor Cyan
gcloud config set project $ProjectId
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

gcloud services enable run.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$EnvVars = "TIMEZONE=Asia/Ho_Chi_Minh,ENABLE_DEMO_SOURCE=true,DISABLE_INTERNAL_CRON=true,AUTO_SAVE_ENABLED=true,AUTO_SAVE_MIN_SCORE=70,CRON_SECRET=$CronSecret"
if (-not [string]::IsNullOrWhiteSpace($DefaultAlertEmail)) {
  $EnvVars = "$EnvVars,DEFAULT_ALERT_EMAIL=$DefaultAlertEmail"
}

Write-Host "[2/4] Deploy Backend lên Google Cloud Run ($Region - Singapore)..." -ForegroundColor Cyan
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

$ServiceUrl = (gcloud run services describe $ServiceName --region $Region --format "value(status.url)").Trim()
Write-Host "[3/4] Cloud Run URL cố định của bạn: $ServiceUrl" -ForegroundColor Green

Write-Host "[4/4] Tạo lịch quét tự động 24/7 trên Google Cloud Scheduler..." -ForegroundColor Cyan
$ScanUrl = "$ServiceUrl/api/cron/scan"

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

Write-Host ""
Write-Host "HOÀN TẤT! Dán URL này vào tab Cài Đặt trên App điện thoại:" -ForegroundColor Green
Write-Host "  $ServiceUrl" -ForegroundColor White
