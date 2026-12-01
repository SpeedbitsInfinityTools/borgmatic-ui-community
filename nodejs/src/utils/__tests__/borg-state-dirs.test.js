const os = require('os');
const path = require('path');
const fs = require('fs-extra');

const { ensureBorgStateDirs } = require('../borg-state-dirs');

describe('ensureBorgStateDirs', () => {
    const NAMES = ['BORG_CACHE_DIR', 'BORG_SECURITY_DIR'];
    let dir;
    let saved;

    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'borgstate-'));
        saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
        NAMES.forEach((n) => delete process.env[n]);
    });

    afterEach(async () => {
        NAMES.forEach((n) => {
            if (saved[n] === undefined) delete process.env[n];
            else process.env[n] = saved[n];
        });
        await fs.remove(dir);
    });

    test('points cache and security dirs into the data directory', () => {
        ensureBorgStateDirs(dir);
        expect(process.env.BORG_CACHE_DIR).toBe(path.join(dir, 'borg', 'cache'));
        expect(process.env.BORG_SECURITY_DIR).toBe(path.join(dir, 'borg', 'security'));
        expect(fs.existsSync(process.env.BORG_CACHE_DIR)).toBe(true);
        expect(fs.existsSync(process.env.BORG_SECURITY_DIR)).toBe(true);
    });

    test('keeps explicitly configured locations', () => {
        process.env.BORG_CACHE_DIR = '/custom/cache';
        ensureBorgStateDirs(dir);
        expect(process.env.BORG_CACHE_DIR).toBe('/custom/cache');
        expect(process.env.BORG_SECURITY_DIR).toBe(path.join(dir, 'borg', 'security'));
    });
});
