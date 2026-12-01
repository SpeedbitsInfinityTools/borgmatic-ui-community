const os = require('os');
const path = require('path');
const fs = require('fs-extra');

const { ensureBorgHostId } = require('../borg-host-id');

describe('ensureBorgHostId', () => {
    let dir;
    let saved;

    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'borghostid-'));
        saved = process.env.BORG_HOST_ID;
        delete process.env.BORG_HOST_ID;
    });

    afterEach(async () => {
        if (saved === undefined) delete process.env.BORG_HOST_ID;
        else process.env.BORG_HOST_ID = saved;
        await fs.remove(dir);
    });

    test('generates, persists and exports an id', () => {
        const id = ensureBorgHostId(dir);
        expect(id).toMatch(/^borgmatic-ui-[0-9a-f]{16}$/);
        expect(process.env.BORG_HOST_ID).toBe(id);
        expect(fs.readFileSync(path.join(dir, '.borg_host_id'), 'utf8').trim()).toBe(id);
    });

    test('reuses the persisted id across restarts', () => {
        const first = ensureBorgHostId(dir);
        delete process.env.BORG_HOST_ID;
        expect(ensureBorgHostId(dir)).toBe(first);
    });

    test('respects an explicitly configured BORG_HOST_ID', () => {
        process.env.BORG_HOST_ID = 'set-by-admin';
        expect(ensureBorgHostId(dir)).toBe('set-by-admin');
        expect(fs.existsSync(path.join(dir, '.borg_host_id'))).toBe(false);
    });
});
