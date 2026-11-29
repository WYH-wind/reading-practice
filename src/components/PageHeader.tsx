import type { ReactNode } from "react";

export default function PageHeader({
  title,
  subtitle,
  details,
  actions,
  level = "h1",
}: {
  title: string;
  subtitle?: ReactNode;
  details?: ReactNode;
  actions?: ReactNode;
  level?: "h1" | "h2";
}) {
  const Title = level;
  return (
    <header className="page-head">
      <div className="page-heading">
        <Title className="page-title">{title}</Title>
        {subtitle && <p className="page-sub">{subtitle}</p>}
        {details}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}
