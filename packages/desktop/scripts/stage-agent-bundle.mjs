// Agent bundle 的暂存动作：把 apps/zcode-cli/packages/cli/dist/zcode.cjs 放进
// bundled-agents/<平台>/glm，并写 meta。
//
// dev 与打包**必须**用同一份暂存实现。
// 只有打包链（prepare-agent-node-bundle.mjs）会暂存是不够的，dev 链
// （scripts/build-desktop-agent-cli.mjs）不会；而 dev 未打包时的 agent 二进制由
// desktopRuntimeEnv.ts 的 resolveBundledZCodeAgentBinaryPath() 解析，候选**只有**
// bundled-agents/，没有 cli/dist/。于是 dev 一直跑着上一次打包时留下的那份 ——
// 实测陈旧 3 天，任何 agent CLI 侧改动在 dev 里静默不生效，排查时会把「改动没生效」
// 误判成「代码没起作用」。两边共用这一份，dev 与打包不可能再各自漂移。
import { stageCredentialKeyring } from "../../../scripts/stage-credential-keyring.mjs";
import { downloadPrebuiltArchive } from "../../../scripts/prebuilt-binary-download.mjs";
import { extractPrebuiltArchive } from "../../../scripts/prebuilt-binary-extract.mjs";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const AGENT_BUNDLE_SOURCE_RELATIVE = "apps/zcode-cli/packages/cli/dist/zcode.cjs";

/**
 * 修复原因（2026-10-24 真机）：node_repl MCP server（含内联的 CUA agent runtime）
 * 不在 zcode.cjs 里 —— agent 从 ~/.zcode plugin cache 启动它。dev 的 zcode.cjs 是
 * 纯 esbuild bundle（无 SEA 资产），bootstrap 的 filesystem seed rootCandidates 又
 * 解析不到 apps/zcode-cli/packages/node-repl-host（cwd 是工作区不是仓库布局），
 * 于是 dev agent 只能消费 cache 现有内容；cache 的唯一写入者是生产版 agent 的
 * SEA seed（内嵌旧副本），agent 侧改动在 dev 里永远跑不上。
 * 与生产包布局对齐：把源码包 stage 到 glm/packages/node-repl-host，dev agent 的
 * entrypointDir + rootCandidates[0] 即可命中，每次 dev 启动 seed 都从这份最新
 * 构建刷新 cache（生产版翻写只影响它自己后续起的会话——node_repl server 进程
 * 加载代码后不受 cache 变化影响）。
 * 打包链（prepare-agent-node-bundle.mjs）随后会用更完整的 officialPluginPackages
 * 逻辑重 stage 同一目录，这里重复暂存同源内容无害。
 */
const STAGED_NODE_REPL_HOST_ENTRIES = [
  "dist",
  ".zcode-plugin",
  "package.json",
  "README.md",
  "scripts",
];

export function resolveAgentBundlePaths({ repoRoot, platformKey }) {
  const glmDir = resolve(repoRoot, "packages", "desktop", "bundled-agents", platformKey, "glm");
  return {
    cliBundlePath: resolve(repoRoot, AGENT_BUNDLE_SOURCE_RELATIVE),
    glmDir,
    stagedBundlePath: resolve(glmDir, "zcode.cjs"),
    stagedMetaPath: resolve(glmDir, ".node-bundle-meta.json"),
  };
}

/**
 * 干净重建 glm 目录再拷贝。清空是刻意的：electron-builder 整目录拷贝
 * bundled-agents/<平台>/glm → resources/glm，本地工作树里上一次构建残留的原生二进制
 * （zcode-agent / zcode-acp 等）和旧 meta 会被一并打进安装包（CI 干净检出不会有，本地会）。
 */
export async function stageAgentBundle({ repoRoot, platformKey, log = console.log }) {
  const { cliBundlePath, glmDir, stagedBundlePath, stagedMetaPath } = resolveAgentBundlePaths({
    repoRoot,
    platformKey,
  });
  if (!existsSync(cliBundlePath)) {
    throw new Error(`[stage:agent-bundle] agent bundle 源产物不存在：${cliBundlePath}`);
  }
  rmSync(glmDir, { recursive: true, force: true });
  mkdirSync(glmDir, { recursive: true });
  copyFileSync(cliBundlePath, stagedBundlePath);
  const meta = {
    runtime: "electron-node",
    entry: "zcode.cjs",
    platform: platformKey,
    source: AGENT_BUNDLE_SOURCE_RELATIVE,
  };
  writeFileSync(stagedMetaPath, `${JSON.stringify(meta, null, 2)}\n`, "utf8");
  // node-repl-host 暂存（见 STAGED_NODE_REPL_HOST_ENTRIES 注释）：dist 缺失说明调用方
  // 还没构建它（build-desktop-agent-cli 的 defaultBuildFilters 会先建再 stage），跳过
  // 并留给打包链报错，不在共享实现里重复校验。
  const nodeReplHostSource = resolve(repoRoot, "apps", "zcode-cli", "packages", "node-repl-host");
  const nodeReplHostTarget = resolve(glmDir, "packages", "node-repl-host");
  if (existsSync(resolve(nodeReplHostSource, "dist", "mcp", "server.js"))) {
    mkdirSync(nodeReplHostTarget, { recursive: true });
    for (const entry of STAGED_NODE_REPL_HOST_ENTRIES) {
      const sourcePath = resolve(nodeReplHostSource, entry);
      if (existsSync(sourcePath)) {
        cpSync(sourcePath, resolve(nodeReplHostTarget, entry), { recursive: true });
      }
    }
    log(`[stage:agent-bundle] staged node-repl-host runtime for dev self-seed`);
  }
  await stageCredentialKeyring({
    sourceRoot: resolve(repoRoot, "packages/shared"),
    targetRoot: glmDir,
    platformKey,
  });
  log(`[stage:agent-bundle] staged ${stagedBundlePath}`);
  return { stagedBundlePath, stagedMetaPath };
}

// ============================================================
// Onyx 个人构建：TUI 运行时暂存（规格 specs/zcode-unified-distribution.md
// 「Onyx desktop CLI runtime」）。官方桌面只以 app-server 模式运行 agent（不加载
// @zcode/tui），上游刻意不打包 TUI；Onyx 的 CLI 安装特性需要它，复用 SEA 发行包的
// 收集器 collectSeaTuiAssets（递归收集 workspace 依赖、src→dist 入口改写、平台原生包）
// 按宿主平台补齐。文件落在 extraResources（Resources/glm/），不进 app.asar，
// native 门禁只扫 asar，无冲突。
// ============================================================

export const AGENT_TUI_ENTRY_RELATIVE = "node_modules/@zcode/tui/dist/index.js";

/** @zcode/tui 的编译产物入口（收集器要求 workspace 包有 dist）。 */
export const AGENT_TUI_DIST_RELATIVE = "apps/zcode-cli/packages/tui/dist/index.js";

/** 桌面 platformKey（darwin/linux/win32-…）→ SEA target（darwin/linux/win-…）。 */
export function seaTargetFromPlatformKey(platformKey) {
  const [os, arch] = platformKey.split("-");
  return `${os === "win32" ? "win" : os}-${arch}`;
}

/** glm 目录下 TUI 运行时入口的相对路径；afterPack 校验用。 */
export function resolveStagedTuiEntryRelative() {
  return AGENT_TUI_ENTRY_RELATIVE;
}

export async function stageAgentTuiRuntime({ repoRoot, platformKey, log = console.log }) {
  const { glmDir } = resolveAgentBundlePaths({ repoRoot, platformKey });
  const tuiDist = resolve(repoRoot, AGENT_TUI_DIST_RELATIVE);
  if (!existsSync(tuiDist)) {
    throw new Error(
      `[stage:tui] @zcode/tui dist 缺失，请先构建（Onyx CLI 安装特性依赖 TUI 运行时）：${tuiDist}`,
    );
  }

  const { collectSeaTuiAssets, seaTuiAssetPrefix } = await import(
    pathToFileURL(resolve(repoRoot, "apps/zcode-cli/packages/cli/scripts/sea-tui-assets.mjs")).href
  );
  const stagingDirectory = await mkdtemp(resolve(tmpdir(), "onyx-tui-stage-"));
  try {
    const { assets, manifest } = await collectSeaTuiAssets({
      root: resolve(repoRoot, "apps/zcode-cli"),
      stagingDirectory,
      target: seaTargetFromPlatformKey(platformKey),
    });
    for (const file of manifest.files) {
      const source = assets[`${seaTuiAssetPrefix}${file.path}`];
      if (!source) continue;
      const destination = resolve(glmDir, file.path);
      await mkdir(dirname(destination), { recursive: true });
      await cp(source, destination);
      if (file.mode !== undefined) await chmod(destination, file.mode);
    }
    // 缺失即中止：不产出启动即报错的安装包（规格 Acceptance 1）。
    const stagedEntry = resolve(glmDir, AGENT_TUI_ENTRY_RELATIVE);
    if (!existsSync(stagedEntry)) {
      throw new Error(`[stage:tui] staged TUI entry missing: ${stagedEntry}`);
    }
    log(`[stage:tui] ${manifest.files.length} TUI runtime files staged into glm/node_modules`);
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}

// ============================================================
// Onyx 个人构建：随包独立 Node 与 glm/onyx 启动脚本（规格「Onyx desktop CLI runtime」）。
// Electron 自带 Node 受 V8 memory cage 限制，unsafe-pointer 的
// napi_create_external_arraybuffer 在其下失败（Failed to create external ArrayBuffer），
// TUI 终端渲染原生依赖必须跑在独立 Node 进程上；版本与 mise.toml 对齐，下载按固定
// SHA-256 校验后才解包，只保留 node 可执行文件与许可证。只在 BUNDLED_NODE_ARCHIVES
// 登记的平台启用；其他平台跳过暂存、不生成启动脚本。
// ============================================================

export const BUNDLED_NODE_VERSION = "24.14.0";
// 与 packages/zcode-server-cli/src/packaging/nodeDistMirror.ts 的默认值同一约定
// （ZCODE_NODE_DIST_MIRROR 覆盖）；macOS CI runner 连不上 nodejs.org，默认走镜像。
export const DEFAULT_NODE_DIST_BASE = "https://cdn.npmmirror.com/binaries/node";
export function resolveNodeDistBase(env = process.env) {
  const mirror = env.ZCODE_NODE_DIST_MIRROR?.trim();
  return (mirror || DEFAULT_NODE_DIST_BASE).replace(/\/+$/u, "");
}
export const BUNDLED_NODE_ARCHIVES = {
  "darwin-arm64": {
    fileName: "node-v24.14.0-darwin-arm64.tar.gz",
    sha256: "a1a54f46a750d2523d628d924aab61758a51c9dad3e0238beb14141be9615dd3",
  },
};
export function bundledNodeArchiveFor(platformKey) {
  return BUNDLED_NODE_ARCHIVES[platformKey] ?? null;
}

/** glm/onyx：按自身位置解析随包 Node 与 zcode.cjs，应用被移动后仍有效。 */
export const ONYX_LAUNCHER_RELATIVE = "onyx";
export function renderOnyxLauncherScript() {
  return [
    "#!/bin/sh",
    "# Onyx 个人构建：用随包独立 Node 启动包内 CLI/TUI。",
    "# Electron 自带 Node 受 V8 memory cage 限制，unsafe-pointer 的",
    "# napi_create_external_arraybuffer 在其下失败；TUI 原生依赖须独立 Node 进程。",
    'DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
    'NODE="$DIR/node-runtime/bin/node"',
    'CLI="$DIR/zcode.cjs"',
    'CONFIG="$DIR/../config/provider/zcode-builtin.json"',
    "if [ -f \"$CONFIG\" ]; then",
    '  ZCODE_BUILTIN_PROVIDER_CONFIG_FILE="$CONFIG"',
    "  export ZCODE_BUILTIN_PROVIDER_CONFIG_FILE",
    "fi",
    'exec "$NODE" "$CLI" "$@"',
    "",
  ].join("\n");
}

async function sha256Hex(filePath) {
  try {
    return createHash("sha256")
      .update(await readFile(filePath))
      .digest("hex");
  } catch {
    return null;
  }
}

async function ensureVerifiedNodeTarball({ cacheDir, entry, download }) {
  const tarballPath = join(cacheDir, entry.fileName);
  if ((await sha256Hex(tarballPath)) === entry.sha256) return tarballPath;
  await mkdir(cacheDir, { recursive: true });
  const temporaryPath = `${tarballPath}.tmp-${process.pid}`;
  try {
    await download(
      `${resolveNodeDistBase()}/v${BUNDLED_NODE_VERSION}/${entry.fileName}`,
      temporaryPath,
    );
    const digest = await sha256Hex(temporaryPath);
    if (digest !== entry.sha256) {
      throw new Error(
        `[stage:node] sha256 mismatch for ${entry.fileName}: expected ${entry.sha256}, got ${digest}`,
      );
    }
    await rename(temporaryPath, tarballPath);
    return tarballPath;
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

/**
 * 暂存随包 Node 与启动脚本：`glm/node-runtime/bin/node` + `glm/node-runtime/LICENSE` + `glm/onyx`。
 * 平台未登记时返回 null（不生成启动脚本）。download / extract 可注入，测试无需网络。
 */
export async function stageAgentNodeRuntime({
  repoRoot,
  platformKey,
  cacheDir,
  log = console.log,
  download = downloadPrebuiltArchive,
  extract = extractPrebuiltArchive,
}) {
  const entry = bundledNodeArchiveFor(platformKey);
  const { glmDir } = resolveAgentBundlePaths({ repoRoot, platformKey });
  if (!entry) {
    log(`[stage:node] ${platformKey} not in BUNDLED_NODE_ARCHIVES, skip bundled Node`);
    return null;
  }
  const tarballPath = await ensureVerifiedNodeTarball({ cacheDir, entry, download });
  const workDir = await mkdtemp(resolve(tmpdir(), "onyx-node-dist-"));
  try {
    extract({ archivePath: tarballPath, archiveExt: "tar.gz", extractDir: workDir, cwd: workDir });
    const packageRoot = join(workDir, entry.fileName.replace(/\.tar\.gz$/, ""));
    const stagedNodeBinary = join(packageRoot, "bin", "node");
    if (!existsSync(stagedNodeBinary)) {
      throw new Error(`[stage:node] node binary missing in extracted archive: ${stagedNodeBinary}`);
    }
    const targetNodeBin = join(glmDir, "node-runtime", "bin", "node");
    mkdirSync(dirname(targetNodeBin), { recursive: true });
    copyFileSync(stagedNodeBinary, targetNodeBin);
    chmodSync(targetNodeBin, 0o755);
    const license = join(packageRoot, "LICENSE");
    if (existsSync(license)) copyFileSync(license, join(glmDir, "node-runtime", "LICENSE"));
    const launcherPath = join(glmDir, ONYX_LAUNCHER_RELATIVE);
    writeFileSync(launcherPath, renderOnyxLauncherScript(), "utf8");
    chmodSync(launcherPath, 0o755);
    log(
      `[stage:node] bundled Node v${BUNDLED_NODE_VERSION} (${platformKey}) + onyx launcher staged`,
    );
    return { nodeBinPath: targetNodeBin, launcherPath };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
