import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

export function OfflineBanner() {
  const [online, setOnline] = useState(() => navigator.onLine);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (online) return null;

  return (
    <div className="no-print sticky top-0 z-50 flex items-center justify-center gap-2 bg-[#F0B010] px-4 py-2 text-sm font-semibold text-[#101020] shadow-sm">
      <WifiOff className="h-4 w-4 shrink-0" />
      <span>No internet connection. Live connection is required to view or save bills.</span>
    </div>
  );
}
