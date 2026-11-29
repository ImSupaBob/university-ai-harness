import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";

export function navigate(path: string) {
  if (location.pathname !== path) history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function Link({ href, onClick, ...props }: ComponentProps<"a">) {
  return <a href={href} {...props} onClick={(event) => {
    onClick?.(event);
    if (!href || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  }} />;
}

export function Notice({ children, kind = "info" }: { children: ReactNode; kind?: "info" | "error" | "success" }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (kind === "error") ref.current?.focus();
  }, [children, kind]);
  return <div ref={ref} className={"notice " + kind} role={kind === "error" ? "alert" : "status"} tabIndex={kind === "error" ? -1 : undefined}>{children}</div>;
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function Heading({ title, text, actions }: { title: string; text?: string; actions?: ReactNode }) {
  return <div className="heading"><div><h1>{title}</h1>{text && <p>{text}</p>}</div>{actions && <div className="actions">{actions}</div>}</div>;
}

export function Panel({ title, children }: { title?: string; children: ReactNode }) {
  return <section className="panel">{title && <h2>{title}</h2>}{children}</section>;
}

export function Empty({ title, text }: { title: string; text: string }) {
  return <div className="empty"><h2>{title}</h2><p>{text}</p></div>;
}
