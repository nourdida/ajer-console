// التحقق من الشخصية على الجهاز نفسه (مفيش صورة بتروح لأي سيرفر تاني):
// كشف الوجه + الرمشة (liveness) + بصمة الوجه للمطابقة بين السيلفي والبطاقة.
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

type Pt = { x: number; y: number };

// نسبة فتحة العين (EAR): قيمة عالية = عين مفتوحة، قيمة واطية = رمشة
function eyeOpen(eye: Pt[]): number {
    const d = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
    return (d(eye[1], eye[5]) + d(eye[2], eye[4])) / (2 * d(eye[0], eye[3]));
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

export function eyeOpenness(landmarks: faceapi.FaceLandmarks68): number {
    const left = landmarks.getLeftEye();
    const right = landmarks.getRightEye();
    return (eyeOpen(left) + eyeOpen(right)) / 2;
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
}
