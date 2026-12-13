/**
 * Markdown (@veltab/console): compact, safe rendering for
 * platform announcements and other host-supplied rich text.
 * react-markdown never renders raw HTML (no rehype-raw), links
 * open in a new tab, and styles stay on semantic tokens at a
 * text-sm baseline so content fits banners and cards.
 */
import { cn } from "@veltab/ui/lib/utils";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";

const components: Components = {
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-medium text-primary underline underline-offset-2 hover:no-underline"
    >
      {children}
    </a>
  ),
  p: ({ children }) => <p className="mt-1 first:mt-0">{children}</p>,
  ul: ({ children }) => (
    <ul className="mt-1 list-disc pl-5 first:mt-0">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="mt-1 list-decimal pl-5 first:mt-0">{children}</ol>
  ),
  li: ({ children }) => <li className="mt-0.5 first:mt-0">{children}</li>,
  h1: ({ children }) => (
    <p className="mt-2 text-base font-semibold first:mt-0">{children}</p>
  ),
  h2: ({ children }) => (
    <p className="mt-2 text-base font-semibold first:mt-0">{children}</p>
  ),
  h3: ({ children }) => (
    <p className="mt-2 text-sm font-semibold first:mt-0">{children}</p>
  ),
  h4: ({ children }) => (
    <p className="mt-2 text-sm font-semibold first:mt-0">{children}</p>
  ),
  h5: ({ children }) => (
    <p className="mt-2 text-sm font-semibold first:mt-0">{children}</p>
  ),
  h6: ({ children }) => (
    <p className="mt-2 text-sm font-semibold first:mt-0">{children}</p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold">{children}</strong>
  ),
  code: ({ children }) => (
    <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="mt-1 overflow-x-auto rounded-lg bg-muted p-2 font-mono text-xs first:mt-0">
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className="mt-1 border-l-2 border-border pl-3 text-muted-foreground first:mt-0">
      {children}
    </blockquote>
  ),
};

export function Markdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 text-sm [overflow-wrap:anywhere]", className)}>
      <ReactMarkdown remarkPlugins={[remarkBreaks]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
