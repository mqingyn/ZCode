// Onyx 个人构建：桌面包 TUI 运行时 / 随包 Node / onyx 命令安装的工程回归测试。
// 只测纯逻辑（平台映射、平台门控、启动脚本与薄指针内容、写入与 PATH 识别），
// 不联网、不起 Electron；规格见 specs/zcode-unified-distribution.md「Onyx desktop CLI runtime」。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUNDLED_NODE_ARCHIVES,
  BUNDLED_NODE_VERSION,
  bundledNodeArchiveFor,
  renderOnyxLauncherScript,
  resolveStagedTuiEntryRelative,
  seaTargetFromPlatformKey,
} from "../../packages/desktop/scripts/stage-agent-bundle.mjs";
import {
  hasPathExport,
  installOnyxCliCommandFile,
  isBinDirInPath,
  renderOnyxCliCommandWrapper,
  shellQuote,
} from "../../packages/desktop/scripts/onyx-cli-command.mjs";

test("platformKey maps to SEA target per platform naming", () => {
  assert.equal(seaTargetFromPlatformKey("darwin-arm64"), "darwin-arm64");
  assert.equal(seaTargetFromPlatformKey("linux-x64"), "linux-x64");
  assert.equal(seaTargetFromPlatformKey("win32-x64"), "win-x64");
});

test("bundled Node is gated to registered platforms only", () => {
  const entry = bundledNodeArchiveFor("darwin-arm64");
  assert.ok(entry, "darwin-arm64 must be registered");
  assert.equal(entry.fileName, `node-v${BUNDLED_NODE_VERSION}-darwin-arm64.tar.gz`);
  assert.match(entry.sha256, /^[a-f0-9]{64}$/);
  assert.equal(bundledNodeArchiveFor("linux-x64"), null);
  assert.equal(bundledNodeArchiveFor("win32-x64"), null);
  assert.equal(Object.keys(BUNDLED_NODE_ARCHIVES).length, 1);
});

test("launcher resolves Node, bundle and builtin config relative to itself", () => {
  const script = renderOnyxLauncherScript();
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /DIR=\$\(CDPATH= cd -- "\$\(dirname -- "\$0"\)" && pwd\)/);
  assert.match(script, /NODE="\$DIR\/node-runtime\/bin\/node"/);
  assert.match(script, /CLI="\$DIR\/zcode\.cjs"/);
  assert.match(script, /CONFIG="\$DIR\/\.\.\/config\/provider\/zcode-builtin\.json"/);
  assert.match(script, /exec "\$NODE" "\$CLI" "\$@"/);
});

test("staged TUI entry points at the workspace package dist surface", () => {
  assert.equal(resolveStagedTuiEntryRelative(), "node_modules/@zcode/tui/dist/index.js");
});

test("wrapper is a thin exec pointer with shell-safe quoting", () => {
  const plain = renderOnyxCliCommandWrapper({ launcherPath: "/Applications/Onyx.app/Contents/Resources/glm/onyx" });
  assert.match(plain, /^#!\/bin\/sh\n/);
  assert.match(plain, /exec \/Applications\/Onyx\.app\/Contents\/Resources\/glm\/onyx "\$@"/);
  const spaced = renderOnyxCliCommandWrapper({ launcherPath: "/tmp/My App/onyx" });
  assert.match(spaced, /exec "\/tmp\/My App\/onyx" "\$@"/);
  assert.equal(shellQuote("a b"), '"a b"');
  assert.equal(shellQuote("a'b"), '"a\'b"');
});

test("command file is written executable into the injected bin dir", async () => {
  const binDir = await mkdtemp(join(tmpdir(), "onyx-cli-bin-"));
  try {
    const { wrapperPath } = await installOnyxCliCommandFile({
      launcherPath: "/Applications/Onyx.app/Contents/Resources/glm/onyx",
      binDir,
    });
    assert.equal(join(binDir, "onyx"), wrapperPath);
    const stats = await stat(wrapperPath);
    assert.equal(stats.mode & 0o777, 0o755);
    const content = await readFile(wrapperPath, "utf8");
    assert.match(content, /exec \/Applications\/Onyx\.app\/Contents\/Resources\/glm\/onyx "\$@"/);
  } finally {
    await rm(binDir, { recursive: true, force: true });
  }
});

test("PATH detection covers process PATH and shell rc exports", async () => {
  const home = await mkdtemp(join(tmpdir(), "onyx-cli-home-"));
  const binDir = join(home, ".local", "bin");
  try {
    assert.equal(isBinDirInPath(binDir, `${binDir}:/usr/bin`), true);
    assert.equal(isBinDirInPath(binDir, "/usr/bin"), false);
    const rc = join(home, ".zshrc");
    assert.equal(await hasPathExport(rc, binDir, home), false);
    await writeFile(rc, `export PATH="$HOME/.local/bin:$PATH"\n`, "utf8");
    assert.equal(await hasPathExport(rc, binDir, home), true);
    await writeFile(rc, `export PATH="${binDir}:$PATH"\n`, "utf8");
    assert.equal(await hasPathExport(rc, binDir, home), true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});