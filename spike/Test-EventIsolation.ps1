$ErrorActionPreference = 'Stop'

# This in-memory fixture exercises event attribution without any desktop connection.
$source = 'app-server-fixture'
$a = '11111111-1111-4111-8111-111111111111'
$b = '22222222-2222-4222-8222-222222222222'
$bindings = @{}
$carry = @{}
$compactions = 0

function Set-FixtureBinding($window, $thread, $turn) {
    $generation = 1 + [int]$bindings[$window].Generation
    $bindings[$window] = @{
        Source = $source; Thread = $thread; Turn = $turn; Generation = $generation
        Used = $null; Seen = [Collections.Generic.HashSet[string]]::new()
    }
}

function Receive-FixtureChunk($window, $stream, $generation, $chunk) {
    $key = @($window, $stream, $generation) -join '/'
    $lines = ([string]$carry[$key] + $chunk).Split("`n")
    $carry[$key] = $lines[-1]
    for ($i = 0; $i -lt $lines.Count - 1; $i++) {
        $line = $lines[$i].TrimEnd("`r")
        if (!$line) { continue }
        $event = ConvertFrom-Json -InputObject $line -AsHashtable
        $binding = $bindings[$window]
        $params = $event.params
        if (!$binding.Thread -or $binding.Source -cne $stream -or $binding.Generation -ne $generation -or
            $binding.Thread -cne $params.threadId -or $binding.Turn -cne $params.turnId) { continue }

        if ($event.method -ceq 'thread/tokenUsage/updated' -and $null -ne $params.tokenUsage.last.totalTokens) {
            if ($binding.Seen.Add($line)) { $binding.Used = $params.tokenUsage.last.totalTokens }
        }
        if ($event.method -ceq 'item/completed' -and $params.item.type -ceq 'contextCompaction' -and $params.item.id) {
            if ($binding.Seen.Add('compaction/' + $params.item.id)) { $script:compactions++ }
        }
    }
}

function New-FixtureUsage($thread, $turn, $used) {
    @{ method = 'thread/tokenUsage/updated'; params = @{
        threadId = $thread; turnId = $turn; tokenUsage = @{
            last = @{ totalTokens = $used }; total = @{ totalTokens = 500 }; modelContextWindow = 1000
        }
    } } | ConvertTo-Json -Depth 8 -Compress
}

function Assert-Fixture($ok, $name) { if (!$ok) { throw "Fixture failed: $name" } }

$useA = New-FixtureUsage $a 'turn-a' 31
$useB = New-FixtureUsage $b 'turn-b' 47
Set-FixtureBinding 'W1' $a 'turn-a'
Set-FixtureBinding 'W2' $b 'turn-b'
Receive-FixtureChunk 'W1' $source 1 $useA.Substring(0, 25)
Assert-Fixture ($null -eq $bindings.W1.Used) 'half line'
Receive-FixtureChunk 'W2' $source 1 ($useB + "`n")
Receive-FixtureChunk 'W1' $source 1 ($useA.Substring(25) + "`n")
Assert-Fixture ($bindings.W1.Used -eq 31 -and $bindings.W2.Used -eq 47) 'parallel windows'

$useAReplacement = New-FixtureUsage $a 'turn-a' 39
Receive-FixtureChunk 'W1' $source 1 ($useAReplacement + "`n" + $useA + "`n")
Assert-Fixture ($bindings.W1.Used -eq 39) 'replay'

for ($n = 0; $n -lt 20; $n++) {
    $previous = $bindings.W1.Thread
    $previousGeneration = $bindings.W1.Generation
    if ($previous -eq $a) {
        Set-FixtureBinding 'W1' $b 'turn-b'
        $currentLine = $useB; $previousLine = $useA; $expected = 47
    } else {
        Set-FixtureBinding 'W1' $a 'turn-a'
        $currentLine = $useA; $previousLine = $useB; $expected = 31
    }
    Receive-FixtureChunk 'W1' $source $previousGeneration ($previousLine + "`n" + $currentLine + "`n")
    Receive-FixtureChunk 'W1' 'other-fixture-source' $bindings.W1.Generation ($currentLine + "`n")
    Receive-FixtureChunk 'W1' $source $bindings.W1.Generation ($previousLine + "`n")
    Assert-Fixture ($null -eq $bindings.W1.Used -and $bindings.W2.Used -eq 47) 'stale generation, thread, source'
    Receive-FixtureChunk 'W1' $source $bindings.W1.Generation ($currentLine + "`n")
    Assert-Fixture ($bindings.W1.Used -eq $expected) 'twenty switches'
}

Set-FixtureBinding 'W2' $a 'turn-a'
Receive-FixtureChunk 'W2' $source $bindings.W2.Generation ($useA + "`n")
Assert-Fixture ($bindings.W2.Used -eq 31 -and $bindings.W1.Used -eq 31) 'one thread in two windows'
Set-FixtureBinding 'W1' $a 'turn-new'
Receive-FixtureChunk 'W1' $source $bindings.W1.Generation ($useA + "`n")
Assert-Fixture ($null -eq $bindings.W1.Used) 'late turn'

$compact = @{ method = 'item/completed'; params = @{
    threadId = $a; turnId = 'turn-new'; item = @{ type = 'contextCompaction'; id = 'compaction-fixture' }
} } | ConvertTo-Json -Depth 5 -Compress
Receive-FixtureChunk 'W1' $source $bindings.W1.Generation ($compact + "`n" + $compact + "`n")
Assert-Fixture ($compactions -eq 1) 'compaction item deduplication'

$useNew = New-FixtureUsage $a 'turn-new' 61
Receive-FixtureChunk 'W1' $source $bindings.W1.Generation ($useNew + "`n")
Assert-Fixture ($bindings.W1.Used -eq 61) 'nonempty usage before loss'
Set-FixtureBinding 'W1' $null $null
Assert-Fixture ($null -eq $bindings.W1.Used -and $bindings.W2.Used -eq 31) 'unknown immediately after loss'
$bindings.Remove('W1')
Set-FixtureBinding 'W3' $a 'turn-new'
Receive-FixtureChunk 'W1' $source 1 ($useNew + "`n")
Assert-Fixture ($null -eq $bindings.W3.Used) 'closed window cannot update a replacement'
Receive-FixtureChunk 'W3' $source 1 ($useNew + "`n")
Assert-Fixture ($bindings.W3.Used -eq 61) 'reopened window accepts its own event'

[pscustomobject]@{
    Source = 'fixture-only'
    Cases = @('split JSONL', 'concurrent windows', 'replay', 'late generation/thread/source/turn',
        'twenty switches', 'same thread in two windows', 'compaction deduplication', 'identity lost', 'close and reopen')
    Switches = 20
    CrossAssignments = 0
    DesktopRealtime = $false
}
