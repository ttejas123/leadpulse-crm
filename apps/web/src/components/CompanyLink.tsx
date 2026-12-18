import { Link } from 'react-router-dom';

export const companyHref = (name: string) => `/app/companies/${encodeURIComponent(name.trim())}`;

/** A company name linking to its Companies page, or a dash when there is no company. */
export function CompanyLink({ name, className }: { name?: string; className?: string }) {
  if (!name?.trim()) return <span className="muted">—</span>;
  return (
    <Link to={companyHref(name)} className={className}>
      {name}
    </Link>
  );
}
