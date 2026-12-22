export type FigmaLocation = { fileKey: string; nodeId: string | null };

const FIGMA_HOSTS = new Set(["figma.com", "www.figma.com"]);
const FILE_KEY = /^[A-Za-z0-9_]+$/;
const NODE_ID = /^\d+[-:]\d+$/;

export function parseFigmaUrl(value: string): FigmaLocation | undefined {
  if (!URL.canParse(value)) {
    return undefined;
  }

  const url = new URL(value);
  const [kind, fileKey, branch, branchKey] = url.pathname.split("/").filter((part) => part !== "");
  if (url.protocol !== "https:" || !FIGMA_HOSTS.has(url.hostname) || kind !== "design") {
    return undefined;
  }

  const key = branch === "branch" ? branchKey : fileKey;
  if (key === undefined || !FILE_KEY.test(key)) {
    return undefined;
  }

  const node = url.searchParams.get("node-id");
  if (node !== null && !NODE_ID.test(node)) {
    return undefined;
  }
  return { fileKey: key, nodeId: node === null ? null : node.replace("-", ":") };
}

export function figmaNodeUrl(fileKey: string, nodeId: string): string {
  return `https://www.figma.com/design/${fileKey}?node-id=${nodeId.replace(":", "-")}`;
}
