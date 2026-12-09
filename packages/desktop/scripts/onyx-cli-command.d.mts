export const ONYX_CLI_COMMAND_NAME: "onyx";
export function shellQuote(value: string): string;
export function renderOnyxCliCommandWrapper(options: {
  launcherPath: string;
  productName?: string;
}): string;
export function isBinDirInPath(binDir: string, envPath?: string): boolean;
export function hasPathExport(
  rcFile: string,
  binDir: string,
  homeDirectory?: string,
): Promise<boolean>;
export function installOnyxCliCommandFile(options: {
  launcherPath: string;
  productName?: string;
  binDir?: string;
}): Promise<{ wrapperPath: string; binDir: string }>;
export function pathExists(targetPath: string): Promise<boolean>;