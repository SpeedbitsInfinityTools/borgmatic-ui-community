const path = require('path');
const fs = require('fs-extra');

/**
 * Keep borg's cache and security state in the data directory.
 *
 * Borg defaults to ~/.cache/borg and ~/.config/borg/security, which live in
 * the container's writable layer and vanish on every update. Without the
 * cache, borg has to rebuild it from the repository before `borg info` or the
 * first backup can proceed — minutes for large repositories on a NAS, so the
 * Repositories page hit its timeout on every load and the rebuild never
 * finished. The keys directory is left alone on purpose.
 *
 * @param {string} dataDir
 */
function ensureBorgStateDirs(dataDir) {
    const dirs = {
        BORG_CACHE_DIR: path.join(dataDir, 'borg', 'cache'),
        BORG_SECURITY_DIR: path.join(dataDir, 'borg', 'security'),
    };
    for (const [name, dir] of Object.entries(dirs)) {
        if (process.env[name]) continue;
        try {
            fs.ensureDirSync(dir, { mode: 0o700 });
            process.env[name] = dir;
        } catch (error) {
            console.warn(`⚠️  Could not create ${dir} (${error.message}); ${name} stays at borg's default`);
        }
    }
}

module.exports = { ensureBorgStateDirs };
