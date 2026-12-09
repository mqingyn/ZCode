/**
 * Onyx 个人构建：安装 `onyx` 命令行包装器（菜单「帮助 → 安装 onyx 命令行工具」）。
 * 薄指针转发到包内启动脚本 glm/onyx，由随包独立 Node 启动 zcode.cjs（CLI/TUI）；
 * 桌面 Agent 自身仍跑在 Electron 上，未改动。启动脚本按自身位置解析，应用移动后仍有效。
 * 规格见 specs/zcode-unified-distribution.md「Onyx desktop CLI runtime」。
 */
import { app, dialog } from "electron";
import { join } from "node:path";
import {
  hasPathExport,
  installOnyxCliCommandFile,
  isBinDirInPath,
  pathExists,
} from "../../scripts/onyx-cli-command.mjs";

const LAUNCHER_RELATIVE_PATHS = ["glm", "onyx"];

export async function installOnyxCliCommand(): Promise<void> {
  const home = app.getPath("home");
  // 打包态启动脚本在 Resources/glm/onyx；开发态或随包 Node 未登记的平台不存在时提示先打包。
  const launcherPath = join(process.resourcesPath, ...LAUNCHER_RELATIVE_PATHS);
  if (!(await pathExists(launcherPath))) {
    void dialog.showMessageBox({
      type: "info",
      message: "需要随包 Node 的打包版运行时",
      detail:
        "包内启动脚本 glm/onyx 不存在（开发态，或平台未登记随包 Node）。请先 pnpm bundle:desktop 生成安装包，再从打包版使用此菜单。",
    });
    return;
  }

  const binDir = join(home, ".local", "bin");
  let result;
  try {
    result = await installOnyxCliCommandFile({ launcherPath, productName: app.name });
  } catch (error) {
    void dialog.showMessageBox({
      type: "error",
      message: "安装失败",
      detail: `写入包装器失败：${error instanceof Error ? error.message : String(error)}`,
    });
    return;
  }

  // PATH 提示：检查 zshrc（macOS 默认 shell）与当前进程 PATH；都不命中才给 export 行。
  const pathReady = isBinDirInPath(binDir);
  const rcHasExport = await hasPathExport(join(home, ".zshrc"), binDir, home);
  let detail = `已安装到 ${result.wrapperPath}\n\n用法：onyx（TUI）/ onyx --web（Web 界面）/ onyx -p "..."（单次执行）。`;
  if (!pathReady && !rcHasExport) {
    detail += `\n\n注意：~/.local/bin 不在当前 PATH。请在 ~/.zshrc 添加：\nexport PATH="$HOME/.local/bin:$PATH"`;
  }

  void dialog.showMessageBox({
    type: "info",
    message: "onyx 命令行工具已安装",
    detail,
    buttons: ["好"],
  });
}