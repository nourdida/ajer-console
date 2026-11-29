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

// قراءة وش من صورة ثابتة (سيلفي متلقط أو صورة البطاقة) - SSD أدق للصور الثابتة.
// الوش على البطاقة المصرية صغير ومغطى بهولوجرام أحيانًا: بنجرب المقاس الأصلي بعتبة عادية،
// وبعدين نسخة مكبرة ٢× بعتبة أوطى، ولو فيه أكتر من وش بناخد أوضحهم بدل الرفض.
export async function readFaceFromImage(img: HTMLImageElement | HTMLCanvasElement): Promise<FaceRead> {
    try {
        const w = (img as HTMLImageElement).naturalWidth || (img as HTMLCanvasElement).width;
        const h = (img as HTMLImageElement).naturalHeight || (img as HTMLCanvasElement).height;
        if (!w || !h) return { count: 0, descriptor: null };
        const upscale = (scale: number): HTMLCanvasElement => {
            const c = document.createElement('canvas');
            c.width = Math.round(w * scale); c.height = Math.round(h * scale);
            const ctx = c.getContext('2d');
            if (ctx) ctx.drawImage(img, 0, 0, c.width, c.height);
            return c;
        };
        let src: HTMLImageElement | HTMLCanvasElement = img;
        let all = await faceapi.detectAllFaces(src, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.35 }));
        if (all.length === 0) {
            src = upscale(2);
            all = await faceapi.detectAllFaces(src, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 }));
        }
        if (all.length === 0) return { count: 0, descriptor: null };
        // الوصف (بصمة الوجه): على نفس النسخة اللي اتكشف عليها، ولو فشل جرب النسخة التانية
        let det = await faceapi.detectSingleFace(src, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 })).withFaceLandmarks().withFaceDescriptor();
        if (!det || !det.descriptor) {
            const other = src === img ? upscale(2) : img;
            det = await faceapi.detectSingleFace(other, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.3 })).withFaceLandmarks().withFaceDescriptor() || det;
        }
        return { count: all.length, descriptor: det && det.descriptor ? det.descriptor : null };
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
