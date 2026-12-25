import importlib.util
import io
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "export-repository-to-file.py"

# The script name contains hyphens, so it cannot be imported with a regular import.
_spec = importlib.util.spec_from_file_location("export_repository_to_file", SCRIPT)
export = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(export)


def write_tree(root, files):
    for relative_path, content in files.items():
        target = root / relative_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def parse_export(text):
    """Split an export into its preamble and a {path: content} dict, checking the framing."""
    if not text.endswith("\n--END--"):
        raise AssertionError(f"export is not terminated by --END--: {text[-80:]!r}")
    preamble, *sections = re.split(r"^----\n", text[: -len("--END--")], flags=re.MULTILINE)
    files = {}
    for section in sections:
        name, content = section.split("\n", 1)
        if name in files:
            raise AssertionError(f"{name} was exported twice")
        files[name] = content[:-1]
    return preamble, files


class TempDirTestCase(unittest.TestCase):
    def setUp(self):
        temp_dir = tempfile.TemporaryDirectory(prefix="export-repo-")
        self.addCleanup(temp_dir.cleanup)
        self.dir = Path(temp_dir.name).resolve()


class UnitTest(TempDirTestCase):
    def test_patterns_drop_comments_blank_lines_and_surrounding_spaces(self):
        write_tree(self.dir, {"patterns": "# comment\n\nnode_modules/\n   \n  *.log  \n"})
        self.assertEqual(export.retrieve_exclusion_patterns(self.dir / "patterns"), ["node_modules/", "*.log"])

    def test_is_excluded_supports_wildcards_and_prefixes(self):
        patterns = ["*.log", "private/"]
        self.assertTrue(export.is_excluded("debug.log", patterns))
        self.assertTrue(export.is_excluded("private/notes.md", patterns))
        self.assertFalse(export.is_excluded("src/main.py", patterns))
        self.assertFalse(export.is_excluded("src/main.py", []))

    def test_is_special_file_ignores_case(self):
        for name in ("a.png", "b.PDF", "dir/c.Mp4", "d.svg"):
            self.assertTrue(export.is_special_file(name), name)
        for name in ("a.py", "png", "image.png.md", "Makefile"):
            self.assertFalse(export.is_special_file(name), name)


class ProcessProjectTest(TempDirTestCase):
    """Runs the real folder traversal and progress bar, with in-memory outputs."""

    def process(self, gitignore=(), extra=(), config=()):
        output, large = io.StringIO(), io.StringIO()
        export.process_project(str(self.dir), list(gitignore), list(extra), list(config), output, large)
        _, files = parse_export("\n" + output.getvalue() + "\n--END--")
        return files, sorted(large.getvalue().splitlines())

    def test_applies_the_three_exclusion_sources_and_skips_git_and_binaries(self):
        write_tree(self.dir, {
            "keep.py": "k",
            "src/.hidden": "h",
            "from-gitignore.log": "x",
            "from-option.py": "x",
            "from-config.py": "x",
            ".git/HEAD": "x",
            "logo.png": "x",
        })
        files, _ = self.process(["*.log"], ["from-option.py"], ["from-config.py"])
        self.assertEqual(set(files), {"keep.py", "src/.hidden"})

    def test_removes_multi_line_svg_and_keeps_the_code_around_it(self):
        write_tree(self.dir, {"icon.jsx": 'before\n<svg width="1">\n<path d="M0"/>\n</svg>\nafter\n'})
        files, _ = self.process()
        self.assertEqual(files["icon.jsx"].rstrip("\n"), "before\n\nafter")

    def test_lists_files_that_are_large_by_lines_or_by_characters(self):
        write_tree(self.dir, {
            "small.py": "a\n" * 200,
            "at-limit.py": "a" * 2500,
            "many-lines.py": "\n" * 300,
            "many-chars.py": "a" * 2501,
        })
        _, large = self.process()
        self.assertEqual(large, ["many-chars.py", "many-lines.py"])


class CommandLineTest(TempDirTestCase):
    """Runs the script the way a user does."""

    def run_script(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=self.dir, capture_output=True,
                              encoding="utf-8", timeout=60)

    def run_ok(self, *args):
        result = self.run_script(*args)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_exports_a_project_with_the_default_options(self):
        # Without its own .gitignore a project falls back to the one of this repository.
        write_tree(self.dir, {
            "project/.gitignore": "# generated\nnode_modules/\n*.key\n",
            "project/main.py": 'print("héllo")\n',
            "project/src/nested/util.py": "VALUE = 1\n",
            "project/src/long.py": "# line\n" * 400,
            "project/secret.key": "do not leak",
            "project/node_modules/dep/index.js": "dependency",
            # Excluded by the .exclusionListConfig that sits next to the script.
            "project/yarn.lock": "lock",
        })

        result = self.run_ok("project")

        preamble, files = parse_export((self.dir / "output.txt").read_text(encoding="utf-8"))
        self.assertTrue(preamble.startswith("The following text represents a project with code."), preamble)
        # The .gitignore itself is left out, as in the README example.
        self.assertEqual(files, {
            "main.py": 'print("héllo")\n',
            "src/nested/util.py": "VALUE = 1\n",
            "src/long.py": "# line\n" * 400,
        })
        self.assertEqual((self.dir / "large_files_output.txt").read_text(), "src/long.py\n")
        # tqdm counts every file, excluded ones included.
        self.assertRegex(result.stderr, r"Processing files: 100%\|.*\| 7/7 \[.*file")

    def test_honours_every_option(self):
        write_tree(self.dir, {
            "project/.gitignore": "",
            "project/main.py": "main",
            "project/private/notes.md": "private",
            "intro.txt": "My preamble",
            "patterns.txt": "private/\n",
        })

        self.run_ok("project", "-p", "intro.txt", "-o", "export.txt", "-l", "large.txt", "-e", "patterns.txt")

        preamble, files = parse_export((self.dir / "export.txt").read_text())
        self.assertEqual(preamble, "My preamble\n")
        self.assertEqual(files, {"main.py": "main"})
        self.assertEqual((self.dir / "large.txt").read_text(), "")
        self.assertFalse((self.dir / "output.txt").exists())

    def test_fails_without_a_project_path_and_writes_nothing(self):
        result = self.run_script()

        self.assertEqual(result.returncode, 1)
        self.assertIn("Usage:", result.stdout)
        self.assertEqual(list(self.dir.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
