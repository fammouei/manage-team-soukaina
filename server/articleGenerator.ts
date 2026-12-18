import crypto from 'crypto';
import OpenAI from 'openai';
import { readArticleConfig, resolveServerOpenAiKey } from './articleConfig';

export interface StoryData {
  title: string;
  mo9adima: string;
  story: string;
  nasai7: string;
  khatima: string;
}

export interface SafetyReportItem {
  original: string;
  replacement: string;
}

export interface ComplianceResult {
  cleanStory: string;
  changes: SafetyReportItem[];
}

export interface GeneratedArticlePayload {
  generatorVersion: 'openai-v1';
  articleId: string;
  finalTitle: string;
  mo9adima: string;
  storyParts: [string, string, string];
  nasai7: string;
  khatima: string;
  adsenseCodes: [string, string, string, string];
}

const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 1500;

function safeParseAiJson<T>(rawContent: string): T {
  const cleaned = String(rawContent || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

function generateFallbackCdId(): string {
  const num = crypto.randomInt(0, 10000);
  return `CD${String(num).padStart(4, '0')}`;
}

function isAuthError(err: unknown): boolean {
  const e = err as { status?: number; message?: string };
  return e?.status === 401 || /invalid.*api key|incorrect api key/i.test(e?.message || '');
}

/**
 * Step 1: AdSense Compliance Filter & Broken-Line Reconstruction
 * Exact prompt and model behavior from Story to AdSense Article Converter.
 */
async function runAdSenseComplianceFilter(
  openai: OpenAI,
  model: string,
  inputStory: string
): Promise<ComplianceResult> {
  try {
    const response = await openai.chat.completions.create({
      model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: `You are an expert editor specialized in Google AdSense policy compliance and text reconstruction.

Your task is to review a story, make it 100% compliant with Google AdSense policies, and fix any formatting issues caused by image row detection.

Instructions:
1. AdSense Compliance:
   - Detect any content that may violate AdSense policies (profanity, explicit sexual content, violence, hate speech, illegal activities, harassment, shocking or disturbing descriptions).
   - Rewrite ONLY the problematic parts using safe, neutral, advertiser-friendly language.

2. Text Reconstruction (Fixing Broken Lines):
   - The input text is often broken because each row of an image was detected as a separate line.
   - Merge split lines into complete sentences.
   - Combine rows that belong to the same sentence.
   - Remove unnecessary line breaks created by image row detection.
   - Rebuild the text as normal, natural, and readable paragraphs.
   - Only create a new line if there is a real paragraph break.

   Example of Broken Text:
   I'm
   not even kidding; she is open to it whenever,
   and most
   times wants it even more than I do.

   Correct Result:
   I'm not even kidding; she is open to it whenever, and most times wants it even more than I do.

3. General Rules:
   - Keep the original story structure and meaning.
   - Do NOT change the original words or meaning of the story (except for safety compliance).
   - Do NOT summarize or remove sections.

Return a JSON object with:
1. 'cleanStory': The full rewritten and reconstructed story.
2. 'changes': An array of objects, each with 'original' and 'replacement' fields, documenting every word or sentence that was changed for AdSense compliance. If no changes were needed, return an empty array.

IMPORTANT RULE:
Return ONLY the final clean story text and the list of changes in the specified JSON format.
Do NOT include explanations.`,
        },
        {
          role: 'user',
          content: inputStory,
        },
      ],
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('No content received from OpenAI');
    const parsed = safeParseAiJson<ComplianceResult>(content);
    if (!parsed?.cleanStory || !String(parsed.cleanStory).trim()) {
      return { cleanStory: inputStory, changes: [] };
    }
    return {
      cleanStory: String(parsed.cleanStory),
      changes: Array.isArray(parsed.changes) ? parsed.changes : [],
    };
  } catch (err) {
    if (isAuthError(err)) throw err;
    console.error('AdSense Compliance Filter error:', err);
    return { cleanStory: inputStory, changes: [] };
  }
}

/**
 * Step 2: Story Structure Generation (title, mo9adima, story, nasai7, khatima)
 * Exact prompt and retry logic from Story to AdSense Article Converter.
 */
async function generateStoryStructure(
  openai: OpenAI,
  model: string,
  cleanStory: string,
  retryCount = 0
): Promise<StoryData> {
  try {
    const response = await openai.chat.completions.create({
      model,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You are a professional content creator. You convert stories into AdSense-safe article structures. You must return a JSON object with the following fields: title (string), mo9adima (short intro string), story (the full cleaned story string), nasai7 (life advice string), khatima (positive conclusion string).',
        },
        {
          role: 'user',
          content: `Convert this story into an AdSense-safe article structure. 
          
          TASK:
          1. Return the full cleaned STORY in the 'story' field. 
          IMPORTANT: You MUST use the text from the STORY provided below exactly as it is. Do not rewrite or change the wording of the story during cleaning.
          
          2. Generate a catchy title based on the story.
          3. Generate a short neutral introduction (Mo9adima).
          
          4. Generate a VERY DETAILED and thoughtful life advice/reflection section (Nasai7) inspired by the story. 
          This section must be long (at least 3-4 paragraphs) and cover:
          - Mental health and emotional well-being (stress, anxiety, trauma, depression).
          - Healthy coping strategies (communication, self-reflection, boundaries, self-care).
          - The importance of seeking help from qualified professionals like licensed therapists or counselors for serious situations.
          - The importance of understanding legal rights in cases of conflict or serious incidents, suggesting consultation with a qualified lawyer or legal advisor.
          - The tone must be supportive, educational, and thoughtful. Do NOT provide medical diagnoses or specific legal instructions.
          
          5. Generate a thoughtful and meaningful conclusion (Khatima) that:
          - Summarizes the main lessons and encourages reflection on emotional well-being and personal growth.
          - Highlights how difficult experiences affect mental health and reminds readers that psychological well-being is essential.
          - Encourages seeking support from trusted individuals or qualified professionals (therapists, counselors, mental health specialists).
          - Briefly mentions the importance of understanding legal rights in complex situations, suggesting consultation with legal professionals or lawyers.
          - Maintains a positive, supportive, and encouraging tone, leaving the reader with hope and awareness.
          - Avoids medical diagnoses or specific legal instructions.
          
          STORY:
          ${cleanStory}`,
        },
      ],
    });

    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('No content received from OpenAI');

    const parsed = safeParseAiJson<StoryData>(content);
    if (!parsed || !parsed.story || !String(parsed.story).trim()) {
      throw new Error('Incomplete story JSON returned by OpenAI');
    }
    return parsed;
  } catch (err) {
    if (!isAuthError(err) && retryCount < MAX_RETRIES) {
      const delay = INITIAL_BACKOFF_MS * Math.pow(2, retryCount);
      await new Promise((resolve) => setTimeout(resolve, delay));
      return generateStoryStructure(openai, model, cleanStory, retryCount + 1);
    }
    throw err;
  }
}

/**
 * Step 3: Rewrite Story Title (short, impactful, high RPM, AdSense-safe)
 * Exact prompt and retry logic from Story to AdSense Article Converter.
 */
async function rewriteStoryTitle(
  openai: OpenAI,
  model: string,
  title: string,
  storyContext = ''
): Promise<string> {
  const cleanInputTitle = (title || '')
    .trim()
    .replace(/^(?:CD\d+|ID)\s*[-–—:]\s*/i, '')
    .trim();
  const contextSnippet = storyContext
    ? `\n\nStory Context (for accuracy):\n${storyContext.slice(0, 1000)}`
    : '';

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await openai.chat.completions.create({
        model,
        messages: [
          {
            role: 'system',
            content: `You are an expert digital publisher and Google AdSense policy specialist.

Your task is to rewrite the story title following ALL of these rules:
1. Rewrite the title to convey the same meaning while making it short, impactful, and engaging.
2. Retain the essence of the original title.
3. Incorporate keywords with high advertising value and high RPM potential naturally when relevant (such as personal finance, family law, estate planning, marriage counseling, legal rights, insurance, property, career, financial planning, wealth management, mental health support, home equity).
4. Ensure the content remains accurate and non-misleading (no false claims or exaggerated clickbait).
5. Strictly adhere to Google AdSense advertiser-friendly policies (NO adult/sexual words, NO profanity, NO graphic violence, NO hate speech, NO illegal acts, NO self-harm or shocking language).
6. Do NOT include any ID prefix (like "ID -" or "CD1234 -") — return ONLY the clean rewritten title text without quotation marks or extra explanations.`,
          },
          {
            role: 'user',
            content: `Original Title: ${cleanInputTitle || 'Untitled Story'}${contextSnippet}`,
          },
        ],
      });

      const result = response.choices[0]?.message?.content?.trim() || '';
      const sanitized = result
        .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
        .replace(/^(?:CD\d+|ID)\s*[-–—:]\s*/i, '')
        .trim();
      if (!sanitized) {
        throw new Error('Empty title returned from OpenAI');
      }
      return sanitized;
    } catch (err) {
      if (!isAuthError(err) && attempt < MAX_RETRIES) {
        const delay = INITIAL_BACKOFF_MS * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
        continue;
      }
      throw err;
    }
  }

  return cleanInputTitle || 'Personal Life Story';
}

/**
 * Splits story text into EXACTLY 3 balanced word chunks (matching processStoryItem Step 4).
 */
function splitStoryIntoThreeParts(storyText: string): [string, string, string] {
  const words = String(storyText || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const totalWords = words.length;
  const wordsPerChunk = Math.ceil(totalWords / 3);
  const parts: string[] = [];

  for (let i = 0; i < 3; i++) {
    const start = i * wordsPerChunk;
    const end = i === 2 ? totalWords : Math.min((i + 1) * wordsPerChunk, totalWords);
    const part = words.slice(start, end).join(' ');
    parts.push(part || ' ');
  }

  return [parts[0] || ' ', parts[1] || ' ', parts[2] || ' '];
}

/**
 * Full OpenAI article generator strictly driven by the sheet's TITLE and STORY columns
 * plus the server-side Ads & OpenAI config.
 */
export async function generateAdSenseArticleWithOpenAI(input: {
  articleId?: string;
  title: string;
  story: string;
}): Promise<GeneratedArticlePayload> {
  const config = readArticleConfig();
  const { apiKey } = resolveServerOpenAiKey(config);

  if (!apiKey) {
    throw new Error(
      'OpenAI API Key is not configured. Add OPENAI_API_KEY in Settings > Secrets or sync your Config Sheet / CSV in the Admin Panel.'
    );
  }

  const inputTitle = (input.title || '').trim();
  const inputStory = (input.story || '').trim();

  if (!inputStory && !inputTitle) {
    throw new Error(
      'Could not find TITLE or STORY text for this post in the Google Sheet. Make sure the sheet has TITLE and STORY columns filled.'
    );
  }

  const effectiveStory = inputStory || inputTitle;
  const resolvedId = (input.articleId || '').trim() || generateFallbackCdId();
  const model = config.openaiModel || 'gpt-4o-mini';
  const openai = new OpenAI({ apiKey });

  // Step 1: AdSense Compliance Filter
  const complianceResult = await runAdSenseComplianceFilter(openai, model, effectiveStory);
  const cleanStory = complianceResult.cleanStory;

  // Steps 2 & 3: Story generation + Title rewrite
  // Run in parallel when TITLE column exists to reduce wait time while preserving 100% identical logic & prompts.
  let data: StoryData;
  let rewrittenTitleBody: string;

  if (inputTitle) {
    const [storyRes, titleRes] = await Promise.all([
      generateStoryStructure(openai, model, cleanStory),
      rewriteStoryTitle(openai, model, inputTitle, cleanStory),
    ]);
    data = storyRes;
    rewrittenTitleBody = titleRes;
  } else {
    data = await generateStoryStructure(openai, model, cleanStory);
    rewrittenTitleBody = await rewriteStoryTitle(openai, model, data.title || '', cleanStory);
  }

  const rawTitle = inputTitle || (data.title || '').trim();
  const cleanedTitleBody = rewrittenTitleBody
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/^(?:CD\d+|ID)\s*[-–—:]\s*/i, '')
    .trim();
  const finalTitle = `${resolvedId} - ${cleanedTitleBody || rawTitle || 'Personal Life Story'}`;

  // Step 4: Split into exactly 3 balanced chunks
  const storyParts = splitStoryIntoThreeParts(data.story);

  return {
    generatorVersion: 'openai-v1',
    articleId: resolvedId,
    finalTitle,
    mo9adima: String(data.mo9adima || '').trim(),
    storyParts,
    nasai7: String(data.nasai7 || '').trim(),
    khatima: String(data.khatima || '').trim(),
    adsenseCodes: [...config.adsenseCodes] as [string, string, string, string],
  };
}
