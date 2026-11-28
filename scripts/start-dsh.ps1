param(
  [ValidateRange(1, 65535)][int]$CoursePort = 3000,
  [ValidateRange(1, 65535)][int]$DshPort = 8765,
  [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe).Source
$pnpm = (Get-Command pnpm.cmd).Source
$dsh = '@deepseek-ai/dsh@0.2.2-rc.5'
$adapter = '@zaimokuza/dsh-acp-adapter@0.2.2-rc.5.2'
$dshHome = Join-Path $project '.dsh-course'
$workspace = Join-Path $dshHome 'workspace'
$patch = Join-Path $dshHome 'course.patch.json'
$agent = Join-Path $project 'dsh-agent.js'
$courseUrl = "http://127.0.0.1:$CoursePort"

if ($CoursePort -eq $DshPort) { throw 'The course and DSH ports must be different.' }
New-Item -ItemType Directory -Force -Path $workspace | Out-Null
$originalDshHome = $env:DSH_HOME
$originalPort = $env:PORT
$telitKey = $env:TELIT_API_KEY
$env:DSH_HOME = $dshHome
Remove-Item Env:TELIT_API_KEY -ErrorAction SilentlyContinue

$adapterDirectory = Join-Path $dshHome 'profiles/web/node_modules/@zaimokuza/dsh-acp-adapter'
Push-Location -LiteralPath $workspace
try {
  if (!(Test-Path -LiteralPath $adapterDirectory)) {
    & $pnpm dlx $dsh plugin --profile web add $adapter
    if ($LASTEXITCODE -ne 0) { throw 'DSH ACP adapter installation failed.' }
  }

  $settings = @(
    @{
      id = 'dsh-acp-adapter'
      config = @{
        agents = @{
          statistics = @{ name = 'Statistics course'; command = $node; args = @($agent, $courseUrl) }
        }
        toolApprovalDefault = 'ask'
      }
    },
    @{ id = 'agent-preset-registry'; config = @{ default = 'acp-adapter' }; disabled = $false },
    @{ id = 'agent-default-model'; config = @{ provider = 'acp-statistics'; model = 'dsh-acp:current-config' } },
    @{ id = 'preset-acp-adapter'; config = @{ id = 'acp-adapter'; name = 'Statistics course'; order = 5; plugins = @() } },
    @{ id = 'session-log-deepseek'; disabled = $true },
    @{ id = 'session-title-llm'; disabled = $true }
  )
  ConvertTo-Json -InputObject $settings -Depth 12 | Set-Content -LiteralPath $patch -Encoding utf8

  $env:PORT = [string]$CoursePort
  $env:TELIT_API_KEY = $telitKey
  $courseServer = Start-Process -FilePath $node -ArgumentList @('--env-file-if-exists=.env', 'server.js') -WorkingDirectory $project -WindowStyle Hidden -PassThru
  Remove-Item Env:TELIT_API_KEY -ErrorAction SilentlyContinue
  try {
    $ready = $false
    for ($attempt = 0; $attempt -lt 20; $attempt++) {
      if ($courseServer.HasExited) { throw 'The course server exited during startup.' }
      try {
        $state = Invoke-RestMethod "$courseUrl/api/state" -TimeoutSec 1
        if ($state.course.id -eq 'statistics') { $ready = $true; break }
      } catch {}
      Start-Sleep -Milliseconds 200
    }
    if (!$ready) { throw 'The course server did not start.' }
    if ($state.modelMode -ne 'telit') { throw 'Set TELIT_API_KEY in the environment or the project .env file.' }

    Write-Host "Course administration: $courseUrl"
    Write-Host "Choose this DSH workspace: $workspace"
    $webArgs = @('--profile', 'web', '--patch', $patch, '--port', [string]$DshPort)
    if ($NoOpen) { $webArgs += '--no-open' }
    & $pnpm dlx $dsh @webArgs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    if (!$courseServer.HasExited) { Stop-Process -Id $courseServer.Id }
  }
} finally {
  Pop-Location
  $env:TELIT_API_KEY = $telitKey
  $env:DSH_HOME = $originalDshHome
  $env:PORT = $originalPort
}
