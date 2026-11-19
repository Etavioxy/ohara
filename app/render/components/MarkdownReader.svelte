<script lang="ts">
  import remarkParse from "remark-parse";
  import { unified } from "unified";

  interface Props { text: string; idPrefix: string }
  let { text, idPrefix }: Props = $props();
  const parser = unified().use(remarkParse);
  const document = $derived(parser.parse(text));
  type Node = ReturnType<typeof parser.parse>["children"][number];
  type RenderNode = Node | { type: string; children?: RenderNode[]; value?: string };

  function plainText(node: RenderNode): string {
    if ("value" in node && typeof node.value === "string") return node.value;
    return "children" in node ? (node.children ?? []).map(plainText).join("") : "";
  }
  const headings = $derived(document.children.flatMap((node, index) => node.type === "heading"
    ? [{ id: `${idPrefix}-heading-${index}`, label: plainText(node), depth: node.depth }] : []));
</script>

{#snippet content(node: RenderNode)}
  {#if node.type === "strong"}<strong>{@render childrenOf(node)}</strong>
  {:else if node.type === "emphasis"}<em>{@render childrenOf(node)}</em>
  {:else if node.type === "inlineCode" && "value" in node}<code>{node.value}</code>
  {:else if node.type === "break"}<br />
  {:else if node.type === "paragraph"}<p>{@render childrenOf(node)}</p>
  {:else if node.type === "blockquote"}<blockquote>{@render childrenOf(node)}</blockquote>
  {:else if node.type === "list" && "ordered" in node}
    {#if node.ordered}<ol start={node.start ?? 1}>{@render childrenOf(node)}</ol>
    {:else}<ul>{@render childrenOf(node)}</ul>{/if}
  {:else if node.type === "listItem"}<li>{@render childrenOf(node)}</li>
  {:else if node.type === "code" && "value" in node}<pre><code>{node.value}</code></pre>
  {:else if node.type === "thematicBreak"}<hr />
  {:else if "value" in node}{node.value}
  {:else if "alt" in node && typeof node.alt === "string"}{node.alt}
  {:else}{@render childrenOf(node)}{/if}
{/snippet}

{#snippet childrenOf(node: RenderNode)}
  {#if "children" in node}
    {#each node.children ?? [] as child}{@render content(child)}{/each}
  {/if}
{/snippet}

{#if headings.length > 0}
  <details class="outline" open>
    <summary>Document outline</summary>
    <nav aria-label="Document outline"><ol>
      {#each headings as heading (heading.id)}
        <li style:padding-inline-start={`calc(${heading.depth - 1} * var(--space-2))`}><a href={`#${heading.id}`}>{heading.label || "Untitled heading"}</a></li>
      {/each}
    </ol></nav>
  </details>
{/if}
<article class="reading-content" aria-label="Markdown document">
  {#each document.children as block, index}
    {#if block.type === "heading"}
      <svelte:element this={`h${block.depth}`} id={`${idPrefix}-heading-${index}`}>{@render childrenOf(block)}</svelte:element>
    {:else}
      {@render content(block)}
    {/if}
  {/each}
</article>

<style>
  .outline { margin-block-end: var(--space-3); }
  a { text-decoration: underline; text-underline-offset: 0.2em; }
  .reading-content {
    font-family: var(--font-reading); max-inline-size: var(--measure-reading);
    overflow-wrap: anywhere;
  }
  .reading-content :is(p, pre, blockquote, ul, ol, hr) { margin-block: var(--space-2); }
  .reading-content :is(h1, h2, h3, h4, h5, h6) { font-family: var(--font-ui); font-weight: 650; margin-block: var(--space-3) var(--space-1); }
  .reading-content ul { list-style: disc; padding-inline-start: var(--space-5); }
  .reading-content ol { list-style: decimal; padding-inline-start: var(--space-5); }
  .reading-content pre { white-space: pre-wrap; background: var(--color-surface-raised); padding: var(--space-2); }
  .reading-content code { font-family: var(--font-mono); }
  .reading-content blockquote { border-inline-start: 2px solid var(--color-border-strong); padding-inline-start: var(--space-2); }
</style>
