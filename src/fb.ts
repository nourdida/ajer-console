// طبقة البيانات: كل الكلام مع سيرفر Firebase بيعدي من هنا.
// Firestore فيه 5 مجموعات: users (بروفايلات), devices (الإعلانات), orders (الطلبات),
// chats (المحادثات ورسايلها), complaints (الشكاوى).
import { useEffect, useState } from 'react';
import {
    createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, onAuthStateChanged, sendPasswordResetEmail,
    type User,
} from 'firebase/auth';
import {
    collection, doc, setDoc, getDoc, addDoc, updateDoc, deleteDoc, onSnapshot, query, orderBy,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, functions } from './firebase';

export type CondDoc = { checks: boolean[]; photos: string[] };

export type AiVerifyKind = 'selfie' | 'idFront' | 'idBack';

export type AiVerifyResult = {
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
};

export type AiCompareResult = {
    match: 'strong' | 'uncertain' | 'mismatch';
    confidence: number;
    summaryAr: string;
};

export type AiVerificationMeta = {
    selfie?: string;
    idFront?: string;
    idBack?: string;
    matchNote?: string;
    nationalIdLast4?: string;
    extractedName?: string;
    checkedAt: number;
};

export type ProfileDoc = {
    name: string; age: string; phone: string; avatar: string; address: string;
    photo?: string; idPhoto?: string; idPhotoBack?: string; email?: string; createdAt?: number;
    selfie?: string; verificationStatus?: 'verified' | 'pending_review' | 'rejected';
    aiVerification?: AiVerificationMeta;
};

// تحليل الصورة بالذكاء الاصطناعي عن طريق Firebase Cloud Function (Gemini API).
// لو الدالة لسه مش مرفوعة أو النت ضعيف، بنرجّع null عشان التطبيق يكمل بالفحص المحلي ومايتوقفش.
export async function fbVerifyIdentityImage(kind: AiVerifyKind, imageDataUrl: string): Promise<AiVerifyResult | null> {
    try {
        const fn = httpsCallable<{ kind: AiVerifyKind; imageDataUrl: string }, AiVerifyResult>(functions, 'verifyIdentityImage');
        const res = await fn({ kind, imageDataUrl });
        return res.data || null;
    } catch (e) {
        console.warn('verifyIdentityImage fallback:', e);
        return null;
    }
}

export async function fbCompareIdentityImages(selfieDataUrl: string, idFrontDataUrl: string): Promise<AiCompareResult | null> {
    try {
        const fn = httpsCallable<{ selfieDataUrl: string; idFrontDataUrl: string }, AiCompareResult>(functions, 'compareIdentityImages');
        const res = await fn({ selfieDataUrl, idFrontDataUrl });
        return res.data || null;
    } catch (e) {
        console.warn('compareIdentityImages fallback:', e);
        return null;
    }
}

export async function fbSetVerification(uid: string, status: 'verified' | 'rejected') {
    await updateDoc(doc(db, 'users', uid), { verificationStatus: status });
}

export type ReviewEntry = { name: string; stars: number; text: string; tags: string[]; ownerStars?: number; ts: number };

export type DeviceDoc = {
    id: string; kind: 'PS5' | 'PS4' | 'Xbox'; title: string;
    ownerId: string; ownerName: string;
    area: 'زايد' | 'أكتوبر'; district: string;
    pricePerDay: number; deposit: number; rating: number; reviews: number; delivery: boolean;
    model: string; storage: string; controllers: number; games: string[]; includes: string;
    photoKey?: string; photoData?: string;
    // lat/lng على الدوكيومنت العام دي النسخة المموّهة (~٣٥٠م). المكان الدقيق في devices/{id}/private/exact
    // ومبيقراهوش غير المالك والمندوب المكلف (قواعد الفايرستور).
    lat?: number; lng?: number;
    activeCourierId?: string;
    reviewList?: ReviewEntry[];
    status: 'open' | 'rented'; createdAt: number;
};

export type ExactLoc = { lat: number; lng: number };

export type OrderStatus = 'requested' | 'accepted' | 'taken' | 'pickedup' | 'arrived' | 'delivered' | 'returning' | 'returned' | 'declined' | 'cancelled';

export type OrderDoc = {
    id: string; deviceId?: string; listingNumber?: number; title: string;
    ownerId: string; ownerName: string; ownerPhone?: string;
    renterId: string; renterName: string; renterPhone?: string;
    pricePerDay: number; days: number; rent: number; deposit: number;
    fromMs?: number; deliveryFee?: number; promo?: string; discount?: number; payMethod?: string;
    status: OrderStatus; createdMs: number; deliveredAt?: number; cancelledMs?: number;
    courierId?: string; courierName?: string;
    handoverCheck?: CondDoc | null; returnCheck?: CondDoc | null;
    reviewed?: boolean;
};

export type ChatDoc = {
    id: string; kind: 'dm' | 'order';
    deviceId?: string; deviceTitle?: string; orderId?: string;
    ownerId?: string; ownerName?: string;
    renterId?: string; renterName?: string;
    courierId?: string; courierName?: string;
    lastText?: string; updatedAt: number;
};

export type MessageDoc = { id: string; from: string; fromName: string; text: string; ts: number };

export type ComplaintDoc = { id: string; uid: string; from: string; subject: string; detail: string; status: string; createdAt: number };

const ACTIVE_ORDER: OrderStatus[] = ['accepted', 'taken', 'pickedup', 'arrived', 'delivered', 'returning'];
export const ORDER_BUSY: OrderStatus[] = ['accepted', 'taken', 'pickedup', 'arrived', 'delivered', 'returning'];
export const ORDER_OPEN_FOR_RENTER: OrderStatus[] = ['requested', ...ACTIVE_ORDER];

// ---------- حسابات ----------

export function useAuthUser(): User | null | undefined {
    const [u, setU] = useState<User | null | undefined>(undefined);
    useEffect(() => onAuthStateChanged(auth, (x) => setU(x)), []);
    return u;
}

export async function fbSignUp(email: string, password: string) {
    await createUserWithEmailAndPassword(auth, email, password);
}

export async function fbSignIn(email: string, password: string) {
    await signInWithEmailAndPassword(auth, email, password);
}

export async function fbSignOut() {
    await signOut(auth);
}

// استعادة الباسورد: فايربيس يبعت إيميل قياسي فيه لينك يعمل بيه المستخدم باسورد جديد بنفسه.
export async function fbResetPassword(email: string) {
    await sendPasswordResetEmail(auth, email);
}

export function authErrorAr(e: any): string {
    const c = String(e && e.code || '');
    if (c.includes('email-already-in-use')) return 'الإيميل ده متسجل قبل كده. جرب تدخل بيه بدل ما تعمل حساب جديد.';
    if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'الإيميل أو الباسورد غلط. راجعهم وجرب تاني.';
    if (c.includes('weak-password')) return 'الباسورد ضعيف: لازم 6 حروف أو أرقام على الأقل.';
    if (c.includes('invalid-email')) return 'الإيميل ده مش صحيح. راجع كتابته.';
    if (c.includes('too-many-requests')) return 'محاولات كتيرة غلط. استنى دقيقة وجرب تاني.';
    if (c.includes('network')) return 'مفيش اتصال بالنت. اتأكد من النت وجرب تاني.';
    if (c.includes('operation-not-allowed')) return 'تسجيل الدخول بالإيميل لسه مش متفعل من لوحة Firebase.';
    return 'حصلت مشكلة في الاتصال بالسيرفر. جرب تاني.';
}

// ---------- بروفايل ----------

export function useProfile(uid: string | undefined): ProfileDoc | null | undefined {
    const [p, setP] = useState<ProfileDoc | null | undefined>(undefined);
    useEffect(() => {
        if (!uid) { setP(null); return; }
        setP(undefined);
        return onSnapshot(doc(db, 'users', uid),
            (s) => setP(s.exists() ? (s.data() as ProfileDoc) : null),
            (err) => { console.warn('profile', err); setP(null); });
    }, [uid]);
    return p;
}

export async function fbSaveProfile(uid: string, p: ProfileDoc) {
    await setDoc(doc(db, 'users', uid), { ...p, createdAt: p.createdAt || Date.now() });
}

// ---------- إعلانات الأجهزة ----------

export function useDevices(): DeviceDoc[] | undefined {
    const user = useAuthUser();
    const [list, setList] = useState<DeviceDoc[] | undefined>(undefined);
    useEffect(() => {
        if (!user) { setList(user === null ? [] : undefined); return; }
        return onSnapshot(query(collection(db, 'devices'), orderBy('createdAt', 'desc')),
            (s) => setList(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DeviceDoc, 'id'>) }))),
            (err) => { console.warn('devices', err); setList([]); });
    }, [user]);
    return list;
}

export async function fbAddDevice(d: Omit<DeviceDoc, 'id'>, exact: ExactLoc): Promise<string> {
    const ref = await addDoc(collection(db, 'devices'), d);
    await setDoc(doc(db, 'devices', ref.id, 'private', 'exact'), exact);
    return ref.id;
}

// المكان الدقيق للأجهزة اللي ليك عليها حق (مالك أو مندوب مكلف) — بيقره من المجموعة الخاصة بس
export function useExactLocations(devices: DeviceDoc[] | undefined, uid: string): Record<string, ExactLoc> {
    const [exact, setExact] = useState<Record<string, ExactLoc>>({});
    useEffect(() => {
        if (!devices) return;
        const wanted = devices.filter(d => d.ownerId === uid || d.activeCourierId === uid);
        let alive = true;
        (async () => {
            const out: Record<string, ExactLoc> = {};
            for (const d of wanted) {
                try {
                    const s = await getDoc(doc(db, 'devices', d.id, 'private', 'exact'));
                    if (s.exists()) out[d.id] = s.data() as ExactLoc;
                } catch { /* مش ليك حق عليه — سيبه مموّه */ }
            }
            if (alive) setExact(out);
        })();
        return () => { alive = false; };
    }, [devices, uid]);
    return exact;
}

export async function fbUpdateDevice(id: string, patch: Partial<DeviceDoc>) {
    await updateDoc(doc(db, 'devices', id), patch as any);
}

export async function fbDeleteDevice(id: string) {
    try { await deleteDoc(doc(db, 'devices', id, 'private', 'exact')); } catch { /* لو مش موجود */ }
    await deleteDoc(doc(db, 'devices', id));
}

// ---------- الطلبات ----------

export function useOrders(): OrderDoc[] | undefined {
    const user = useAuthUser();
    const [list, setList] = useState<OrderDoc[] | undefined>(undefined);
    useEffect(() => {
        if (!user) { setList(user === null ? [] : undefined); return; }
        return onSnapshot(query(collection(db, 'orders'), orderBy('createdMs', 'desc')),
            (s) => setList(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<OrderDoc, 'id'>) }))),
            (err) => { console.warn('orders', err); setList([]); });
    }, [user]);
    return list;
}

export async function fbCreateOrder(o: Omit<OrderDoc, 'id'>) {
    await addDoc(collection(db, 'orders'), o);
}

export async function fbUpdateOrder(id: string, patch: Partial<OrderDoc>) {
    await updateDoc(doc(db, 'orders', id), patch as any);
}

export async function fbDeleteOrder(id: string) {
    await deleteDoc(doc(db, 'orders', id));
}

// إلغاء المستأجر لطلبه: بنسجّل الطلب كـ"اتلغى" بدل ما نمسحه، عشان يفضل في سجل طلباته.
export async function fbCancelOrder(id: string) {
    await updateDoc(doc(db, 'orders', id), { status: 'cancelled', cancelledMs: Date.now() });
}

// ---------- المحادثات ----------

export function dmChannelId(deviceId: string, renterUid: string) { return `dm_${deviceId}_${renterUid}`; }
export function orderChannelId(orderId: string) { return `order_${orderId}`; }

export async function fbOpenChat(chat: ChatDoc) {
    await setDoc(doc(db, 'chats', chat.id), chat, { merge: true });
}

export function useMyChats(uid: string | undefined): ChatDoc[] | undefined {
    const [list, setList] = useState<ChatDoc[] | undefined>(undefined);
    useEffect(() => {
        if (!uid) { setList([]); return; }
        return onSnapshot(query(collection(db, 'chats'), orderBy('updatedAt', 'desc')),
            (s) => setList(s.docs
                .map((d) => ({ id: d.id, ...(d.data() as Omit<ChatDoc, 'id'>) }))
                .filter((c) => c.ownerId === uid || c.renterId === uid || c.courierId === uid)),
            (err) => { console.warn('chats', err); setList([]); });
    }, [uid]);
    return list;
}

export function useMessages(channelId: string | null | undefined): MessageDoc[] | undefined {
    const [list, setList] = useState<MessageDoc[] | undefined>(undefined);
    useEffect(() => {
        if (!channelId) { setList(undefined); return; }
        setList(undefined);
        return onSnapshot(query(collection(db, 'chats', channelId, 'messages'), orderBy('ts', 'asc')),
            (s) => setList(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MessageDoc, 'id'>) }))),
            (err) => { console.warn('messages', err); setList([]); });
    }, [channelId]);
    return list;
}

export async function fbSendMessage(channelId: string, from: string, fromName: string, text: string) {
    const ts = Date.now();
    await addDoc(collection(db, 'chats', channelId, 'messages'), { from, fromName, text, ts });
    await setDoc(doc(db, 'chats', channelId), { lastText: text, updatedAt: ts }, { merge: true });
}

// ---------- شكاوى وإدارة ----------

export function useComplaints(enabled: boolean): ComplaintDoc[] | undefined {
    const [list, setList] = useState<ComplaintDoc[] | undefined>(undefined);
    useEffect(() => {
        if (!enabled) { setList(undefined); return; }
        return onSnapshot(query(collection(db, 'complaints'), orderBy('createdAt', 'desc')),
            (s) => setList(s.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ComplaintDoc, 'id'>) }))),
            (err) => { console.warn('complaints', err); setList([]); });
    }, [enabled]);
    return list;
}

export async function fbAddComplaint(c: Omit<ComplaintDoc, 'id'>) {
    await addDoc(collection(db, 'complaints'), c);
}

export async function fbCloseComplaint(id: string) {
    await updateDoc(doc(db, 'complaints', id), { status: 'مقفولة' });
}

export type AdminUserDoc = { id: string } & ProfileDoc;

export function useAllUsers(enabled: boolean): AdminUserDoc[] | undefined {
    const [list, setList] = useState<AdminUserDoc[] | undefined>(undefined);
    useEffect(() => {
        if (!enabled) { setList(undefined); return; }
        return onSnapshot(query(collection(db, 'users'), orderBy('createdAt', 'desc')),
            (s) => setList(s.docs.map((d) => ({ id: d.id, ...(d.data() as ProfileDoc) }))),
            (err) => { console.warn('users', err); setList([]); });
    }, [enabled]);
    return list;
}

export async function fbDeleteUser(id: string) {
    await deleteDoc(doc(db, 'users', id));
}
