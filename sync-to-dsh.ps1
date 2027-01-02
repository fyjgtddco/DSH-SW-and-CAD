# =============================================================================
# sync-to-dsh.ps1 - sync Engineering-Mode CODE changes into the DSH install
# =============================================================================
# WHY: Engineering Mode lives in two places on disk:
#   A) source workspace : <repo>\engineering\            (where edits happen)
#   B) installed copy   : ~/.dsh/.agent-presets/engineering/  and
#                         ~/.dsh/profiles/*/node_modules/dsh-engineering-ui
# DSH actually loads (B). Editing only (A) leaves the host running old code.
# Measured consequence: a stale defense-sign.js means the /defense/sign endpoint
# and the cross-copy workspace reading are both unavailable, so no defense
# credential can be signed (the "fixed but not in effect" Bug-A / Bug-02).
#
# RULES:
#   * Sync CODE / RULES / SKILLS / PROMPTS only. Never overwrite runtime state.
#   * Back up every file that is about to be overwritten (.bak-sync-<stamp>).
#   * Idempotent: safe to run repeatedly.
#
# USAGE: powershell -ExecutionPolicy Bypass -File sync-to-dsh.ps1
#        powershell -ExecutionPolicy Bypass -File sync-to-dsh.ps1 -DryRun
#        powershell -ExecutionPolicy Bypass -File sync-to-dsh.ps1 -Register
#          -Register also declares the plugin in every profile's package.json
#          (dependencies + dsh.profile.bundles). Needed when handing this
#          preset to someone else: a profile that does not declare the plugin
#          will not load the engineering UI at all.
#
# NOTE: keep this file ASCII-only. PowerShell 5.1 reads .ps1 as ANSI unless a
# UTF-8 BOM is present, so non-ASCII literals here would corrupt parsing.
# =============================================================================
param(
    [switch]$DryRun,
    [switch]$Register,
    # [2026-11-18] Copy-only sync cannot express DELETIONS. When the repo drops a
    #   file (e.g. the ten-stage regression tests removed in the seven-stage
    #   switch), the stale copy stays in the install and keeps running against
    #   APIs that no longer exist. -Prune removes install-side files that do not
    #   exist in the repo source tree (runtime state is always protected).
    [switch]$Prune,
    [string[]]$Profile = @('desktop')
)

$ErrorActionPreference = 'Stop'

$Root    = Split-Path -Parent $MyInvocation.MyCommand.Path
$DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$Stamp   = Get-Date -Format 'yyyyMMdd-HHmmss-fff'

# Runtime state: never copy these from the source workspace (session live data).
$RuntimeNames = @(
    'mode_state.json', 'workflow_state.json', 'sw_state.json',
    'platform_status.json', 'artifacts_registry.json', 'TASK_FINISHED.json',
    'connection_state.json', 'design_params.json', 'defense_bypass.json',
    'violations.json', 'guard.json', 'runtime.json',
    'model_chain.json', 'model_chain_pending.json', 'persona.json',
    # 【2026-10-28】这三份也是【运行时/本机数据】，不是代码：
    #   platform_agents.json  插件自动写的平台子代理注册表（每次会话都在变）
    #   part_registry.json    零件台账（本任务数据，覆盖 = 丢数据）
    #   custom_materials.json 用户自己登记的材料（覆盖 = 丢用户数据）
    'platform_agents.json', 'part_registry.json', 'custom_materials.json',
    # -- [换机修复] 本机设置绝不跟着同步 ----------------------------------
    # settings.json 记的是【这台电脑】的交付目录 / SW-CAD-Python 路径，
    # 带着机器指纹。同步到别的电脑毫无意义（会被指纹判为外来而忽略），
    # 还可能误导排障，因此按运行时数据处理。
    'settings.json', 'mem_guard.json',
    'webots_state.json', 'webots_jobs.sqlite3', 'webots_jobs.sqlite3-wal',
    'webots_jobs.sqlite3-shm', 'webots_instance.lock'
)
$RuntimeDirs = @('reports', 'heartbeats', 'load_cases', 'physics_runs', 'seven_stage',
                 'mode_logs', '.defense', '__pycache__', 'output', 'webots_runs',
                 'trace', 'run-log-archive', 'archive', 'sw_monitor_data', 'dsh-sw-and-cad-card', '.ui-preview')

function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }

$script:Stats = @{ copied = 0; skipped = 0; backed = 0; bytes = 0; pruned = 0 }

function Should-Skip([string]$Name) {
    if ($RuntimeNames -contains $Name) { return $true }
    if ($Name -like '*.bak*') { return $true }
    if ($Name -like '*.pyc') { return $true }
    if ($Name -like '*.tmp') { return $true }
    # PID files are live process state, not code. Copying the source workspace's
    # stale pid over the install copy makes sw_monitor look dead (or point at an
    # unrelated process). Seen twice on 2026-11-05: it overwrote a live 37012
    # with an old 27656, so it is excluded here rather than restored by hand.
    if ($Name -like '*.pid') { return $true }
    if ($Name -like '~$*') { return $true }
    # Deliverable/artefact binaries are NOT code: skip them so the install copy
    # stays lean and syncs fast. They are reproduced by modelling, not shipped.
    $lower = $Name.ToLower()
    foreach ($ext in @('.sldprt', '.sldasm', '.slddrw', '.dwg', '.dxf', '.step',
                       '.stp', '.igs', '.stl', '.pdf', '.png', '.jpg', '.jpeg',
                       '.zip', '.7z')) {
        if ($lower.EndsWith($ext)) { return $true }
    }
    return $false
}

function Copy-InstallFile([string]$Source, [string]$Target) {
    # Replace the directory entry. In-place writes would edit pnpm store hardlinks.
    $temp = Join-Path ([System.IO.Path]::GetDirectoryName($Target)) ([System.IO.Path]::GetRandomFileName() + '.tmp')
    try {
        [System.IO.File]::Copy($Source, $temp)
        if ([System.IO.File]::Exists($Target)) {
            [System.IO.File]::Replace($temp, $Target, ($Target + '.bak-sync-' + $Stamp))
            $script:Stats.backed++
        } else {
            [System.IO.File]::Move($temp, $Target)
        }
    } finally {
        if ([System.IO.File]::Exists($temp)) { [System.IO.File]::Delete($temp) }
    }
}

function Copy-Tree([string]$Src, [string]$Dst, [string]$Label, [string]$OnlyFile) {
    if (-not (Test-Path $Src)) { Say ("  [WARN] source missing: " + $Src) 'Yellow'; return }
    if (-not $DryRun -and -not (Test-Path $Dst)) { New-Item -ItemType Directory -Path $Dst -Force | Out-Null }
    $files = if ($OnlyFile) {
        Get-Item -LiteralPath (Join-Path $Src $OnlyFile) -Force
    } else {
        Get-ChildItem -Path $Src -Recurse -File -Force -ErrorAction SilentlyContinue
    }
    $n = 0
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($Src.Length).TrimStart('\')
        $parts = $rel -split '\\'
        $inRuntime = $false
        foreach ($p in $parts) { if ($RuntimeDirs -contains $p -or $p -like '.dsh-card-*') { $inRuntime = $true } }
        if ($inRuntime) { $script:Stats.skipped++; continue }
        if (Should-Skip $f.Name) { $script:Stats.skipped++; continue }
        $target = Join-Path $Dst $rel
        $tdir = Split-Path $target -Parent
        if (-not $DryRun -and -not (Test-Path $tdir)) { New-Item -ItemType Directory -Path $tdir -Force | Out-Null }
        if (Test-Path $target) {
            $same = $false
            try {
                if ((Get-FileHash $f.FullName).Hash -eq (Get-FileHash $target).Hash) { $same = $true }
            } catch { }
            if ($same) { $script:Stats.skipped++; continue }
        }
        if ($DryRun) {
            Say ("    [dry] " + $rel) 'DarkGray'
        } else {
            Copy-InstallFile $f.FullName $target
        }
        $script:Stats.copied++
        $script:Stats.bytes += $f.Length
        $n++
    }
    Say ("  [OK] " + $Label + "  (" + $n + " file(s) synced -> " + $Dst + ")") 'Green'
    if ($Prune -and -not $OnlyFile) { Remove-Orphans $Src $Dst $Label }
}

# Remove files that exist in $Dst but NOT in $Src (i.e. the repo deleted them).
# Guard rails, in this order:
#   * runtime state / .bak / .pid / build artefacts are never touched;
#   * only files inside the runtime dirs list are skipped too;
#   * the file is backed up (.bak-prune-<stamp>) before removal so a wrong prune
#     is one copy away from being undone;
#   * $DryRun only reports.
# Only SOURCE extensions are eligible. Everything else stays, even when the repo
# no longer has it:
#   * .json  is a runtime/config format here (mode2_plan.json, sw_monitor.json,
#     compaction_engine.json, artifacts_registry.*.json, pages_manifest.json ...),
#   * .jsonl/.db/.sqlite3/.token/.log/.txt are live session data,
#   * deliverable binaries are never shipped at all.
# Deleting a stale .json would destroy a running task's state; the reverse
# mistake (leaving a stale .json behind) is harmless because every reader
# validates its schema. So the safe direction is: prune code, never data.
$PruneExts = @('.py', '.js', '.mjs', '.cjs', '.ts', '.md', '.yml', '.yaml',
               '.ps1', '.sh', '.lsp', '.h', '.hpp', '.cpp', '.c')
# Directories that hold live data regardless of file extension.
$PruneProtectedDirs = @('compaction_facts', 'trace', 'sw_monitor', '运行数据',
                        'reports', 'heartbeats', 'physics_runs', 'mode_logs',
                        'seven_stage', '__pycache__', '.git')

function Remove-Orphans([string]$Src, [string]$Dst, [string]$Label) {
    if (-not (Test-Path $Src) -or -not (Test-Path $Dst)) { return }
    $srcSet = @{}
    Get-ChildItem -Path $Src -Recurse -File -Force -ErrorAction SilentlyContinue |
        ForEach-Object { $srcSet[$_.FullName.Substring($Src.Length).TrimStart('\')] = $true }
    $removed = 0
    Get-ChildItem -Path $Dst -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $rel = $_.FullName.Substring($Dst.Length).TrimStart('\')
        if ($srcSet.ContainsKey($rel)) { return }
        # (1) source extensions only
        if ($PruneExts -notcontains $_.Extension.ToLower()) { return }
        # (2) never a runtime / state file, whatever its extension
        if (Should-Skip $_.Name) { return }
        # (3) never inside a data directory
        $parts = $rel -split '\\'
        foreach ($p in $parts) {
            if ($RuntimeDirs -contains $p -or $p -like '.dsh-card-*') { return }
            if ($PruneProtectedDirs -contains $p) { return }
        }
        if ($DryRun) {
            Say ("    [prune-dry] " + $rel) 'DarkGray'
        } else {
            Copy-Item $_.FullName ($_.FullName + '.bak-prune-' + $Stamp) -Force
            Remove-Item $_.FullName -Force
            Say ("    [prune] " + $rel) 'Yellow'
        }
        $script:Stats.pruned++
        $removed++
    }
    if ($removed -gt 0) { Say ("  [OK] " + $Label + "  (" + $removed + " orphan(s) pruned)") 'Yellow' }
}

Say "================================================" Cyan
Say "  Engineering Mode : code sync -> DSH install" Cyan
if ($DryRun) { Say "  *** DRY RUN : showing what would be synced ***" Yellow }
Say "================================================" Cyan
Say ("source workspace : " + $Root)
Say ("DSH_HOME         : " + $DshHome)
Say ""

# Modify only our own dependencies and bundle. Preserve all unrelated profile settings.
function Update-EngineeringProfile([string]$Path, $Package) {
    $ui = 'dsh-engineering-ui'
    $deps = @('dsh-engineering-compaction', 'dsh-engineering-context-isolation', 'dsh-engineering-seven-stage')
    if ($null -eq $Package.dependencies) {
        $Package | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) -Force
    }
    if ($Package.dependencies -isnot [pscustomobject]) { throw "Invalid dependencies in $Path" }
    $changed = $false
    $hasMonorepo = $false
    if ($null -ne $Package.dsh -and $null -ne $Package.dsh.profile -and $null -ne $Package.dsh.profile.bundles) {
        $hasMonorepo = $Package.dsh.profile.bundles -contains 'dsh-sw-and-cad'
    }
    # The published monorepo already exposes the UI through its bundle. Keeping
    # the extracted package as a second dependency creates two plugin rows.
    if ($hasMonorepo -and $Package.dependencies.PSObject.Properties[$ui]) {
        $Package.dependencies.PSObject.Properties.Remove($ui)
        $changed = $true
    }
    $needStandaloneUi = $Register -and -not $hasMonorepo
    if ($needStandaloneUi -and -not $Package.dependencies.PSObject.Properties[$ui]) {
        $Package.dependencies | Add-Member -NotePropertyName $ui -NotePropertyValue ('file:./node_modules/' + $ui)
        $changed = $true
    }
    foreach ($dep in $deps) {
        if (-not $Package.dependencies.PSObject.Properties[$dep]) {
            $Package.dependencies | Add-Member -NotePropertyName $dep -NotePropertyValue ('file:./node_modules/' + $dep)
            $changed = $true
        }
    }
    if ($Register) {
        $section = $Package
        foreach ($key in @('dsh', 'profile')) {
            if ($null -eq $section.$key) {
                $section | Add-Member -NotePropertyName $key -NotePropertyValue ([pscustomobject]@{}) -Force
            }
            $section = $section.$key
            if ($section -isnot [pscustomobject]) { throw "Invalid $key in $Path" }
        }
        if ($null -ne $section.bundles -and $section.bundles -isnot [array]) { throw "Invalid bundles in $Path" }
        # dsh-sw-and-cad is the published monorepo bundle and already contains
        # the UI row plus the engineering preset. Loading the standalone UI
        # bundle beside it registers both rows twice and makes the preset
        # invalid. Normalize old profiles before optionally registering UI.
        $hasMonorepo = $section.bundles -contains 'dsh-sw-and-cad'
        if ($hasMonorepo -and $section.bundles -contains $ui) {
            $section | Add-Member -NotePropertyName bundles -NotePropertyValue @($section.bundles | Where-Object { $_ -ne $ui }) -Force
            $changed = $true
        }
        if ($Register -and -not $hasMonorepo -and $section.bundles -notcontains $ui) {
            $bundles = [System.Collections.ArrayList]@()
            foreach ($item in $section.bundles) { [void]$bundles.Add($item) }
            $i = $bundles.IndexOf('@deepseek-ai/dsh-web-app')
            if ($i -lt 0) { $i = $bundles.Count - 1 }
            $bundles.Insert($i + 1, $ui)
            $section | Add-Member -NotePropertyName bundles -NotePropertyValue $bundles.ToArray() -Force
            $changed = $true
        }
    }
    if (-not $changed) { return }
    if ($DryRun) {
        Say ("  [dry] would update " + $Path) 'DarkGray'
        $script:Stats.copied++
        return
    }
    $json = ConvertTo-Json -InputObject $Package -Depth 100 -WarningAction Stop
    $temp = $Path + '.tmp-' + [guid]::NewGuid()
    [System.IO.File]::WriteAllText($temp, $json, (New-Object System.Text.UTF8Encoding($false)))
    [System.IO.File]::Replace($temp, $Path, ($Path + '.bak-sync-' + $Stamp))
    $script:Stats.backed++
    $script:Stats.copied++
    Say ("  [OK] updated " + $Path) Green
}

# ---- 1. tools/ -> <DSH_HOME>\.agent-presets\engineering\tools --------------
Say "---- 1. tools/ (gates / physics / SW bridge) ----" Yellow
$ToolsSrc = Join-Path $Root 'engineering\tools'
$DataDir  = Join-Path $DshHome '.agent-presets\engineering'
$ToolsDst = Join-Path $DataDir 'tools'
Copy-Tree $ToolsSrc $ToolsDst 'tools'

# ---- 2. skills/ -> <DSH_HOME>\skills --------------------------------------
Say ""
Say "---- 2. skills/ (7 skills) ----" Yellow
$SkillsSrc = Join-Path $Root 'engineering\skills'
$SkillsDst = Join-Path $DshHome 'skills'
Copy-Tree $SkillsSrc $SkillsDst 'skills'

# ---- 3. plugin -> each profile's node_modules -----------------------------
Say ""
Say "---- 3. plugins -> profiles\*\node_modules ----" Yellow
$UiSrc = Join-Path $Root 'engineering\plugins\dsh-engineering-ui'
# [2026-11-08] Engineering-mode compaction engine. preset-engineering.patch.yml's
#   compaction child refers to it by package name 'dsh-engineering-compaction';
#   if that package is missing the row cannot resolve and the WHOLE engineering
#   preset fails to load (symptom: the engineering UI silently vanished).
#   It does NOT go into dsh.profile.bundles: a context may hold only one
#   ctx.compaction, so mounting it at the host layer is duplicate registration.
$CompactSrc = Join-Path $Root 'engineering\plugins\dsh-engineering-compaction'
# [2026-12-22] The guarded compaction package was removed. Its step-memory
#   service (engineeringStepMemory) now lives inside dsh-engineering-context-isolation
#   (lib/step-memory.js + lib/journal.js) and is installed by that package's apply().
$IsolationSrc = Join-Path $Root 'engineering\plugins\dsh-engineering-context-isolation'
# [2026-11-18] Seven-stage analysis plugin (Mode 2's ONLY analysis engine).
#   preset-engineering.patch.yml declares the row 'engineering-seven-stage' by
#   package name; if the package is not in node_modules the row cannot resolve
#   and the WHOLE engineering preset fails to load (engineering mode vanishes).
#   Files only -- never a dsh.profile.bundles entry (same rule as compaction).
$SevenSrc = Join-Path $Root 'engineering\plugins\dsh-engineering-seven-stage'
$ProfilesDir = Join-Path $DshHome 'profiles'
if (-not (Test-Path $UiSrc)) {
    Say ("  [WARN] plugin source missing: " + $UiSrc) 'Yellow'
} elseif (-not (Test-Path $ProfilesDir)) {
    Say ("  [WARN] profiles dir missing: " + $ProfilesDir) 'Yellow'
} else {
    $targets = @()
    if ($Profile.Count -gt 0) {
        foreach ($p in $Profile) { if (Test-Path (Join-Path $ProfilesDir $p)) { $targets += $p } }
    } else {
        Get-ChildItem -Directory -LiteralPath $ProfilesDir -ErrorAction SilentlyContinue |
            ForEach-Object { $targets += $_.Name }
    }
    foreach ($prof in $targets) {
        $nm = Join-Path (Join-Path $ProfilesDir $prof) 'node_modules'
        $dst = Join-Path $nm 'dsh-engineering-ui'
        $pkg = Join-Path (Join-Path $ProfilesDir $prof) 'package.json'
        $obj = $null
        if (Test-Path -LiteralPath $pkg) {
            $obj = [System.IO.File]::ReadAllText($pkg) | ConvertFrom-Json
            if ($obj -isnot [pscustomobject]) { throw "Invalid profile: $pkg" }
        }
        $hasMonorepo = $obj.dsh.profile.bundles -contains 'dsh-sw-and-cad'
        $declared = $obj.dependencies.'dsh-engineering-ui' -or
                    $obj.dsh.profile.bundles -contains 'dsh-engineering-ui'
        # The published monorepo carries the engineering UI and plugins inside
        # dsh-sw-and-cad. Treat that bundle as declared so code changes still
        # sync when no standalone dsh-engineering-ui dependency exists.
        if (-not $declared -and -not $hasMonorepo -and -not (Test-Path $dst) -and -not ($Register -and $obj)) {
            Say ("  [skip] profile '" + $prof + "' does not declare the plugin (use -Register)") 'DarkGray'
            continue
        }
        Say ("  profile: " + $prof) 'Gray'
        if (-not $hasMonorepo) {
            Copy-Tree $UiSrc $dst ('plugin@' + $prof)
        }
        # The CAD bundle is a published monorepo package and can remain in the
        # same profile beside the extracted UI package. Keep its embedded code
        # in lockstep or the stale bundle can overwrite the standalone plugin.
        $embeddedRoot = Join-Path $nm 'dsh-sw-and-cad'
        if (Test-Path $embeddedRoot) {
            Copy-Tree $Root $embeddedRoot ('preset@' + $prof) 'dsh-sw-and-cad.preset-engineering.patch.yml'
            # DSH decides whether a bundle may load from its package.json engines.dsh.
            # Ship the updated manifest too, otherwise the installed copy keeps the
            # stale runtime range while the repository copy already accepts 0.4.x.
            Copy-Tree $Root $embeddedRoot ('manifest@' + $prof) 'package.json'
            Copy-Tree (Join-Path $Root 'engineering') (Join-Path $embeddedRoot 'engineering') ('embedded-engineering@' + $prof)
        }
        # Compaction engine: files only, never a bundle (see $CompactSrc above).
        #   Its only job: make the preset row resolvable by package name.
        if (Test-Path $CompactSrc) {
            Copy-Tree $CompactSrc (Join-Path $nm 'dsh-engineering-compaction') ('compaction@' + $prof)
        }
        # [2026-12-22] context-isolation now also ships lib/step-memory.js + lib/journal.js
        #   (engineeringStepMemory service) - whole package tree is copied below.
        if (Test-Path $IsolationSrc) {
            Copy-Tree $IsolationSrc (Join-Path $nm 'dsh-engineering-context-isolation') ('isolation@' + $prof)
        }
        # [2026-12-10] Expert-card analysis plugin (package name unchanged):
        #   files only, never a bundle. lib/index.js + lib/expert-cards.js MUST
        #   ship with it; steps.json / flow.js were deleted with the old engine.
        if (Test-Path $SevenSrc) {
            Copy-Tree $SevenSrc (Join-Path $nm 'dsh-engineering-seven-stage') ('seven@' + $prof)
        }

        if ($obj) { Update-EngineeringProfile $pkg $obj }
    }
}

# ---- 3.5 docs/ -> <DSH_HOME>\.agent-presets\engineering\docs ------------
# 设计/重构文档也要随代码走，否则安装副本上查不到本次改动的契约。
$DocsSrc = if ($Root) { Join-Path $Root 'engineering\docs' } else { $null }
if ($DocsSrc -and (Test-Path -LiteralPath $DocsSrc)) {
    Say ""
    Say "---- 3.5 docs/ (design notes) ----" 'Yellow'
    Copy-Tree $DocsSrc (Join-Path $DataDir 'docs') 'docs'
}

# ---- 4. preset-layer files at the engineering root -------------------------
Say ""
Say "---- 4. preset layer (agent.cordis.yml / preset.yml / root scripts) ----" Yellow
# Besides the two preset YAMLs, the engineering root also holds code/doc files
# (e.g. install-plugin.ps1) that are part of the preset and must ship too.
# The earlier implementation missed install-plugin.ps1 -- the workspace had it
# but the install copy did not.
# NOTE: keep this file ASCII-only. Windows PowerShell 5.1 reads a BOM-less
#       .ps1 as ANSI, so non-ASCII comments get mangled and can break parsing
#       of the statements that follow (this actually happened: RootFiles
#       silently became empty).
$RootFiles = @('agent.cordis.yml', 'preset.yml', 'install-plugin.ps1', 'README.md')
foreach ($f in $RootFiles) {
    $s = Join-Path $Root ('engineering\' + $f)
    if (-not (Test-Path $s)) { continue }
    if (Should-Skip $f) { $script:Stats.skipped++; continue }
    $d = Join-Path $DataDir $f
    $same = $false
    if (Test-Path $d) {
        try { if ((Get-FileHash $s).Hash -eq (Get-FileHash $d).Hash) { $same = $true } } catch { }
    }
    if ($same) { $script:Stats.skipped++; Say ("  [same] " + $f) 'DarkGray' }
    elseif ($DryRun) {
        Say ("    [dry] " + $f) 'DarkGray'
        $script:Stats.copied++
    }
    else {
        Copy-InstallFile $s $d
        $script:Stats.copied++
        Say ("  [OK] " + $f) 'Green'
    }
}

Say ""
Say "================================================" Cyan
Say ("  done   copied=" + $script:Stats.copied +
     "  skipped=" + $script:Stats.skipped +
     "  backed_up=" + $script:Stats.backed +
     "  pruned=" + $script:Stats.pruned +
     "  (" + [math]::Round($script:Stats.bytes / 1KB, 1) + " KB)") Cyan
Say "================================================" Cyan
if (-not $DryRun -and $script:Stats.copied -gt 0) {
    Say ""
    Say "!! The plugin host half and the .defense trust root are PROCESS-LEVEL." Red
    Say "!! FULLY QUIT and reopen the DSH desktop app to load the new code." Red
    Say "!! Afterwards .agent-presets\engineering\tools\.defense\runtime.json" Red
    Say "!! is generated and /defense/sign becomes available, so the three" Red
    Say "!! defense lines can actually sign credentials." Red
}
