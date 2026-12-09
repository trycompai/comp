import type { ComponentProps } from "react";

/** Only same-origin relative paths; protocol-relative (`//host`) and absolute URLs are refused. */
export function isAllowedImageSrc(src: unknown): src is string {
  if (typeof src !== "string") return false;
  return src.startsWith("/") && !src.startsWith("//") && !src.startsWith("/\\");
}

/**
 * Model replies can carry text injected by third parties, and a remote image
 * would let the browser send data to any host. Remote images render as their
 * alt text instead, so no request leaves the page.
 */
export function SafeMarkdownImage({
  src,
  alt,
  node: _node,
  ...props
}: ComponentProps<"img"> & { node?: unknown }) {
  if (!isAllowedImageSrc(src)) {
    return alt ? <span>{alt}</span> : null;
  }
  return <img src={src} alt={alt ?? ""} {...props} />;
}
