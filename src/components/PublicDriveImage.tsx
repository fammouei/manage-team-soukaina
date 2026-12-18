import React, { useEffect, useState } from 'react';
import { AlertCircle, Maximize2, RefreshCw, X } from 'lucide-react';
import { getWorkspaceAccessToken } from '../lib/firebase';

interface PublicDriveImageProps {
  driveFileId: string;
  imageRaw: string;
  postId: string;
  googleTokenTick?: number;
  onImageError?: (reason: string) => void;
  onImageSuccess?: () => void;
  onNeedPrivateAuth?: () => void;
}

export const PublicDriveImage: React.FC<PublicDriveImageProps> = ({
  driveFileId,
  imageRaw,
  postId,
  googleTokenTick = 0,
  onImageError,
  onImageSuccess,
  onNeedPrivateAuth,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isPrivateError, setIsPrivateError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    const loadImage = async () => {
      setErrorText(null);
      setIsPrivateError(false);
      setObjectUrl(null);

      if (!imageRaw) {
        const msg = 'No image link was provided for this post in the Image column.';
        setErrorText(msg);
        onImageError?.(msg);
        return;
      }

      setLoading(true);
      try {
        const headers: Record<string, string> = {};
        const token = getWorkspaceAccessToken();
        if (token) {
          headers['X-Google-Access-Token'] = token;
        }

        let endpoint = '';
        if (driveFileId) {
          endpoint = `/api/drive/public-image/${encodeURIComponent(driveFileId)}`;
        } else if (imageRaw.startsWith('https://')) {
          endpoint = `/api/public-external-image?url=${encodeURIComponent(imageRaw)}`;
        } else {
          throw new Error('Invalid image link format in the Image column.');
        }

        const res = await fetch(endpoint, { headers });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
          if (body.code === 'DRIVE_IMAGE_PRIVATE' && active) {
            setIsPrivateError(true);
          }
          throw new Error(body.error || `Unable to load image (HTTP ${res.status}).`);
        }

        const blob = await res.blob();
        if (!blob.type.startsWith('image/')) {
          throw new Error('The linked Drive file is not a valid image.');
        }

        createdUrl = URL.createObjectURL(blob);
        if (active) {
          setObjectUrl(createdUrl);
          setLoading(false);
          onImageSuccess?.();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to retrieve image from Google Drive.';
        if (active) {
          setErrorText(msg);
          setLoading(false);
          onImageError?.(msg);
        }
      }
    };

    void loadImage();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [driveFileId, imageRaw, retryTick, googleTokenTick]);

  return (
    <div className="w-full">
      {loading && (
        <div className="w-full min-h-[300px] sm:min-h-[380px] rounded-xl bg-slate-100 border border-slate-200 flex flex-col items-center justify-center gap-3 p-6">
          <div className="w-7 h-7 border-2 border-slate-300 border-t-blue-600 rounded-full animate-spin" />
          <p className="text-sm text-slate-600">Loading original image from Google Drive...</p>
        </div>
      )}

      {!loading && errorText && (
        <div className="w-full min-h-[260px] rounded-xl bg-red-50/70 border border-red-200 flex flex-col items-center justify-center text-center p-6 sm:p-8">
          <AlertCircle className="w-8 h-8 text-red-600 mb-2.5" />
          <p className="text-sm font-semibold text-red-900">Original Image Unavailable</p>
          <p className="text-xs sm:text-sm text-red-800/90 max-w-md mt-1.5 leading-relaxed">
            {errorText}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => setRetryTick((t) => t + 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-900 bg-white border border-red-300 rounded-lg hover:bg-red-50 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
            {isPrivateError && onNeedPrivateAuth && (
              <button
                type="button"
                onClick={onNeedPrivateAuth}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
              >
                Authorize Private Drive Access
              </button>
            )}
          </div>
        </div>
      )}

      {!loading && !errorText && objectUrl && (
        <div className="relative rounded-xl overflow-hidden border border-slate-200 bg-slate-50 flex items-center justify-center min-h-[280px] sm:min-h-[380px] p-2">
          <img
            src={objectUrl}
            alt={`Original post image for ${postId}`}
            referrerPolicy="no-referrer"
            onClick={() => setLightboxOpen(true)}
            className="max-w-full max-h-[60vh] object-contain rounded-lg cursor-zoom-in"
          />
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900/80 rounded-lg hover:bg-slate-900 transition-colors"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Full Preview
          </button>
        </div>
      )}

      {lightboxOpen && objectUrl && (
        <div
          onClick={() => setLightboxOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setLightboxOpen(false)}
            aria-label="Close full preview"
            className="fixed top-4 right-4 p-2.5 rounded-lg bg-white/10 text-white hover:bg-white/20 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={objectUrl}
            alt={`Original post image for ${postId}`}
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-w-[94vw] max-h-[92vh] object-contain rounded-lg"
          />
        </div>
      )}
    </div>
  );
};
