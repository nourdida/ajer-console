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

// قراءة وش من صورة ثابتة (سيلفي متلقط أو صورة البطاقة) - SSD أدق للصور الثابتة
export async function readFaceFromImage(img: HTMLImageElement | HTMLCanvasElement): Promise<FaceRead> {
    try {
        const all = await faceapi.detectAllFaces(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 }));
        if (all.length !== 1) return { count: all.length, descriptor: null };
        const one = await faceapi.detectSingleFace(img, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 })).withFaceLandmarks().withFaceDescriptor();
        return { count: 1, descriptor: one ? one.descriptor : null };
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
