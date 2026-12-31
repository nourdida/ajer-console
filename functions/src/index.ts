import { initializeApp } from 'firebase-admin/app';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';

initializeApp();

// Secret stored in Google Cloud Secret Manager (never exposed to the client or repo).
// Set once with: firebase functions:secrets:set GEMINI_API_KEY
const geminiApiKey = defineSecret('GEMINI_API_KEY');

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BASE64_LENGTH = 6 * 1024 * 1024; // ~4.5 MB raw image

export type VerifyImageKind = 'selfie' | 'idFront' | 'idBack';

export interface VerifyImageResult {
    clarity: 'clear' | 'usable' | 'unreadable';
    clarityScore: number;
    detectedType: 'selfie' | 'egyptian_id_front' | 'egyptian_id_back' | 'other_document' | 'unknown';
    faceVisible: boolean;
    decision: 'accepted' | 'needs_review' | 'retake_unclear';
    summaryAr: string;
    issuesAr: string[];
    hintsAr: string[];
    extractedName?: string;
    nationalIdValidLength?: boolean;
    nationalIdLast4?: string;
}

export interface CompareImagesResult {
    match: 'strong' | 'uncertain' | 'mismatch';
    confidence: number;
    summaryAr: string;
}

function parseDataUrl(dataUrl: unknown): { mimeType: string; data: string } {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
        throw new HttpsError('invalid-argument', 'الصورة لازم تكون بصيغة صالحة (data URL).');
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) {
        throw new HttpsError('invalid-argument', 'بيانات الصورة مش كاملة.');
    }
    const header = dataUrl.slice(5, commaIdx);
    const data = dataUrl.slice(commaIdx + 1).trim();
    const mimeType = header.split(';')[0].toLowerCase();
    if (!ALLOWED_MIME.has(mimeType)) {
        throw new HttpsError('invalid-argument', 'نوع الصورة غير مدعوم. استخدم JPEG أو PNG أو WebP.');
    }
    if (!data || data.length > MAX_BASE64_LENGTH) {
        throw new HttpsError('invalid-argument', 'حجم الصورة أكبر من الحد المسموح أو الصورة فاضية.');
    }
    return { mimeType, data };
}

function safeJsonParse<T>(raw: string): T | null {
    try {
        return JSON.parse(raw) as T;
    } catch {
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
        try {
            return JSON.parse(cleaned) as T;
        } catch {
            return null;
        }
    }
}

async function callGeminiVision(
    apiKey: string,
    parts: Array<Record<string, unknown>>,
    responseSchema: Record<string, unknown>
): Promise<string> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
    const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: {
                temperature: 0.1,
                responseMimeType: 'application/json',
                responseSchema,
            },
        }),
    });

    if (!response.ok) {
        // Log only status code, never image payloads or user PII.
        console.error('Gemini API HTTP error:', response.status);
        throw new HttpsError('unavailable', 'خدمة الذكاء الاصطناعي مش متاحة دلوقتي. هنسجّل الصورة للمراجعة اليدوية.');
    }

    const payload = (await response.json()) as {
        candidates?: Array<{
            content?: {
                parts?: Array<{ text?: string }>;
            };
        }>;
    };

    const text = payload?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
    if (!text) {
        throw new HttpsError('internal', 'ما قدرناش نقرأ نتيجة تحليل الصورة.');
    }
    return text;
}

const VERIFY_SCHEMA: Record<string, unknown> = {
    type: 'OBJECT',
    properties: {
        clarity: {
            type: 'STRING',
            enum: ['clear', 'usable', 'unreadable'],
            description: 'clear = crisp and easy to read; usable = imperfect lighting/angle/hologram glare but still recognizable; unreadable = completely dark, blank, severely blurred, or camera covered.',
        },
        clarityScore: {
            type: 'INTEGER',
            description: '0 to 100 image clarity score.',
        },
        detectedType: {
            type: 'STRING',
            enum: ['selfie', 'egyptian_id_front', 'egyptian_id_back', 'other_document', 'unknown'],
        },
        faceVisible: {
            type: 'BOOLEAN',
            description: 'Whether a human face is visible (for selfie or front of ID).',
        },
        decision: {
            type: 'STRING',
            enum: ['accepted', 'needs_review', 'retake_unclear'],
            description: 'Be forgiving and thorough: only return retake_unclear if the photo is genuinely unreadable or clearly the wrong object. Prefer needs_review over harsh rejection when details are partially visible.',
        },
        summaryAr: {
            type: 'STRING',
            description: 'Short, friendly Egyptian Arabic summary of what you see (do NOT include full national ID numbers).',
        },
        issuesAr: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Any concrete problems found, in short Egyptian Arabic phrases.',
        },
        hintsAr: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Helpful next-step tips in Egyptian Arabic if image needs retake.',
        },
        extractedName: {
            type: 'STRING',
            description: 'Optional visible Arabic name on the front of an Egyptian national ID, if readable.',
        },
        nationalIdValidLength: {
            type: 'BOOLEAN',
            description: 'True only if a 14-digit Egyptian national ID number is visibly present on the front of the card.',
        },
        nationalIdLast4: {
            type: 'STRING',
            description: 'Only the last 4 digits of the national ID if readable (never return all 14 digits).',
        },
    },
    required: ['clarity', 'clarityScore', 'detectedType', 'faceVisible', 'decision', 'summaryAr', 'issuesAr', 'hintsAr'],
};

function buildVerifyPrompt(kind: VerifyImageKind): string {
    const roleLabel =
        kind === 'selfie'
            ? 'سيلفي تحقق حي للمستخدم (selfie)'
            : kind === 'idFront'
                ? 'وش بطاقة الرقم القومي المصرية (egyptian_id_front)'
                : 'ضهر بطاقة الرقم القومي المصرية (egyptian_id_back)';

    return [
        `أنت مدقق صور ذكي لتطبيق تأجير أجهزة ألعاب في مصر (NEXUS).`,
        `المطلوب فحص الصورة دي بدقة شديدة على إنها: ${roleLabel}.`,
        ``,
        `قواعد الفحص المهمة جداً:`,
        `1. حاول بكل طاقتك تتعرف على الصورة وتفاصيلها حتى لو فيها زاوية مايلة، تدوير 90/180 درجة، ظل خفيف، أو لمعة هولوجرام بسيطة على البطاقة المصرية.`,
        `2. ارجع decision = "retake_unclear" فقط لو الصورة فعلاً مش واضحة خالص (مظلمة تماماً، ممسوحة/مهزوزة جداً، مقصوصة بشكل يمنع التعرف، أو حاجة تانية ملهاش علاقة بالـ ${roleLabel}).`,
        `3. لو الصورة مفهومة وقريبة من المطلوب لكن فيها لمعة أو إضاءة متوسطة أو تفصيلة مش مؤكدة 100%، اختار decision = "needs_review" بدل الرفض.`,
        `4. لو الصورة واضحة ومطابقة للمطلوب، اختار decision = "accepted".`,
        `5. بالنسبة لوش البطاقة المصرية: حاول تتأكد من وجود صورة الشخص واسمه وهل فيه رقم قومي مكون من 14 رقم. للخصوصية، لا تكتب الرقم القومي كامل أبداً في الرد — رجّع آخر 4 أرقام فقط في nationalIdLast4 وقيمة منطقية في nationalIdValidLength.`,
        `6. كل النصوص (summaryAr, issuesAr, hintsAr) تكون بالعامية المصرية الودودة والمختصرة.`,
    ].join('\n');
}

export const verifyIdentityImage = onCall(
    {
        region: 'us-central1',
        secrets: [geminiApiKey],
        maxInstances: 10,
        timeoutSeconds: 45,
        memory: '256MiB',
    },
    async (request): Promise<VerifyImageResult> => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'لازم تسجل دخول الأول.');
        }

        const kind = request.data?.kind;
        if (kind !== 'selfie' && kind !== 'idFront' && kind !== 'idBack') {
            throw new HttpsError('invalid-argument', 'نوع صورة التحقق غير صحيح.');
        }

        const { mimeType, data } = parseDataUrl(request.data?.imageDataUrl);
        const prompt = buildVerifyPrompt(kind);

        const rawText = await callGeminiVision(
            geminiApiKey.value(),
            [
                { inline_data: { mime_type: mimeType, data } },
                { text: prompt },
            ],
            VERIFY_SCHEMA
        );

        const parsed = safeJsonParse<VerifyImageResult>(rawText);
        if (!parsed) {
            throw new HttpsError('internal', 'تعذر تحليل رد الذكاء الاصطناعي.');
        }

        // Extra privacy guard: ensure nationalIdLast4 never carries more than 4 digits.
        const last4 = typeof parsed.nationalIdLast4 === 'string'
            ? parsed.nationalIdLast4.replace(/\D/g, '').slice(-4)
            : undefined;

        return {
            clarity: parsed.clarity,
            clarityScore: Math.max(0, Math.min(100, Number(parsed.clarityScore) || 0)),
            detectedType: parsed.detectedType,
            faceVisible: Boolean(parsed.faceVisible),
            decision: parsed.decision,
            summaryAr: String(parsed.summaryAr || '').slice(0, 260),
            issuesAr: Array.isArray(parsed.issuesAr) ? parsed.issuesAr.slice(0, 5).map(String) : [],
            hintsAr: Array.isArray(parsed.hintsAr) ? parsed.hintsAr.slice(0, 5).map(String) : [],
            extractedName: typeof parsed.extractedName === 'string' ? parsed.extractedName.trim().slice(0, 120) : undefined,
            nationalIdValidLength: typeof parsed.nationalIdValidLength === 'boolean' ? parsed.nationalIdValidLength : undefined,
            nationalIdLast4: last4 || undefined,
        };
    }
);

const COMPARE_SCHEMA: Record<string, unknown> = {
    type: 'OBJECT',
    properties: {
        match: {
            type: 'STRING',
            enum: ['strong', 'uncertain', 'mismatch'],
        },
        confidence: {
            type: 'INTEGER',
            description: '0 to 100 confidence score.',
        },
        summaryAr: {
            type: 'STRING',
            description: 'Short, friendly Egyptian Arabic explanation for admin/user.',
        },
    },
    required: ['match', 'confidence', 'summaryAr'],
};

export const compareIdentityImages = onCall(
    {
        region: 'us-central1',
        secrets: [geminiApiKey],
        maxInstances: 10,
        timeoutSeconds: 45,
        memory: '256MiB',
    },
    async (request): Promise<CompareImagesResult> => {
        if (!request.auth) {
            throw new HttpsError('unauthenticated', 'لازم تسجل دخول الأول.');
        }

        const selfie = parseDataUrl(request.data?.selfieDataUrl);
        const idFront = parseDataUrl(request.data?.idFrontDataUrl);

        const prompt = [
            'قارن بين الصورة الأولى (سيلفي التحقق) والصورة التانية (وش بطاقة الرقم القومي المصرية) عشان تتأكد هل هما لنفس الشخص.',
            'خد بالك إن صورة البطاقة ممكن تكون أقدم أو أصغر أو عليها لمعة هولوجرام بسيطة أو زاوية مختلفة.',
            'رجّع "strong" لو ملامح الوجه واضحة إنها لنفس الشخص، "uncertain" لو فيه أي شك بسيط أو إضاءة/جودة مش كافية، و"mismatch" فقط لو واضح جداً إنهم شخصين مختلفين.',
            'اكتب summaryAr مختصر بالعامية المصرية.',
        ].join('\n');

        const rawText = await callGeminiVision(
            geminiApiKey.value(),
            [
                { text: 'الصورة 1: سيلفي التحقق' },
                { inline_data: { mime_type: selfie.mimeType, data: selfie.data } },
                { text: 'الصورة 2: وش البطاقة' },
                { inline_data: { mime_type: idFront.mimeType, data: idFront.data } },
                { text: prompt },
            ],
            COMPARE_SCHEMA
        );

        const parsed = safeJsonParse<CompareImagesResult>(rawText);
        if (!parsed) {
            throw new HttpsError('internal', 'تعذر تحليل رد المقارنة.');
        }

        return {
            match: parsed.match,
            confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 0)),
            summaryAr: String(parsed.summaryAr || '').slice(0, 260),
        };
    }
);
