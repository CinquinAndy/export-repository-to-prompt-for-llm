const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_PREAMBLE_START = 'The following text represents a project with code.';

// Fixtures are generated at runtime: the repository .gitignore would silently drop
// committed ones (*.txt, dist/, build/, lib/...).
function makeTempDir(t) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'export-repo-')));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    return dir;
}

function writeTree(root, files) {
    for (const [relativePath, content] of Object.entries(files)) {
        const target = path.join(root, relativePath);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, content);
    }
}

// Splits an export into its preamble and a {path: content} map, and checks the framing.
function parseExport(text) {
    if (!text.endsWith('\n--END--')) {
        throw new Error(`export is not terminated by --END--: ${JSON.stringify(text.slice(-80))}`);
    }
    const [preamble, ...sections] = text.slice(0, -'--END--'.length).split(/^----\n/m);
    const files = {};
    for (const section of sections) {
        const newline = section.indexOf('\n');
        const name = section.slice(0, newline);
        if (name in files) {
            throw new Error(`${name} was exported twice`);
        }
        files[name] = section.slice(newline + 1, -1);
    }
    return {preamble, files};
}

function readLines(file) {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).sort();
}

module.exports = {REPO_ROOT, DEFAULT_PREAMBLE_START, makeTempDir, writeTree, parseExport, readLines};
