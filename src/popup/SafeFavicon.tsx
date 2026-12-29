import { Globe } from 'lucide-react';
import { useState } from 'react';
import styles from './PopupApp.module.css';

function isSafeIconUrl(url: string | undefined): url is string {
  if (!url) return false;
  return url.startsWith('https://') || url.startsWith('data:image/');
}

export function SafeFavicon({ url, size }: { url: string | undefined; size: number }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!isSafeIconUrl(url) || failedUrl === url) {
    return <Globe size={size} aria-hidden="true" />;
  }
  return (
    <img
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      className={styles.favicon}
      onError={() => setFailedUrl(url)}
    />
  );
}
