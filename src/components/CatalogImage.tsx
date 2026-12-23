import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import { getCatalogImageUrl } from '../lib/storage';

export function CatalogImage({
  path,
  alt,
  className = 'h-12 w-12 rounded-lg border border-slate-200 bg-slate-50 object-cover',
}: {
  path: string | null | undefined;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (!path?.trim()) {
      setUrl(null);
      return;
    }
    void getCatalogImageUrl(path).then((resolved) => {
      if (alive) setUrl(resolved);
    });
    return () => {
      alive = false;
    };
  }, [path]);

  if (!url) {
    return (
      <div
        className={`flex shrink-0 items-center justify-center border border-dashed border-slate-300 bg-slate-50 text-slate-400 ${className}`}
        aria-label={alt}
      >
        <Package className="h-4 w-4" />
      </div>
    );
  }

  return <img src={url} alt={alt} className={`shrink-0 ${className}`} loading="lazy" />;
}
