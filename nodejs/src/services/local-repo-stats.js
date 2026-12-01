const passwordManager = require('./password-manager');
const { getBorgCommand } = require('./borg-version-detector');

// A first `borg info` after the cache was lost rebuilds it from the
// repository, which takes minutes on large repositories. Killing it at the
// HTTP deadline means it never finishes, so it runs to completion in the
// background and the page picks the result up on a later request.
const INFO_TIMEOUT_MS = 30 * 60 * 1000;
const LIST_TIMEOUT_MS = 10 * 60 * 1000;
const FRESH_MS = 30 * 1000;

const inflight = new Map();
const lastResults = new Map();

const LOCK_PATTERNS = [
    'failed to create/acquire the lock',
    'lock held by',
    'repository is already locked',
    'lockerror',
    'locktimeout',
    'lockfailed',
    'lock.exclusive',
    'another instance is already running',
    'lock timed out',
    'waiting for lock',
    'could not acquire lock',
];

/**
 * Classify a lock failure in borg's stderr.
 *
 * borg also holds an exclusive lock on its local cache of the repository
 * while reading it, so a second concurrent `borg info` fails with the same
 * "Failed to create/acquire the lock" message, naming the cache's lock file
 * instead of the repository's. That is a busy cache, not a repository lock,
 * and breaking the repository lock would not help.
 *
 * @returns {'repository'|'cache'|null}
 */
function classifyLockError(stderr, repoPath) {
    if (!stderr) return null;
    const lower = stderr.toLowerCase();
    if (lower.includes('permission denied') || lower.includes('errno 13') || lower.includes('eacces')) {
        return null;
    }
    if (!LOCK_PATTERNS.some((p) => lower.includes(p))) return null;

    const lockFile = stderr.match(/acquire the lock (\S+?)\.?(?:\s|$)/i)?.[1];
    if (lockFile && repoPath) {
        const repoDir = String(repoPath).replace(/^local:/, '').replace(/\/+$/, '');
        if (!lockFile.startsWith(`${repoDir}/`)) return 'cache';
    }
    return 'repository';
}

function formatBytes(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex++;
    }
    return `${size.toFixed(2)} ${units[unitIndex]}`;
}

async function runStats(repo) {
    const { execa } = require('execa');
    const env = { ...process.env };
    try {
        const passphrase = await passwordManager.getRepositoryPassphrase(repo.path);
        if (passphrase) env.BORG_PASSPHRASE = passphrase;
    } catch (err) {
        console.warn(`⚠️  [Repos] Error getting passphrase for ${repo.path}:`, err.message);
    }

    const borgVersion = repo.borg_version || '1.x';
    const result = {
        encryption: null,
        total_size: null,
        archive_count: null,
        is_locked: false,
        lock_error: null,
        busy: false,
    };

    const handleLock = (stderr) => {
        const kind = classifyLockError(stderr, repo.path);
        if (kind === 'repository') {
            result.is_locked = true;
            result.lock_error = stderr;
            console.warn(`🔒 [Repos] Repository is LOCKED: ${repo.path}`);
        } else if (kind === 'cache') {
            result.busy = true;
            console.log(`⏳ [Repos] borg cache for ${repo.path} is in use by another borg process`);
        }
        return kind !== null;
    };

    const info = getBorgCommand(borgVersion, 'info', {
        repoPath: repo.path,
        extraArgs: ['--json', '--lock-wait=1'],
        remotePath: repo.hetzner_borg_version,
    });
    const started = Date.now();
    const infoResult = await execa(info.command, info.args, { env, timeout: INFO_TIMEOUT_MS, reject: false });
    if (handleLock(infoResult.stderr)) return result;

    if (infoResult.exitCode === 0 && infoResult.stdout?.trim()) {
        try {
            const parsed = JSON.parse(infoResult.stdout);
            result.encryption = parsed.encryption?.mode || null;
            const stats = parsed.cache?.stats;
            const sizeBytes = stats ? (stats.unique_size || stats.unique_csize || 0) : 0;
            if (sizeBytes > 0) result.total_size = formatBytes(sizeBytes);
            console.log(`📊 [Repos] Borg info for ${repo.path} took ${Math.round((Date.now() - started) / 1000)}s, size ${result.total_size}`);
        } catch (err) {
            console.error(`❌ [Repos] Failed to parse borg info JSON for ${repo.path}:`, err.message);
        }
    } else {
        console.warn(`⚠️  [Repos] Borg info failed for ${repo.path} (exit ${infoResult.exitCode}${infoResult.timedOut ? ', timed out' : ''}): ${(infoResult.stderr || '').slice(0, 300)}`);
    }

    const list = getBorgCommand(borgVersion, 'list', {
        repoPath: repo.path,
        extraArgs: ['--json', '--lock-wait=1'],
        remotePath: repo.hetzner_borg_version,
    });
    const listResult = await execa(list.command, list.args, { env, timeout: LIST_TIMEOUT_MS, reject: false });
    if (handleLock(listResult.stderr)) return result;
    if (listResult.exitCode === 0 && listResult.stdout?.trim()) {
        try {
            const parsed = JSON.parse(listResult.stdout);
            if (Array.isArray(parsed.archives)) result.archive_count = parsed.archives.length;
        } catch (err) {
            console.warn(`⚠️  [Repos] Could not parse archive list for ${repo.path}:`, err.message);
        }
    }
    return result;
}

/**
 * Stats for a local repository, shared between concurrent requests.
 *
 * Overlapping page loads reuse the borg run already in progress instead of
 * starting a second one, which would collide with the first on borg's cache
 * lock. When the run takes longer than `waitMs`, the last known stats are
 * returned with `stats_pending: true` and the run continues.
 */
async function getLocalRepoStats(repo, { waitMs = 10000 } = {}) {
    const key = repo.path;
    const last = lastResults.get(key);
    if (last && Date.now() - last.at < FRESH_MS) return { ...last.result, stats_pending: false };

    let run = inflight.get(key);
    if (!run) {
        run = runStats(repo)
            .then((result) => {
                if (!result.busy && !result.is_locked) lastResults.set(key, { result, at: Date.now() });
                return result;
            })
            .catch((err) => {
                console.error(`❌ [Repos] Stats failed for ${repo.path}:`, err.message);
                return null;
            })
            .finally(() => inflight.delete(key));
        inflight.set(key, run);
    }

    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('pending'), waitMs); });
    const outcome = await Promise.race([run, deadline]);
    clearTimeout(timer);

    if (outcome === 'pending') {
        return { ...emptyStats(), ...(last?.result || {}), is_locked: null, stats_pending: true };
    }
    if (!outcome) return { ...emptyStats(), ...(last?.result || {}), stats_pending: false };
    if (outcome.busy) return { ...emptyStats(), ...(last?.result || {}), is_locked: false, stats_pending: false };
    return { ...outcome, stats_pending: false };
}

function emptyStats() {
    return { encryption: null, total_size: null, archive_count: null, is_locked: false, lock_error: null };
}

function _resetForTests() {
    inflight.clear();
    lastResults.clear();
}

module.exports = { getLocalRepoStats, classifyLockError, _resetForTests };
