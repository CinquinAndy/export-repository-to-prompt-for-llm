const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const {retrieveExclusionPatterns, isExcluded, isSpecialFile} = require('../../export-repository-to-file.js');
const {makeTempDir, writeTree} = require('./helpers.js');

test('retrieveExclusionPatterns drops comments and blank lines', (t) => {
    const dir = makeTempDir(t);
    writeTree(dir, {patterns: '# comment\n\nnode_modules/\n   \nsecret.key\n'});

    assert.deepEqual(retrieveExclusionPatterns(path.join(dir, 'patterns')), ['node_modules/', 'secret.key']);
});

test('retrieveExclusionPatterns returns no pattern when the file is missing', (t) => {
    assert.deepEqual(retrieveExclusionPatterns(path.join(makeTempDir(t), 'missing')), []);
});

test('isExcluded matches a pattern anywhere in the path', () => {
    assert.equal(isExcluded('packages/app/node_modules/x.js', ['node_modules/']), true);
    assert.equal(isExcluded('src/index.js', ['node_modules/', 'secret.key']), false);
    assert.equal(isExcluded('src/index.js', []), false);
});

test('isExcluded tolerates patterns read from a CRLF file', () => {
    assert.equal(isExcluded('secret.key', ['secret.key\r']), true);
});

test('isSpecialFile recognises binary extensions whatever their case', () => {
    for (const file of ['a.png', 'b.PDF', 'dir/c.Mp4', 'd.svg']) {
        assert.equal(isSpecialFile(file), true, file);
    }
    for (const file of ['a.js', 'png', 'image.png.md', 'Makefile']) {
        assert.equal(isSpecialFile(file), false, file);
    }
});
