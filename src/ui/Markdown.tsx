// Markdown in the free-text fields, applied ONLY when a sheet is displayed. What is stored, saved,
// exported and shared stays the text the person typed.
//
// Safety by construction: the text is parsed into a syntax tree (micromark/mdast, CommonMark + GFM
// strikethrough) and an ALLOWLIST of node types becomes Preact elements. No HTML string is ever
// produced or injected (no innerHTML): raw HTML in the text is shown as text, links show only their
// text (nothing to click, nothing to navigate to), images show only their alt text (nothing is
// loaded), and no attribute comes from the text except a validated list start number.
import type { ComponentChildren } from "preact";
import { useMemo } from "preact/hooks";
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
import { toString } from "mdast-util-to-string";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";

/** Deeper nesting than this (e.g. hundreds of ">") is shown as plain text. */
const MAX_DEPTH = 12;

export function parseMarkdown(text: string): Root {
  return fromMarkdown(text, {
    extensions: [gfmStrikethrough({ singleTilde: false })],
    mdastExtensions: [gfmStrikethroughFromMarkdown()],
  });
}

/** The text without Markdown syntax (one-line summaries such as section hints). */
export function plainMarkdown(text: string): string {
  return toString(parseMarkdown(text), { includeImageAlt: true, includeHtml: true });
}

function kids(n: { children: Nodes[] }, depth: number): ComponentChildren {
  return n.children.map((c, i) => node(c, depth + 1, i));
}

function node(n: Nodes, depth: number, key: number): ComponentChildren {
  if (depth > MAX_DEPTH) return toString(n, { includeImageAlt: true, includeHtml: true });
  switch (n.type) {
    case "root": return kids(n, depth);
    case "paragraph": return <p key={key}>{kids(n, depth)}</p>;
    case "heading": {
      const Tag = n.depth === 1 ? "h4" : n.depth === 2 ? "h5" : "h6";
      return <Tag key={key} class={`md-h${Math.min(n.depth, 3)}`}>{kids(n, depth)}</Tag>;
    }
    case "text": return n.value;
    case "emphasis": return <em key={key}>{kids(n, depth)}</em>;
    case "strong": return <strong key={key}>{kids(n, depth)}</strong>;
    case "delete": return <s key={key}>{kids(n, depth)}</s>;
    case "inlineCode": return <code key={key}>{n.value}</code>;
    case "code": return <pre key={key}><code>{n.value}</code></pre>;
    case "blockquote": return <blockquote key={key}>{kids(n, depth)}</blockquote>;
    case "list": {
      const items = n.children.map((li, i) => (
        // A "tight" list item holds its text directly (no paragraph spacing).
        <li key={i}>{li.children.map((c, j) => (!n.spread && c.type === "paragraph" ? kids(c, depth + 1) : node(c, depth + 2, j)))}</li>
      ));
      const start = n.start;
      return n.ordered
        ? <ol key={key} start={Number.isSafeInteger(start) && start! >= 0 && start! <= 1_000_000 ? start! : undefined}>{items}</ol>
        : <ul key={key}>{items}</ul>;
    }
    case "break": return <br key={key} />;
    case "thematicBreak": return <hr key={key} />;
    // Never a live link or a loaded image: their text only.
    case "link":
    case "linkReference": return <span key={key}>{kids(n, depth)}</span>;
    case "image":
    case "imageReference": return n.alt ?? "";
    // Raw HTML is text, exactly as typed.
    case "html": return n.value;
    case "definition": return null; // "[x]: url" lines are references, not content
    default: return toString(n, { includeImageAlt: true, includeHtml: true });
  }
}

/**
 * Renders the text of a free-text field. `inline`: a single paragraph is shown without its <p>
 * (aspects, stunt text), so plain text looks exactly as before.
 */
export function Markdown({ text, inline = false }: { text: string; inline?: boolean }) {
  return useMemo(() => {
    const root = parseMarkdown(text);
    const only = root.children.length === 1 ? root.children[0] : undefined;
    if (inline && only?.type === "paragraph") return <>{kids(only, 1)}</>;
    return <>{kids(root, 0)}</>;
  }, [text, inline]);
}
