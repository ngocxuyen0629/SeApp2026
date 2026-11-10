param([ValidateSet('Offline','Live')][string]$Mode='Offline', [switch]$Restart)
$ErrorActionPreference='Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
Set-Location -LiteralPath $root
$envFile = if ($Mode -eq 'Live') { '.env.m6' } else { '.env.m6.example' }
$compose = @('compose','--env-file',$envFile,'-f','compose.m6.yml')
if ($Mode -eq 'Offline') { $compose += @('-f','compose.m6.offline.yml') }
$base='http://127.0.0.1:18081/api'
function Assert($ok, $message) { if (-not $ok) { throw $message } }
function Request($path, $method='GET', $token='', $body=$null) {
    $headers=@{}
    if ($token) { $headers.Authorization="Bearer $token" }
    $args=@{Uri="$base$path";Method=$method;Headers=$headers;TimeoutSec=265;SkipHttpErrorCheck=$true}
    if ($null -ne $body) { $args.ContentType='application/json'; $args.Body=($body | ConvertTo-Json -Depth 10) }
    $r=Invoke-WebRequest @args
    return @{status=[int]$r.StatusCode; json=($r.Content | ConvertFrom-Json)}
}
function SignIn($email) {
    $r=Request '/auth/login' 'POST' '' @{email=$email;password='m6-fixture-password'}
    if ($r.status -ne 200) {
        $r=Request '/auth/register' 'POST' '' @{email=$email;password='m6-fixture-password';displayName='M6 isolated fixture'}
    }
    Assert ($r.status -in @(200,201)) "Fixture auth failed: $($r.status)"
    return $r.json.data.accessToken
}
# Wait for both isolated services after a fresh start; readiness is not an AI retry.
$ready=$false
for ($i=0; $i -lt 30; $i++) {
    try {
        $ai=Invoke-WebRequest 'http://127.0.0.1:18000/health' -TimeoutSec 2
        $backend=Invoke-WebRequest 'http://127.0.0.1:18081/actuator/health' -TimeoutSec 2
        if ($ai.StatusCode -eq 200 -and $backend.StatusCode -eq 200) { $ready=$true; break }
    } catch { }
    Start-Sleep -Seconds 2
}
Assert $ready 'Isolated services did not become ready'
$owner=SignIn 'm6-owner@test.invalid'
$other=SignIn 'm6-other@test.invalid'
Get-Content -Raw scripts/m6/seed.sql | docker @compose exec -T postgres psql -U seapp_m6 -d seapp_m6
Assert ($LASTEXITCODE -eq 0) 'Seed failed'
$project='66000000-0000-0000-0000-000000000001'
$gap=if ($Mode -eq 'Offline') {'66000000-0000-0000-0000-000000000002'} else {'66000000-0000-0000-0000-000000000006'}
$path="/projects/$project/gaps/$gap/verification"
$r=Request $path 'POST'
Assert ($r.status -eq 401) 'Anonymous verify must be 401'
$r=Request $path 'POST' $other
Assert ($r.status -eq 404) 'Foreign verify must be 404'
$r=Request $path 'POST' $owner
Assert ($r.status -eq 200) "Verify failed ($($r.status)): $($r.json.message)"
$first=$r.json.data
Assert ($null -ne $first.insufficientEvidence) 'Missing evidence flag'
$reload=Request $path 'GET' $owner
Assert ($reload.status -eq 200) 'Reload failed'
Assert (($first | ConvertTo-Json -Depth 20 -Compress) -eq ($reload.json.data | ConvertTo-Json -Depth 20 -Compress)) 'POST/GET report mismatch'
$r=Request $path 'GET' $other
Assert ($r.status -eq 404) 'Foreign report must be 404'
if ($Mode -eq 'Offline') {
    Assert ($first.reasoningSummary -eq 'SYNTHETIC OFFLINE FIXTURE') 'Offline mode must identify synthetic output'
    Assert ($first.papers.Count -eq 1) 'Offline paper missing'
    Assert ($null -eq $first.novelty) 'Absent score must remain null'
}
if ($Mode -eq 'Live') {
    Assert ($first.reasoningSummary -ne 'SYNTHETIC OFFLINE FIXTURE') 'Live smoke received an offline fixture'
    Assert (@($first.papers | Where-Object { $_.provider -eq 'synthetic' }).Count -eq 0) 'Synthetic paper in live report'
}
if ($first.directions.Count -gt 0) {
    $direction=$first.directions[0].id
    $selection="/projects/$project/directions/$direction/selection"
    $r=Request $selection 'POST' $other @{selected=$true}
    Assert ($r.status -eq 404) 'Foreign selection must be 404'
    $r=Request $selection 'POST' $owner @{selected=$true}
    Assert ($r.status -eq 200 -and $r.json.data.selection -eq 'SELECTED') 'Select failed'
    $rerun=Request $path 'POST' $owner
    Assert ($rerun.status -eq 200) "Rerun failed ($($rerun.status)): $($rerun.json.message)"
    $reloadedRerun=Request $path 'GET' $owner
    Assert (($rerun.json.data | ConvertTo-Json -Depth 20 -Compress) -eq ($reloadedRerun.json.data | ConvertTo-Json -Depth 20 -Compress)) 'Rerun POST/GET report mismatch'
    $preserved=@($rerun.json.data.directions | Where-Object { $_.id -eq $direction })
    Assert ($preserved.Count -eq 1 -and $preserved[0].selection -eq 'SELECTED') 'Selected direction lost on rerun'
    $r=Request $selection 'POST' $owner @{selected=$false}
    Assert ($r.json.data.selection -eq 'PROPOSED') 'Deselect response incorrect'
}
if ($Restart) {
    $beforeRestart=Request $path 'GET' $owner
    docker @compose restart backend
    Assert ($LASTEXITCODE -eq 0) 'Isolated restart failed'
    $ready=$false
    for ($i=0; $i -lt 30; $i++) {
        Start-Sleep -Seconds 2
        try { $r=Request $path 'GET' $owner; if ($r.status -eq 200) { $ready=$true; break } } catch { }
    }
    Assert $ready 'Report unavailable after restart'
    Assert (($beforeRestart.json.data | ConvertTo-Json -Depth 20 -Compress) -eq ($r.json.data | ConvertTo-Json -Depth 20 -Compress)) 'Report changed after restart'
}
$count = 'SELECT count(*) FROM research_directions WHERE id=''66000000-0000-0000-0000-000000000005'';' | docker @compose exec -T postgres psql -U seapp_m6 -d seapp_m6 -At
Assert ($LASTEXITCODE -eq 0 -and $count.Trim() -eq '1') 'M5 fixture was modified/deleted'
Write-Output "M6 $Mode smoke PASS: auth, ownership, verify, reload, selection, rerun, M5 preservation. Restart=$Restart"
Write-Output "Project=$project Gap=$gap Verdict=$($first.status) Papers=$($first.papers.Count) Insufficient=$($first.insufficientEvidence)"
