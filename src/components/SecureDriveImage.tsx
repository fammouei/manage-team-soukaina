import React, { useEffect, useState } from 'react';
import { AlertCircle, Maximize2, RefreshCw, X } from 'lucide-react';
import { getFirebaseIdToken, getWorkspaceAccessToken } from '../lib/firebase';
import type { ImageStatus } from '../types';

interface SecureDriveImageProps {
  driveFileId: string;
  imageRaw: string;
  imageStatus: ImageStatus;
  imageError?: string;
  assignmentId?: string;
  postId: string;
  compact?: boolean;
  onImageLoadError?: (reason: string) => void;
}

export const SecureDriveImage: React.FC<SecureDriveImageProps> = ({
  driveFileId,
  imageRaw,
  imageStatus,
  imageError,
  assignmentId,
  postId,
  compact = false,
  onImageLoadError,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    const loadOriginalImage = async () => {
      setErrorText(null);
      setObjectUrl(null);

      if (!imageRaw || imageStatus === 'missing') {
        const msg = imageError || 'No image link or Google Drive file was provided for this post.';
        setErrorText(msg);
        return;
      }

      if (!driveFileId && imageStatus === 'error') {
        setErrorText(imageError || 'Invalid image link in Google Sheets.');
        return;
      }

      setLoading(true);
      try {
        const idToken = await getFirebaseIdToken();
        const headers: Record<string, string> = {
          Authorization: `Bearer ${idToken}`,
        };
        const adminGoogleToken = getWorkspaceAccessToken();
        if (adminGoogleToken) {
          headers['X-Google-Access-Token'] = adminGoogleToken;
        }

        let endpoint = '';
        if (driveFileId) {
          const qs = assignmentId ? `?assignmentId=${encodeURIComponent(assignmentId)}` : '';
          endpoint = `/api/drive/image/${encodeURIComponent(driveFileId)}${qs}`;
        } else if (imageRaw.startsWith('https://')) {
          const params = new URLSearchParams({ url: imageRaw });
          if (assignmentId) params.set('assignmentId', assignmentId);
          endpoint = `/api/external-image?${params.toString()}`;
        } else {
          throw new Error(imageError || 'Unsupported image reference in spreadsheet.');
        }

        const res = await fetch(endpoint, { headers });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `Failed to retrieve image (HTTP ${res.status}).`);
        }

        const blob = await res.blob();
        if (!blob.type.startsWith('image/')) {
          throw new Error('The retrieved file is not a valid image.');
        }

        createdUrl = URL.createObjectURL(blob);
        if (active) {
          setObjectUrl(createdUrl);
          setLoading(false);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to load image from Google Drive.';
        if (active) {
          setErrorText(msg);
          setLoading(false);
          if (onImageLoadError) {
            onImageLoadError(msg);
          }
        }
      }
    };

    void loadOriginalImage();

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [driveFileId, imageRaw, imageStatus, imageError, assignmentId, retryTick]);

  if (compact) {
    if (loading) {
      return <div className="w-14 h-14 rounded-md bg-slate-100 border border-slate-200 animate-pulse shrink-0" />;
    }
    if (errorText || !objectUrl) {
      return (
        <div
          title={errorText || 'Image unavailable'}
          className="w-14 h-14 rounded-md bg-red-50 border border-red-200 flex items-center justify-center text-red-600 shrink-0"
        >
          <AlertCircle className="w-4 h-4" />
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={() => setLightboxOpen(true)}
        className="w-14 h-14 rounded-md overflow-hidden border border-slate-200 bg-slate-100 shrink-0 hover:border-blue-500 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600"
        title={`Preview image for Post ${postId}`}
      >
        <img
          src={objectUrl}
          alt={`Original Drive image for post ${postId}`}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
        {lightboxOpen && (
          <div
            onClick={(e) => {
              e.stopPropagation();
              setLightboxOpen(false);
            }}
            className="fixed inset-0 z-50 bg-slate-950/85 flex items-center justify-center p-4"
          >
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              aria-label="Close full image preview"
              className="fixed top-4 right-4 p-2.5 rounded-lg bg-white/10 text-white hover:bg-white/20 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={objectUrl}
              alt={`Original Drive image for post ${postId}`}
              referrerPolicy="no-referrer"
              onClick={(e) => e.stopPropagation()}
              className="max-w-[92vw] max-h-[90vh] object-contain rounded-lg"
            />
          </div>
        )}
      </button>
    );
  }

  return (
    <div className="w-full">
      {loading && (
        <div className="w-full min-h-[340px] lg:min-h-[480px] rounded-xl bg-slate-100 border border-slate-200 flex flex-col items-center justify-center gap-3 p-6">
          <div className="w-8 h-8 border-2 border-slate-300 border-t-blue-600 rounded-full animate-spin" />
          <p className="text-sm text-slate-600">Retrieving original image from Google Drive...</p>
        </div>
      )}

      {!loading && errorText && (
        <div className="w-full min-h-[320px] lg:min-h-[440px] rounded-xl bg-red-50/70 border border-red-200 flex flex-col items-center justify-center text-center p-8">
          <AlertCircle className="w-9 h-9 text-red-600 mb-3" />
          <h3 className="text-base font-semibold text-red-900">Original Image Unavailable</h3>
          <p className="text-sm text-red-800/90 max-w-md mt-2 leading-relaxed">{errorText}</p>
          <button
            type="button"
            onClick={() => setRetryTick((t) => t + 1)}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-red-900 bg-white border border-red-300 rounded-lg hover:bg-red-50 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Retry Loading Image
          </button>
        </div>
      )}

      {!loading && !errorText && objectUrl && (
        <div className="relative group rounded-xl overflow-hidden border border-slate-200 bg-slate-100/80 flex items-center justify-center min-h-[340px] lg:min-h-[500px]">
          <img
            src={objectUrl}
            alt={`Original post image for ID ${postId}`}
            referrerPolicy="no-referrer"
            onClick={() => setLightboxOpen(true)}
            className="w-full max-h-[68vh] object-contain cursor-zoom-in"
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
            alt={`Original post image for ID ${postId}`}
            referrerPolicy="no-referrer"
            onClick={(e) => e.stopPropagation()}
            className="max-w-[94vw] max-h-[92vh] object-contain rounded-lg"
          />
        </div>
      )}
    </div>
  );
};
