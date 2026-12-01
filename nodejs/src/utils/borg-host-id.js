const crypto = require('crypto');
const path = require('path');
const fs = require('fs-extra');

/**
 * Give borg an identity that survives container re-creation.
 *
 * Borg stamps every repository lock with "<host id>.<pid>" and only clears a
 * lock left by a dead process when the host id is its own. By default the
 * host id comes from the hostname and MAC address — both change whenever the
 * container is re-created (every update), so a lock left by a backup that was
 * killed or crashed blocks that repository forever. Persisting the id in the
 * data directory lets the next container recognise and clear its own leftovers.
 *
 * @param {string} dataDir
 * @returns {string|null} the host id in effect, or null if none could be set
 */
function ensureBorgHostId(dataDir) {
    if (process.env.BORG_HOST_ID) return process.env.BORG_HOST_ID;

    const idFile = path.join(dataDir, '.borg_host_id');
    try {
        let id = fs.existsSync(idFile) ? fs.readFileSync(idFile, 'utf8').trim() : '';
        if (!id) {
            id = `borgmatic-ui-${crypto.randomBytes(8).toString('hex')}`;
            fs.ensureDirSync(dataDir);
            fs.writeFileSync(idFile, `${id}\n`, { mode: 0o600 });
        }
        process.env.BORG_HOST_ID = id;
        return id;
    } catch (error) {
        console.warn(`⚠️  Could not persist BORG_HOST_ID (${error.message}); stale repository locks will not clear automatically after restarts`);
        return null;
    }
}

module.exports = { ensureBorgHostId };
