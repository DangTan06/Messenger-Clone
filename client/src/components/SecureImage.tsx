import { useEffect, useState } from 'react';
import { downloadAuthenticatedAttachment, getAuthenticatedMediaUrl } from '../api/media';
import { DownloadIcon } from './Icons';

interface SecureImageProps {
  attachmentId: string;
  originalName: string;
  isMine: boolean;
}

export function SecureImage({ attachmentId, originalName, isMine }: SecureImageProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    void getAuthenticatedMediaUrl(attachmentId).then((resolved) => {
      if (!active) return;
      if (resolved) setUrl(resolved);
      else setFailed(true);
    });
    return () => {
      active = false;
    };
  }, [attachmentId]);

  if (failed) {
    return (
      <div
        className={`rounded-xl px-3 py-2 text-xs ${
          isMine ? 'bg-blue-700/60 text-blue-100' : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
        }`}
      >
        Không thể tải hình ảnh ({originalName})
      </div>
    );
  }

  if (!url) {
    return (
      <div className="h-44 w-56 animate-pulse rounded-xl bg-slate-200/80 dark:bg-slate-700/80" />
    );
  }

  return (
    <div className="group/img relative overflow-hidden rounded-xl">
      <img
        src={url}
        alt={originalName}
        className="max-h-72 max-w-full rounded-xl object-cover"
      />
      <button
        type="button"
        onClick={() => void downloadAuthenticatedAttachment(attachmentId, originalName)}
        title={`Tải ảnh ${originalName}`}
        aria-label={`Tải ảnh ${originalName}`}
        className="absolute right-2 bottom-2 flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900/70 text-white opacity-0 transition group-hover/img:opacity-100 hover:bg-slate-900 focus:opacity-100"
      >
        <DownloadIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
