"use client";

import type { Components } from "react-markdown";
import { ImageViewer } from "@/components/qiuye-ui/image-viewer";
import {
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/components/ui/table";
import { getSafeLinkProps } from "@/lib/markdown/link-policy";
import { parseCodeBlockMeta } from "@/lib/markdown/parse-code-block-meta";
import { MermaidBlock } from "../blocks/MermaidBlock";
import { MarkdownCodeBlock } from "../MarkdownCodeBlock";
import { MarkdownPre } from "../MarkdownPre";
import { MarkdownTableContainer } from "../MarkdownTableContainer";
import type {
  MarkdownPresetConfig,
  MarkdownPresetComponentContext,
} from "../markdown-types";
import { parseWidgetFence } from "@/lib/markdown/parse-widget-fence";
import { MarkdownWidgetRenderer } from "../MarkdownWidgetRenderer";

const LANGUAGE_CLASS_RE = /(?:^|\s)language-([^\s]+)/;

function createBlogComponents(ctx: MarkdownPresetComponentContext): Components {
  // ctx 的字段始终是最新值，必须在渲染时读取，不能提前解构
  return {
    code: ({ className, children, ...props }) => {
      const match = LANGUAGE_CLASS_RE.exec(className || "");
      const isCodeBlock = match;

      if (!isCodeBlock) {
        return (
          <code className="inline-code" {...props}>
            {children}
          </code>
        );
      }

      const language = match[1];
      const meta = (props as Record<string, unknown>)["data-meta"] as
        | string
        | undefined;
      const { title, highlightLines } = parseCodeBlockMeta(meta);
      const rawCode = String(children);

      // Widget 代码块识别
      if (
        ctx.widgetRegistry &&
        (language === "qv-widget" || language?.startsWith("qv:"))
      ) {
        const invocation = parseWidgetFence(language, meta, rawCode);
        if (invocation) {
          return (
            <MarkdownWidgetRenderer
              invocation={invocation}
              registry={ctx.widgetRegistry}
              context={ctx.widgetContext ?? {}}
            />
          );
        }
      }

      if (language === "mermaid") {
        return (
          <MermaidBlock
            stickyLineNumbers={ctx.codeBlock.stickyLineNumbers}
            colorTheme={ctx.codeBlock.colorTheme}
            customTheme={ctx.codeBlock.customTheme}
            showContainerShadow={ctx.codeBlock.mermaidShowShadow}
            labels={ctx.labels.mermaid}
          >
            {rawCode}
          </MermaidBlock>
        );
      }

      return (
        <MarkdownCodeBlock
          className="my-6 sm:my-8"
          filename={title}
          language={language}
          code={rawCode}
          isDark={ctx.isDarkRef.current}
          colorTheme={ctx.codeBlock.colorTheme}
          customTheme={ctx.codeBlock.customTheme}
          displayMode={ctx.codeBlock.displayMode}
          maxLines={ctx.codeBlock.maxLines}
          maxHeight={ctx.codeBlock.maxHeight}
          stickyLineNumbers={ctx.codeBlock.stickyLineNumbers}
          highlightLines={highlightLines}
          showLineNumbers={12}
          labels={ctx.labels}
        />
      );
    },

    pre: ({ children }) => <MarkdownPre>{children}</MarkdownPre>,

    h1: ({ node, children, ...props }) => {
      const text = String(children);
      const id = ctx.getHeadingId(text, node);
      return (
        <h1
          id={id}
          className="scroll-m-20 text-4xl font-bold tracking-tight mt-12 mb-6 break-words"
          {...props}
        >
          {children}
        </h1>
      );
    },
    h2: ({ node, children, ...props }) => {
      const text = String(children);
      const id = ctx.getHeadingId(text, node);
      return (
        <h2
          id={id}
          className="scroll-m-20 text-3xl font-semibold tracking-tight mt-10 mb-4 border-b pb-2 break-words"
          {...props}
        >
          {children}
        </h2>
      );
    },
    h3: ({ node, children, ...props }) => {
      const text = String(children);
      const id = ctx.getHeadingId(text, node);
      return (
        <h3
          id={id}
          className="scroll-m-20 text-2xl font-semibold tracking-tight mt-8 mb-4 break-words"
          {...props}
        >
          {children}
        </h3>
      );
    },
    h4: ({ node, children, ...props }) => {
      const text = String(children);
      const id = ctx.getHeadingId(text, node);
      return (
        <h4
          id={id}
          className="scroll-m-20 text-xl font-semibold tracking-tight mt-6 mb-3 break-words"
          {...props}
        >
          {children}
        </h4>
      );
    },

    p: ({ children, ...props }) => (
      <p className="leading-7 my-4 text-muted-foreground break-words" {...props}>
        {children}
      </p>
    ),

    a: ({ children, href, ...props }) => (
      <a
        href={href}
        className="text-primary hover:underline font-medium"
        {...getSafeLinkProps(href, ctx.securityProfile)}
        {...props}
      >
        {children}
      </a>
    ),

    img: ({ node, src, alt, ...props }) => {
      void node;
      return (
        <ImageViewer
          hoverScale={1.05}
          labels={ctx.labels.imageViewer}
          src={src}
          alt={alt}
          {...props}
        />
      );
    },

    ul: ({ children, ...props }) => (
      <ul className="my-6 ml-6 list-disc [&>li]:mt-2" {...props}>
        {children}
      </ul>
    ),
    ol: ({ children, ...props }) => (
      <ol className="my-6 ml-6 list-decimal [&>li]:mt-2" {...props}>
        {children}
      </ol>
    ),
    li: ({ children, ...props }) => (
      <li className="leading-7" {...props}>
        {children}
      </li>
    ),

    blockquote: ({ children, ...props }) => (
      <blockquote
        className="mt-6 border-l-4 border-primary pl-6 italic text-muted-foreground"
        {...props}
      >
        {children}
      </blockquote>
    ),

    table: ({ children, ...props }) => (
      <MarkdownTableContainer className="my-6">
        <table
          data-slot="table"
          className="w-full min-w-[520px] caption-bottom text-sm"
          {...props}
        >
          {children}
        </table>
      </MarkdownTableContainer>
    ),
    thead: ({ children, ...props }) => (
      <TableHeader className="bg-muted/40" {...props}>
        {children}
      </TableHeader>
    ),
    tbody: ({ children, ...props }) => (
      <TableBody {...props}>{children}</TableBody>
    ),
    tr: ({ children, ...props }) => (
      <TableRow {...props}>{children}</TableRow>
    ),
    th: ({ children, ...props }) => (
      <TableHead
        className="h-11 px-4 font-semibold whitespace-normal"
        {...props}
      >
        {children}
      </TableHead>
    ),
    td: ({ children, ...props }) => (
      <TableCell className="px-4 py-3 whitespace-normal" {...props}>
        {children}
      </TableCell>
    ),

    hr: (props) => <hr className="my-8 border-border" {...props} />,

    strong: ({ children, ...props }) => (
      <strong className="font-bold" {...props}>
        {children}
      </strong>
    ),
    em: ({ children, ...props }) => (
      <em className="italic" {...props}>
        {children}
      </em>
    ),
  };
}

export const blogPreset: MarkdownPresetConfig = {
  mode: "blog",
  density: "article",
  securityProfile: "trusted",
  enableRawHtml: true,
  enableHeadingIds: true,
  codeBlock: {
    displayMode: undefined,
    maxLines: 15,
    stickyLineNumbers: true,
    colorTheme: "github",
    mermaidShowShadow: false,
  },
  createComponents: createBlogComponents,
};
