#Requires -Version 7.0

function New-ViewerRolloutFixture([string]$Attempt) {
    $root = [IO.Path]::GetFullPath((Join-Path $Attempt 'synthetic-store'))
    if (!$root.StartsWith($ccvRunRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Synthetic rollouts must stay under the Viewer run root.'
    }
    Assert-ViewerDevPath $root
    if (Test-Path -LiteralPath $root) { throw 'The synthetic rollout fixture already exists.' }
    $now = [DateTime]::UtcNow.AddSeconds(-2)
    $sessions = Join-Path $root ('sessions/' + $now.ToString('yyyy/MM/dd'))
    [IO.Directory]::CreateDirectory($sessions) | Out-Null
    $ids = @('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222')
    for ($index = 0; $index -lt $ids.Count; $index++) {
        $id = $ids[$index]
        $turn = "synthetic-turn-$index"
        $stamp = $now.ToString('o')
        $usage = @{ input_tokens=3000; cached_input_tokens=500; output_tokens=400; total_tokens=3400 }
        $lines = @(
            @{ type='session_meta'; timestamp=$stamp; payload=@{ id=$id; originator='Codex Desktop'; source='vscode' } }
            @{ type='turn_context'; timestamp=$stamp; payload=@{ turn_id=$turn; model='gpt-6.2-sol' } }
            @{ type='event_msg'; timestamp=$stamp; payload=@{ type='task_started'; turn_id=$turn } }
            @{ type='response_item'; timestamp=$stamp; payload=@{ type='message'; role='user'; content=@(@{ type='input_text'; text="Synthetic input for Viewer rollout fixture $index." }) } }
            @{ type='response_item'; timestamp=$now.AddSeconds(1).ToString('o'); payload=@{ type='message'; role='assistant'; content=@(@{ type='output_text'; text="Synthetic reply for Viewer rollout fixture $index." }) } }
            @{ type='event_msg'; timestamp=$now.AddSeconds(1).ToString('o'); payload=@{ type='token_count'; info=@{
                last_token_usage=$usage
                total_token_usage=$usage
                model_context_window=16384
            } } }
            @{ type='token_usage_record'; timestamp=$now.AddSeconds(1).ToString('o'); payload=@{ thread_id=$id; turn_id=$turn; response_id="synthetic-response-$index"; usage=$usage } }
            @{ type='event_msg'; timestamp=$now.AddSeconds(2).ToString('o'); payload=@{ type='task_complete'; turn_id=$turn; duration_ms=2000 } }
        ) | ForEach-Object { $_ | ConvertTo-Json -Depth 12 -Compress }
        $file = Join-Path $sessions ('rollout-' + $now.ToString('yyyy-MM-ddTHH-mm-ss') + '-' + $id + '.jsonl')
        [IO.File]::WriteAllLines($file,[string[]]$lines,[Text.UTF8Encoding]::new($false))
    }
    @{ Root=$root; References=@($ids | ForEach-Object { "codex://threads/$_" }) }
}
