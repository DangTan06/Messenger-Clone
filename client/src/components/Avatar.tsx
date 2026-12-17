import { useEffect, useState } from 'react';
import { getAuthenticatedMediaUrl } from '../api/media';
import { getInitials } from '../utils/format';
import { BotIcon, UsersIcon } from './Icons';

interface AvatarProps {
  name: string;
  seed?: string;
  avatarAttachmentId?: string | null;
  size?: 'sm' | 'md' | 'lg';
  isOnline?: boolean;
  isSystem?: boolean;
  isGroup?: boolean;
  ringClass?: string;
}

const TONE_CLASSES = [
  'bg-blue-600 text-white',
  'bg-teal-600 text-white',
  'bg-indigo-600 text-white',
  'bg-emerald-600 text-white',
  'bg-amber-600 text-white',
  'bg-rose-600 text-white',
];

function pickTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % TONE_CLASSES.length;
  return TONE_CLASSES[index] ?? TONE_CLASSES[0]!;
}

const SIZE_MAP = {
  sm: { box: 'h-8 w-8 text-xs', icon: 'h-4 w-4', dot: 'h-2.5 w-2.5' },
  md: { box: 'h-10 w-10 text-sm', icon: 'h-5 w-5', dot: 'h-3 w-3' },
  lg: { box: 'h-16 w-16 text-xl', icon: 'h-8 w-8', dot: 'h-3.5 w-3.5' },
} as const;

export function Avatar({
  name,
  seed,
  avatarAttachmentId = null,
  size = 'md',
  isOnline = false,
  isSystem = false,
  isGroup = false,
  ringClass = 'ring-white dark:ring-slate-900',
}: AvatarProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!avatarAttachmentId || isSystem || isGroup) {
      setImageUrl(null);
      return;
    }

    void getAuthenticatedMediaUrl(avatarAttachmentId).then((url) => {
      if (active) setImageUrl(url);
    });

    return () => {
      active = false;
    };
  }, [avatarAttachmentId, isSystem, isGroup]);

  const dims = SIZE_MAP[size];
  const colorClass = isSystem
    ? 'bg-slate-900 text-white dark:bg-blue-500 dark:text-white'
    : isGroup
      ? 'bg-indigo-600 text-white'
      : pickTone(seed ?? name);

  return (
    <div className="relative inline-flex shrink-0">
      {imageUrl ? (
        <img
          src={imageUrl}
          alt={name}
          className={`rounded-full object-cover select-none ${dims.box}`}
        />
      ) : (
        <div
          className={`flex items-center justify-center rounded-full font-semibold select-none ${dims.box} ${colorClass}`}
        >
          {isSystem ? (
            <BotIcon className={dims.icon} />
          ) : isGroup ? (
            <UsersIcon className={dims.icon} />
          ) : (
            getInitials(name)
          )}
        </div>
      )}
      {isOnline && !isGroup && (
        <span
          aria-label="Đang hoạt động"
          className={`absolute right-0 bottom-0 rounded-full bg-emerald-500 ring-2 ${dims.dot} ${ringClass}`}
        />
      )}
    </div>
  );
}
