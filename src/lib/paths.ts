import { homedir } from "node:os";

export function collapseHomeDirectory(path: string, homeDir = homedir()): string {
  const home = homeDir.replace(/[\\/]+$/, "");
  return homeDir && path.startsWith(home) && /[\\/]/.test(path.charAt(home.length))
    ? `~${path.slice(home.length)}`
    : path;
}

export function homeHeader(description: string): Record<string, string> {
  return {
    bin: collapseHomeDirectory(process.argv[1] ?? ""),
    description,
  };
}
