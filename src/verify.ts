// التحقق من الشخصية على الجهاز نفسه (مفيش صورة بتروح لأي سيرفر تاني):
// كشف الوجه + لف الوش يمين وشمال (liveness) + بصمة الوجه للمطابقة بين السيلفي والبطاقة.
import * as faceapi from 'face-api.js';

let modelsPromise: Promise<void> | null = null;

export function loadFaceModels(): Promise<void> {
    if (!modelsPromise) {
        const base = `${import.meta.env.BASE_URL}models`;
        modelsPromise = Promise.all([
            faceapi.nets.tinyFaceDetector.loadFromUri(base),
            faceapi.nets.faceLandmark68Net.loadFromUri(base),
            faceapi.nets.faceRecognitionNet.loadFromUri(base),
            faceapi.nets.ssdMobilenetv1.loadFromUri(base),
        ]).then(() => undefined);
        modelsPromise.catch(() => { modelsPromise = null; });
    }
    return modelsPromise;
}


const TINY_OPTS = new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.45 });

// لقطة واحدة من الفيديو الحي: بيرجع نقاط الوجه لو فيه وش واحد واضح
export async function readLiveFace(video: HTMLVideoElement) {
    try {
        return await faceapi.detectSingleFace(video, TINY_OPTS).withFaceLandmarks();
    } catch {
        return null;
    }
}

// نسبة مكان طرف الأنف بين ناحيتي الفك: ~0.5 وأنت باصص قدام، بتقل لما تبص يمين، بتزيد لما تبص شمال.
// (الكاميرا الأمامية الخام معكوسة: يمينك بيظهر على شمال الصورة.)
export function faceTurnRatio(landmarks: faceapi.FaceLandmarks68): number {
    const jaw = landmarks.getJawOutline();
    const tip = landmarks.getNose()[3];
    const w = jaw[16].x - jaw[0].x;
    if (w < 20) return NaN; // الوش صغير أوي في الكادر، القراءة مش مظبوطة
    return (tip.x - jaw[0].x) / w;
}

export type FaceRead = { count: number; descriptor: Float32Array | null };

export type ImageClarity = {
    status: 'clear' | 'usable' | 'unreadable';
    reasonAr: string;
};

// فحص سريع لوضوح الصورة على الجهاز قبل ما نبدأ محاولات التعرف:
// بنرفض بس الصور الواضح إنها مش قابلة للقراءة (مظلمة جداً / لمعة غرقانة الصورة / مهزوزة جداً).
// العتبات متسامحة عن قصد: أي صورة متوسطة بتكمل للتعرف عليها بدل ما نطلب تصوير تاني على الفاضي.
export function assessImageClarity(img: HTMLImageElement | HTMLCanvasElement): ImageClarity {
    const w = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width;
    const h = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height;
    if (!w || !h) return { status: 'unreadable', reasonAr: 'الصورة مش مقروءة خالص، جرّب تصوّر تاني.' };
    const sampleW = Math.min(200, w);
    const sampleH = Math.max(1, Math.round((h / w) * sampleW));
    const c = document.createElement('canvas');
    c.width = sampleW; c.height = sampleH;
    const ctx = c.getContext('2d');
    if (!ctx) return { status: 'usable', reasonAr: '' };
    ctx.drawImage(img, 0, 0, sampleW, sampleH);
    const px = ctx.getImageData(0, 0, sampleW, sampleH).data;
    const total = sampleW * sampleH;
    const gray = new Float32Array(total);
    let sum = 0, bright = 0, dark = 0;
    for (let i = 0; i < total; i++) {
        const lum = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
        gray[i] = lum;
        sum += lum;
        if (lum >= 250) bright++;
        if (lum <= 12) dark++;
    }
    const brightness = sum / total;
    const glareRatio = bright / total;
    const darkRatio = dark / total;
    // حدّة الصورة: تباين مشتقة لابلاسيان (رقم بيكبر كل ما الصورة تبقى أوضح)
    let lapSum = 0, lapSq = 0, n = 0;
    for (let y = 1; y < sampleH - 1; y++) {
        for (let x = 1; x < sampleW - 1; x++) {
            const idx = y * sampleW + x;
            const lap = -4 * gray[idx] + gray[idx - 1] + gray[idx + 1] + gray[idx - sampleW] + gray[idx + sampleW];
            lapSum += lap; lapSq += lap * lap; n++;
        }
    }
    const lapMean = n ? lapSum / n : 0;
    const sharpness = n ? lapSq / n - lapMean * lapMean : 0;
    if (brightness < 22 || darkRatio > 0.9) {
        return { status: 'unreadable', reasonAr: 'الصورة مظلمة جداً ومش واضحة. شغّل نور أوضح وصوّر تاني.' };
    }
    if (brightness > 247 || glareRatio > 0.85) {
        return { status: 'unreadable', reasonAr: 'فيه لمعة أو إضاءة شديدة مخفية التفاصيل. ابعد عن مصدر الضوء المباشر وصوّر تاني.' };
    }
    if (sharpness < 8) {
        return { status: 'unreadable', reasonAr: 'الصورة مهزوزة ومش واضحة خالص. ثبّت إيدك وصوّر تاني.' };
    }
    if (sharpness < 40 || brightness < 60 || glareRatio > 0.4) {
        return { status: 'usable', reasonAr: '' };
    }
    return { status: 'clear', reasonAr: '' };
}

// نسخة من الصورة بتحسين إضاءة/تباين، مع تكبير وتدوير اختياريين (البطاقة بتتصور بالعرض ساعات)
function makeEnhancedCanvas(img: HTMLImageElement | HTMLCanvasElement, scale = 1, rotateDeg = 0): HTMLCanvasElement {
    const w = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width;
    const h = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height;
    const sw = Math.round(w * scale);
    const sh = Math.round(h * scale);
    const swap = rotateDeg === 90 || rotateDeg === 270;
    const c = document.createElement('canvas');
    c.width = swap ? sh : sw;
    c.height = swap ? sw : sh;
    const ctx = c.getContext('2d');
    if (!ctx) return c;
    ctx.save();
    try { ctx.filter = 'contrast(1.18) brightness(1.06)'; } catch { /* متصفحات قديمة */ }
    ctx.translate(c.width / 2, c.height / 2);
    if (rotateDeg) ctx.rotate((rotateDeg * Math.PI) / 180);
    ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
    ctx.restore();
    return c;
}

// قراءة وش من صورة ثابتة (سيلفي متلقط أو صورة البطاقة) - SSD أدق للصور الثابتة.
// الوش على البطاقة المصرية صغير ومغطى بهولوجرام أحيانًا، فبنجرب كذا طريقة قبل ما نرفض:
// المقاس الأصلي → تحسين إضاءة وتباين → تكبير ٢× → كاشف تاني احتياطي → تدوير ٩٠/٢٧٠/١٨٠ (للبطاقة).
// ولو فيه أكتر من وش بناخد أوضحهم بدل الرفض.
export async function readFaceFromImage(img: HTMLImageElement | HTMLCanvasElement, allowRotate = true): Promise<FaceRead> {
    try {
        const w = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width;
        const h = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height;
        if (!w || !h) return { count: 0, descriptor: null };

        const tries: Array<{ getSrc: () => HTMLImageElement | HTMLCanvasElement; opts: faceapi.SsdMobilenetv1Options | faceapi.TinyFaceDetectorOptions }> = [
            { getSrc: () => img, opts: new faceapi.SsdMobilenetv1Options({ minConfidence: 0.35 }) },
            { getSrc: () => makeEnhancedCanvas(img, 1, 0), opts: new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 }) },
            { getSrc: () => makeEnhancedCanvas(img, 2, 0), opts: new faceapi.SsdMobilenetv1Options({ minConfidence: 0.28 }) },
            { getSrc: () => makeEnhancedCanvas(img, 1.5, 0), opts: new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 }) },
        ];
        if (allowRotate) {
            for (const deg of [90, 270, 180]) {
                tries.push({ getSrc: () => makeEnhancedCanvas(img, 1, deg), opts: new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 }) });
            }
        }

        let bestCount = 0;
        let bestSrc: HTMLImageElement | HTMLCanvasElement | null = null;
        for (const t of tries) {
            const src = t.getSrc();
            const all = await faceapi.detectAllFaces(src, t.opts);
            if (all.length === 0) continue;
            if (all.length > bestCount) { bestCount = all.length; bestSrc = src; }
            const det = await faceapi.detectSingleFace(src, t.opts).withFaceLandmarks().withFaceDescriptor();
            if (det && det.descriptor) return { count: all.length, descriptor: det.descriptor };
        }
        if (bestCount > 0 && bestSrc) {
            // محاولة أخيرة لاستخراج بصمة الوجه بعتبة أوطى على أوضح نسخة
            const det = await faceapi
                .detectSingleFace(bestSrc, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.22 }))
                .withFaceLandmarks()
                .withFaceDescriptor();
            return { count: bestCount, descriptor: det && det.descriptor ? det.descriptor : null };
        }
        return { count: 0, descriptor: null };
    } catch {
        return { count: 0, descriptor: null };
    }
}

export function faceDistance(a: Float32Array, b: Float32Array): number {
    return faceapi.euclideanDistance(Array.from(a), Array.from(b));
}

// عتبات المطابقة (face-api القياسية: أقل = أقرب):
export const MATCH_STRONG = 0.5;  // أقل من ده = نفس الشخص، يدخل فورًا
export const MATCH_RETRY = 0.62;  // بينهم = صورة مش واضحة كفاية، يعيد السيلفي

// هوك اختبار داخلي لنسخة SHOT بس: يقيس المسافة بين صورتين من غير كاميرا.
if (import.meta.env.VITE_SHOT === '1' && typeof window !== 'undefined') {
    (window as any).__ndFaceDistance = async (urlA: string, urlB: string) => {
        const load = (u: string) => new Promise<HTMLImageElement>((res, rej) => {
            const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = u;
        });
        const [ia, ib] = [await load(urlA), await load(urlB)];
        const [ra, rb] = [await readFaceFromImage(ia), await readFaceFromImage(ib)];
        return { countA: ra.count, countB: rb.count, distance: ra.descriptor && rb.descriptor ? faceDistance(ra.descriptor, rb.descriptor) : null };
    };
    // هوك اختبار: قراءة وش من صورة بالسلوك الجديد، وstrict=1 يحاكي السلوك القديم (عتبة 0.4 من غير تكبير ويشترط وش واحد).
    (window as any).__ndReadFace = async (url: string, strict?: boolean) => {
        await loadFaceModels();
        const img = await new Promise<HTMLImageElement>((res, rej) => {
            const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url;
        });
        if (strict) {
            const all = await faceapi.detectAllFaces(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 }));
            if (all.length !== 1) return { count: all.length, hasDescriptor: false };
            const one = await faceapi.detectSingleFace(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 })).withFaceLandmarks().withFaceDescriptor();
            return { count: 1, hasDescriptor: !!(one && one.descriptor) };
        }
        const r = await readFaceFromImage(img);
        return { count: r.count, hasDescriptor: !!r.descriptor, descriptor: r.descriptor ? Array.from(r.descriptor) : null };
    };
    // هوك اختبار تاني: بيرجع نسبة لف الوش لصورة ثابتة (للتحقق من اتجاه اليمين/الشمال على صور حقيقية).
    (window as any).__ndTurnRatio = async (url: string) => {
        await loadFaceModels();
        const img = await new Promise<HTMLImageElement>((res, rej) => {
            const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url;
        });
        const det = await faceapi.detectSingleFace(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 })).withFaceLandmarks();
        return det ? faceTurnRatio(det.landmarks) : null;
    };
}
