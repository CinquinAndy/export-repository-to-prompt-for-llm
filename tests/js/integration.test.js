const assert = require('node:assert/strict');
const test = require('node:test');

const {processProject} = require('../../export-repository-to-file.js');
const {makeTempDir, writeTree} = require('./helpers.js');

// Runs the real glob traversal and progress bar, with in-memory sinks instead of files.
async function run(projectPath, {gitignore = [], extra = [], config = []} = {}) {
    const sink = () => ({text: '', write(chunk) { this.text += chunk; }});
    const output = sink();
    const large = sink();
    await processProject(projectPath, gitignore, extra, config, output, large);
    const names = [...output.text.matchAll(/^----\n(.*)$/gm)].map((match) => match[1]).sort();
    return {names, text: output.text, large: large.text.split('\n').filter(Boolean).sort()};
}

test('walks nested folders and dotfiles, and never emits folders', async (t) => {
    const dir = makeTempDir(t);
    writeTree(dir, {'root.js': 'r', 'src/a/b/deep.js': 'd', 'src/.hidden': 'h', '.config/settings.json': '{}'});

    const {names} = await run(dir);

    assert.deepEqual(names, ['.config/settings.json', 'root.js', 'src/.hidden', 'src/a/b/deep.js']);
});

test('applies the three exclusion sources, and always skips .git and binary files', async (t) => {
    const dir = makeTempDir(t);
    writeTree(dir, {
        'keep.js': 'k',
        'from-gitignore.js': 'x',
        'from-option.js': 'x',
        'from-config.js': 'x',
        '.git/HEAD': 'x',
        'logo.png': 'x',
    });

    const {names} = await run(dir, {
        gitignore: ['from-gitignore.js'],
        extra: ['from-option.js'],
        config: ['from-config.js'],
    });

    assert.deepEqual(names, ['keep.js']);
});

test('removes multi-line inline svg and keeps the code around it', async (t) => {
    const dir = makeTempDir(t);
    writeTree(dir, {'icon.jsx': 'before\n<svg>\n<path d="M0"/>\n</svg>\nafter'});

    const {text} = await run(dir);

    assert.equal(text, '----\nicon.jsx\nbefore\n\nafter\n');
});

test('lists files that are large by line count or by character count', async (t) => {
    const dir = makeTempDir(t);
    writeTree(dir, {
        'small.js': 'a\n'.repeat(200),
        'at-limit.js': 'a'.repeat(2500),
        'many-lines.js': '\n'.repeat(300),
        'many-chars.js': 'a'.repeat(2501),
    });

    const {large} = await run(dir);

    assert.deepEqual(large, ['many-chars.js', 'many-lines.js']);
});
