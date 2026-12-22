const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {REPO_ROOT, DEFAULT_PREAMBLE_START, makeTempDir, writeTree, parseExport, readLines} = require('./helpers.js');

function run(command, args, cwd) {
    const result = spawnSync(command, args, {cwd, encoding: 'utf8', timeout: 60_000});
    assert.ifError(result.error);
    return result;
}

function runOk(command, args, cwd) {
    const result = run(command, args, cwd);
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
    return result;
}

// Lays the package out the way `npm install` does: packed tarball extracted under node_modules,
// dependencies next to it (the ones pinned by the lockfile), and an executable link to its "bin".
function installPackedCli(dir) {
    const [{filename}] = JSON.parse(
        runOk('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir], REPO_ROOT).stdout);
    const modules = path.join(dir, 'node_modules');
    fs.mkdirSync(modules);
    for (const dependency of fs.readdirSync(path.join(REPO_ROOT, 'node_modules'))) {
        fs.symlinkSync(path.join(REPO_ROOT, 'node_modules', dependency), path.join(modules, dependency));
    }
    runOk('tar', ['-xzf', path.join(dir, filename), '-C', modules], dir);
    const packageDir = path.join(modules, 'export-repository-to-file');
    fs.renameSync(path.join(modules, 'package'), packageDir);

    const {bin} = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
    const target = path.join(packageDir, bin['export-repo']);
    fs.chmodSync(target, 0o755);
    const link = path.join(dir, 'export-repo');
    fs.symlinkSync(target, link);
    return link;
}

test('packed CLI', async (t) => {
    const cli = installPackedCli(makeTempDir(t));

    await t.test('exports a project with the default options', (t) => {
        const cwd = makeTempDir(t);
        writeTree(cwd, {
            'project/.gitignore': '# generated\nnode_modules/\nsecret.key\n',
            'project/main.js': 'console.log("héllo");\n',
            'project/src/nested/util.js': 'module.exports = 1;\n',
            'project/src/long.js': '// line\n'.repeat(400),
            'project/secret.key': 'do not leak',
            'project/node_modules/dep/index.js': 'dependency',
            // Excluded by the .exclusionListConfig shipped inside the package.
            'project/yarn.lock': 'lock',
        });

        runOk(cli, ['project'], cwd);

        const {preamble, files} = parseExport(fs.readFileSync(path.join(cwd, 'output.txt'), 'utf8'));
        assert.ok(preamble.startsWith(DEFAULT_PREAMBLE_START), preamble);
        // The .gitignore itself is left out, as in the README example.
        assert.deepEqual(files, {
            'main.js': 'console.log("héllo");\n',
            'src/nested/util.js': 'module.exports = 1;\n',
            'src/long.js': '// line\n'.repeat(400),
        });
        assert.deepEqual(readLines(path.join(cwd, 'large_files_output.txt')), ['src/long.js']);
    });

    for (const [style, flags] of [
        ['short', ['-p', '-o', '-l', '-e']],
        ['long', ['--preamble', '--output', '--largeFiles', '--exclusionPatterns']],
    ]) {
        await t.test(`honours the ${style} options and creates missing output folders`, (t) => {
            const cwd = makeTempDir(t);
            writeTree(cwd, {
                'project/main.js': 'main',
                'project/private/notes.md': 'private',
                'intro.txt': 'My preamble',
                'patterns.txt': 'private/\n',
            });
            const values = ['intro.txt', 'results/a/export.txt', 'results/b/large.txt', 'patterns.txt'];

            runOk(cli, ['project', ...flags.flatMap((flag, index) => [flag, values[index]])], cwd);

            const exported = fs.readFileSync(path.join(cwd, 'results/a/export.txt'), 'utf8');
            assert.equal(exported, 'My preamble\n----\nmain.js\nmain\n--END--');
            assert.deepEqual(readLines(path.join(cwd, 'results/b/large.txt')), []);
            assert.equal(fs.existsSync(path.join(cwd, 'output.txt')), false);
        });
    }

    await t.test('fails without a project path and writes nothing', (t) => {
        const cwd = makeTempDir(t);

        const result = run(cli, [], cwd);

        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /missing required argument 'projectPath'/);
        assert.deepEqual(fs.readdirSync(cwd), []);
    });

    await t.test('draws the progress bar up to 100% in a terminal', {skip: process.platform === 'win32'}, (t) => {
        const cwd = makeTempDir(t);
        writeTree(cwd, {'project/a.js': 'a', 'project/b.js': 'b', 'project/c.js': 'c'});

        // cli-progress stays silent without a TTY, so Python's pty module provides one.
        const spawnInPty = 'import os, pty, sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';
        const {stdout} = runOk('python3', ['-c', spawnInPty, cli, 'project'], cwd);

        assert.match(stdout, /100% \| ETA: \S+ \| 3\/3/);
    });
});

test('locked semver computes the next version the way auto-deploy.yml does', () => {
    const {stdout} = runOk('npx', ['--no-install', 'semver', '-i', 'patch', '1.1.85'], REPO_ROOT);

    assert.equal(stdout.trim(), '1.1.86');
});
