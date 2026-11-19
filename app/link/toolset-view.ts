export interface ToolsetCatalogNode {
  nodeId: string;
  classificationPath: string[];
  availability: "available" | "unavailable" | "unknown";
  missingDependencies?: string[];
  description?: string;
  traits?: { classification: "read-only" | "state-changing"; effects: string[]; resourceClasses: string[] };
  binding?: { alias: string; templateRef: string; guidance: string };
  children?: ToolsetCatalogNode[];
}

export interface ToolsetCatalogViewModel {
  revision: string;
  roots: ToolsetCatalogNode[];
  readFailed?: boolean;
}

export function catalogMatches(node: ToolsetCatalogNode, text: string): string[] {
  const terms = text.normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const fields: [string, string][] = [
    ["Name", node.classificationPath.at(-1) ?? ""],
    ["Path", node.classificationPath.join("/")],
    ["Description", node.description ?? ""],
    ["Traits", node.traits ? [node.traits.classification, ...node.traits.effects, ...node.traits.resourceClasses].join(" ") : ""],
  ];
  const normalized = fields.map(([label, value]) => [label, value.normalize("NFKC").toLowerCase()] as const);
  return terms.every((term) => normalized.some(([, value]) => value.includes(term)))
    ? normalized.filter(([, value]) => terms.some((term) => value.includes(term))).map(([label]) => label) : [];
}
