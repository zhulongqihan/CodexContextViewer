#Requires -Version 7.0

function New-ViewerRolloutFixture([string]$Attempt, [switch]$Dashboard) {
    $store = if ($Dashboard) { 'synthetic-dashboard-store' } else { 'synthetic-store' }
    $root = [IO.Path]::GetFullPath((Join-Path $Attempt $store))
    if (!$root.StartsWith($ccvRunRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Synthetic rollouts must stay under the Viewer run root.'
    }
    Assert-ViewerDevPath $root
    if (Test-Path -LiteralPath $root) { throw 'The synthetic rollout fixture already exists.' }
    $ids = @('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')
    $now = [DateTime]::UtcNow.AddSeconds(-2)
    if ($Dashboard) {
        $ids = @(1..29 | ForEach-Object { '44444444-4444-4444-8444-{0:D12}' -f $_ })
        $now = [DateTime]::UtcNow.Date
    }
    for ($index = 0; $index -lt $ids.Count; $index++) {
        $when = $now
        if ($Dashboard) {
            $age = switch ($index) { {$_ -lt 23} { 0; break } 23 { 6 } 24 { 7 } 25 { 29 } 26 { 30 } default { 42 } }
            $when = $now.AddDays(-$age)
        }
        $sessions = Join-Path $root ('sessions/' + $when.ToString('yyyy/MM/dd'))
        [IO.Directory]::CreateDirectory($sessions) | Out-Null
        $id = $ids[$index]
        $turn = "synthetic-turn-$index"
        $stamp = $when.ToString('o')
        $usage = @{ input_tokens=3000; cached_input_tokens=500; output_tokens=400; total_tokens=3400 }
        $metadata = @{ id=$id; originator='Codex Desktop'; source='vscode' }
        if ($Dashboard) {
            $metadata.cwd = "F:\synthetic-private-parent\Fixture project $index"
            $metadata.account_scoped = $true
            $metadata.creator_account_id = 'synthetic-account-only'
        }
        $lines = @(
            @{ type='session_meta'; timestamp=$stamp; payload=$metadata }
            @{ type='turn_context'; timestamp=$stamp; payload=@{ turn_id=$turn; model='gpt-6.2-sol' } }
            @{ type='event_msg'; timestamp=$stamp; payload=@{ type='task_started'; turn_id=$turn } }
            @{ type='response_item'; timestamp=$stamp; payload=@{ type='message'; role='user'; content=@(@{ type='input_text'; text="Synthetic input for Viewer rollout fixture $index." }) } }
            @{ type='response_item'; timestamp=$when.AddSeconds(1).ToString('o'); payload=@{ type='message'; role='assistant'; content=@(@{ type='output_text'; text="Synthetic reply for Viewer rollout fixture $index." }) } }
            @{ type='event_msg'; timestamp=$when.AddSeconds(1).ToString('o'); payload=@{ type='token_count'; info=@{
                last_token_usage=$usage
                total_token_usage=$usage
                model_context_window=16384
            } } }
            @{ type='token_usage_record'; timestamp=$when.AddSeconds(1).ToString('o'); payload=@{ thread_id=$id; turn_id=$turn; response_id="synthetic-response-$index"; usage=$usage } }
            @{ type='event_msg'; timestamp=$when.AddSeconds(2).ToString('o'); payload=@{ type='task_complete'; turn_id=$turn; duration_ms=2000 } }
        ) | ForEach-Object { $_ | ConvertTo-Json -Depth 12 -Compress }
        $file = Join-Path $sessions ('rollout-' + $when.ToString('yyyy-MM-ddTHH-mm-ss') + '-' + $id + '.jsonl')
        [IO.File]::WriteAllLines($file,[string[]]$lines,[Text.UTF8Encoding]::new($false))
    }
    @{ Root=$root; References=@($ids | ForEach-Object { "codex://threads/$_" }) }
}
