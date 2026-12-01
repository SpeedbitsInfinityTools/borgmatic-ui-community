const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('execa', () => ({
    execa: (command, args) => new Promise((resolve) => {
        require('child_process').execFile(command, args, (error, stdout, stderr) => {
            resolve({ stdout, stderr, exitCode: error ? error.code : 0 });
        });
    }),
}));
jest.mock('../password-manager', () => ({ getRepositoryPassphrase: jest.fn().mockResolvedValue(null) }));

const fakeBorg = { sleep: 0, counter: null };
jest.mock('../borg-version-detector', () => ({
    getBorgCommand: (version, sub) => {
        const out = sub === 'info'
            ? '{"encryption":{"mode":"repokey-blake2"},"cache":{"stats":{"unique_csize":2147483648}}}'
            : '{"archives":[{},{},{}]}';
        return {
            command: 'sh',
            args: ['-c', `echo ${sub} >> "${fakeBorg.counter}"; sleep ${fakeBorg.sleep}; printf '%s' '${out}'`],
        };
    },
}));

const { getLocalRepoStats, classifyLockError, _resetForTests } = require('../local-repo-stats');

describe('classifyLockError', () => {
    const repo = '/host/mnt/nas/repo';

    it('reports a lock on the repository itself', () => {
        expect(classifyLockError(`Failed to create/acquire the lock ${repo}/lock.exclusive (timeout).`, repo))
            .toBe('repository');
    });

    it('reports a lock on borg\'s cache as cache, not as a repository lock', () => {
        expect(classifyLockError('Failed to create/acquire the lock /app/data/borg/cache/abc123/lock.exclusive (timeout).', repo))
            .toBe('cache');
    });

    it('handles the local: prefix on the repository path', () => {
        expect(classifyLockError(`Failed to create/acquire the lock ${repo}/lock.exclusive (timeout).`, `local:${repo}`))
            .toBe('repository');
    });

    it('treats permission errors and unrelated output as no lock', () => {
        expect(classifyLockError(`Failed to create/acquire the lock ${repo}/lock.exclusive: Permission denied`, repo)).toBeNull();
        expect(classifyLockError('Repository does not exist', repo)).toBeNull();
        expect(classifyLockError('', repo)).toBeNull();
    });
});

describe('getLocalRepoStats', () => {
    let dir;
    beforeEach(() => {
        _resetForTests();
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-stats-'));
        fakeBorg.counter = path.join(dir, 'calls');
        fakeBorg.sleep = 0;
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const calls = () => (fs.existsSync(fakeBorg.counter) ? fs.readFileSync(fakeBorg.counter, 'utf8').trim().split('\n') : []);

    it('returns size, archive count and encryption', async () => {
        const stats = await getLocalRepoStats({ path: '/r1' });
        expect(stats).toMatchObject({
            total_size: '2.00 GB', archive_count: 3, encryption: 'repokey-blake2', is_locked: false, stats_pending: false,
        });
    });

    it('shares one borg run between concurrent requests', async () => {
        fakeBorg.sleep = 0.3;
        const [a, b] = await Promise.all([getLocalRepoStats({ path: '/r2' }), getLocalRepoStats({ path: '/r2' })]);
        expect(a.archive_count).toBe(3);
        expect(b.archive_count).toBe(3);
        expect(calls()).toEqual(['info', 'list']);
    });

    it('reports pending past the deadline and keeps the run going for the next request', async () => {
        fakeBorg.sleep = 0.4;
        const first = await getLocalRepoStats({ path: '/r3' }, { waitMs: 50 });
        expect(first).toMatchObject({ stats_pending: true, is_locked: null, archive_count: null });

        const second = await getLocalRepoStats({ path: '/r3' }, { waitMs: 5000 });
        expect(second).toMatchObject({ stats_pending: false, archive_count: 3, total_size: '2.00 GB' });
        expect(calls()).toEqual(['info', 'list']);
    });
});
