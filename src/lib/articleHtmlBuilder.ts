export interface GeneratedArticleData {
  generatorVersion: 'openai-v1';
  articleId: string;
  finalTitle: string;
  mo9adima: string;
  storyParts: [string, string, string];
  nasai7: string;
  khatima: string;
  adsenseCodes: [string, string, string, string];
}

function escapeHtml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatParagraphs(text: string): string {
  return String(text || '')
    .split('\n')
    .filter((p) => p.trim())
    .map((p) => `<p>${escapeHtml(p.trim())}</p>`)
    .join('\n');
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paragraphs = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.trim() === '') {
      lines.push('');
      continue;
    }

    const words = para.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        currentLine = candidate;
      } else {
        if (currentLine) {
          lines.push(currentLine);
          currentLine = '';
        }
        // Handle unusually long unbroken words
        if (ctx.measureText(word).width > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          currentLine = chunk;
        } else {
          currentLine = word;
        }
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  return lines.length > 0 ? lines : [' '];
}

/**
 * Renders one story part card to an optimized Base64 JPG image matching
 * Story to AdSense Article Converter's exact Optimized mode:
 * - Logical card: 800px width, padding 20px, white background, black Arial 32px, lineHeight 1.7
 * - Output scale: 0.875 (700px wide), JPEG quality 0.75
 */
function renderStoryPartCardJpg(text: string): { url: string; width: number; height: number } {
  const LOGICAL_WIDTH = 800;
  const SCALE = 0.875; // 800 * 0.875 = 700px wide
  const PADDING = 20;
  const FONT_SIZE = 32;
  const LINE_HEIGHT = Math.round(FONT_SIZE * 1.7); // 54px
  const FONT = `${FONT_SIZE}px Arial, sans-serif`;

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('Unable to initialize canvas for story image generation.');
  }
  measureCtx.font = FONT;

  const contentWidth = LOGICAL_WIDTH - PADDING * 2;
  const lines = wrapLines(measureCtx, text, contentWidth);
  const logicalHeight = Math.max(120, PADDING * 2 + lines.length * LINE_HEIGHT);

  const outputWidth = Math.round(LOGICAL_WIDTH * SCALE);
  const outputHeight = Math.round(logicalHeight * SCALE);

  const canvas = document.createElement('canvas');
  canvas.width = outputWidth;
  canvas.height = outputHeight;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to draw story image card.');
  }

  // White background (required for JPEG)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outputWidth, outputHeight);

  // Scale drawing coordinate space to exact 800px logical layout
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#000000';
  ctx.font = FONT;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  const verticalOffset = Math.round((LINE_HEIGHT - FONT_SIZE) / 2);
  let y = PADDING + verticalOffset;
  for (const line of lines) {
    if (line) {
      ctx.fillText(line, PADDING, y);
    }
    y += LINE_HEIGHT;
  }

  const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
  return {
    url: dataUrl,
    width: outputWidth,
    height: outputHeight,
  };
}

/**
 * Builds the EXACT Optimized AdSense Article HTML with 3 Base64 JPG story cards
 * and AdSense Codes 1–4 injected (matching processStoryItem Step 6 in optimized mode).
 */
export function buildOptimizedArticleHtml(article: GeneratedArticleData): string {
  const capturedImages = article.storyParts.map((part) => renderStoryPartCardJpg(part));
  const resolvedId = (article.articleId || '').trim();
  const safeTitle = escapeHtml(article.finalTitle);
  const safeId = escapeHtml(resolvedId);

  const htmlTemplate = `
<style>
.article-container { max-width: 800px; margin: 0 auto; font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
h1 { text-align: center; margin-bottom: 20px; color: #111; }
h3 { margin-top: 40px; color: #222; }
p { margin-bottom: 20px; }
</style>

<div class="article-container">
<h1 style="margin-bottom: 5px;">${safeTitle}</h1>
${resolvedId ? `<div style="text-align: center; font-weight: bold; font-size: 14px; color: #666; margin-bottom: 30px;">ID: ${safeId}</div>` : ''}

ADSENSE_CODE_1

${formatParagraphs(article.mo9adima)}

${capturedImages
  .map((img, idx) => {
    return `
<div style="text-align: center; margin-top: 40px; font-weight: bold; color: #444; font-size: 14px; text-transform: uppercase; letter-spacing: 1px;">STORY PART ${idx + 1}</div>
<img class="story-image" 
     src="${img.url}" 
     width="${img.width}" 
     height="${img.height}" 
     alt="story_image_${idx + 1}.jpg"
     style="max-width:100%;height:auto;display:block;margin:10px auto 40px auto;border-radius:8px;">
${idx < 4 ? `ADSENSE_CODE_${idx + 2}` : ''}`;
  })
  .join('\n')}

<h3>Life Advice</h3>
${formatParagraphs(article.nasai7)}

<h3>Conclusion</h3>
${formatParagraphs(article.khatima)}
</div>
`.trim();

  let finalHtml = htmlTemplate;
  const codes = Array.isArray(article.adsenseCodes) ? article.adsenseCodes : [];
  codes.slice(0, 4).forEach((code, index) => {
    const placeholder = `ADSENSE_CODE_${index + 1}`;
    if (typeof code === 'string' && code.trim()) {
      finalHtml = finalHtml.replaceAll(placeholder, code.trim());
    }
  });

  return finalHtml;
}
